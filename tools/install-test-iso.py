#!/usr/bin/env python3
"""Install NOVA into a disposable QEMU disk, then test login and file persistence.

The only writable guest disk is a new temporary qcow2 file created by this
program. The ISO is attached read-only as optical media; host block devices and
networking are never passed to QEMU. Requires QEMU, Tesseract, Pillow and OVMF
for UEFI runs. This is an automated VM acceptance test, not hardware certification.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time


TEST_NOVA_PASSWORD = 'nova-test-login-2026'
TEST_ADMIN_NAME = 'smokeadmin'
TEST_ADMIN_PASSWORD = 'nova-test-admin-2026'
PERSISTENCE_FILE = 'installpersistcheck'


def desktop_visible(text):
    """Recognize a Plasma desktop from its panel/desktop labels, not a web UI."""
    normalized = text.lower()
    words = set(re.findall(r'[a-z]+', normalized))
    plasma_panel = ('launcher' in words or 'applications' in words or 'plasma' in words)
    desktop_surface = bool(words & {'home', 'dolphin', 'trash', 'systemsettings'})
    return plasma_panel and desktop_surface


def saw_output(text, marker):
    """Only accept a complete output line. Command echoes contain the input."""
    return any(line.strip().lower() == marker for line in text.splitlines())


def active_console_login_prompt(text):
    """Match a getty prompt only when it is the current bottom-line input."""
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    return bool(lines and re.search(r'\blogin:\s*[_|]?\s*$', lines[-1]))


def active_shell_prompt(text):
    """Recognize an authenticated shell so stale prompts in scrollback are ignored."""
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    if not lines:
        return False
    tail = ' '.join(lines[-2:])
    return (bool(re.search(r'[@®©]nova[-–]os', tail))
            and bool(re.search(r'[$#§>]\s*[_|]?\s*$', lines[-1])))


def console_ready(text, username):
    """Recognize the account prompt even when OCR drops its final dollar sign."""
    lines = [s.strip().lower() for s in text.splitlines() if s.strip()]
    if not lines or active_console_login_prompt(text):
        return False
    name = re.escape(username.lower())
    # Require a named host prompt at the bottom of the console. A prompt
    # followed by a command, a login banner alone or stale output cannot pass.
    return bool(re.fullmatch(name + r'\s*[@®©]\s*nova[-–]os[^a-z0-9]{0,12}', lines[-1]))


def login_screen_visible(text, username):
    """Match an active login prompt, not browser copy or console scrollback."""
    if active_console_login_prompt(text):
        return True
    if active_shell_prompt(text):
        return False
    words = set(re.findall(r'[a-z]+', text.lower()))
    if words & {'firefox', 'mozilla', 'duckduckgo', 'browser'}:
        return False
    return 'password' in words


def breeze_visible(text):
    """Require SDDM's account selector and power controls together."""
    lower = text.lower()
    if any(token in lower for token in ('tty', '@nova-os', 'welcome to ubuntu',
                                         'command not found', 'login:', 'firefox')):
        return False
    words = set(re.findall(r'[a-z]+', lower))
    controls = words & {'restart', 'sleep', 'shut', 'shutdown', 'other'}
    return ('nova' in words and TEST_ADMIN_NAME in words and
            (len(controls) >= 2 or ('password' in words and bool(controls))))


def contains_phrases(text, *phrases):
    normalized = text.lower()
    return all(phrase in normalized for phrase in phrases)


def reset_event_count(events):
    """Count QMP reset event names, which QMP stores as strings."""
    return sum(event == 'RESET' for event in events)


def eject_installer_iso(qmp, iso):
    """Eject only the source ISO before rebooting into the installed system."""
    expected = str(Path(iso).resolve())
    matches = [block for block in qmp.execute('query-block')
               if block.get('removable')
               and (block.get('inserted') or {}).get('file') == expected]
    if len(matches) != 1 or not matches[0].get('device'):
        raise RuntimeError(f'Could not uniquely identify the attached installer ISO in QMP: {expected}')
    qmp.execute('eject', {'device': matches[0]['device'], 'force': True})


def reboot_then_eject(qmp, iso, timeout=180):
    """Keep SquashFS available until guest shutdown has finished."""
    qmp.execute('query-status')  # drain stale events before acknowledging reboot
    previous = reset_event_count(qmp.events)
    qmp.key('ret')
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        qmp.execute('query-status')
        if reset_event_count(qmp.events) > previous:
            # Only pause once the guest reset. Avoid racing firmware device selection.
            qmp.execute('stop')
            try:
                eject_installer_iso(qmp, iso)
            finally:
                qmp.execute('cont')
            print('PASS: installer reset before optical media removal', flush=True)
            return
        time.sleep(0.025)
    raise RuntimeError('The live system did not reset after installation')


def sudo_password_prompt(text, username):
    """Recognize the sudo prompt despite common OCR substitutions."""
    words = set(re.findall(r'[a-z]+', text.lower()))
    return username.lower() in words and 'sudo' in words and any(word.startswith('pass') for word in words)


def qcode_for(character):
    """Return QEMU qcodes for one printable US-layout ASCII character."""
    if 'a' <= character <= 'z' or '0' <= character <= '9':
        return [character]
    if 'A' <= character <= 'Z':
        return ['shift', character.lower()]
    direct = {
        ' ': 'spc', '-': 'minus', '/': 'slash', '.': 'dot', ';': 'semicolon',
        "'": 'apostrophe', '=': 'equal', ',': 'comma', '\\': 'backslash',
        '[': 'bracket_left', ']': 'bracket_right',
    }
    if character in direct:
        return [direct[character]]
    shifted = {
        '_': 'minus', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5',
        '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '+': 'equal',
        ':': 'semicolon', '"': 'apostrophe', '<': 'comma', '>': 'dot',
        '?': 'slash', '|': 'backslash', '{': 'bracket_left', '}': 'bracket_right',
    }
    if character in shifted:
        return ['shift', shifted[character]]
    raise ValueError(f'Unsupported keyboard character: {character!r}')


class QMP:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(20)
        self.sock.connect(str(path))
        self.stream = self.sock.makefile('rwb')
        self.events = []
        json.loads(self.stream.readline())
        self.execute('qmp_capabilities')

    def execute(self, name, arguments=None):
        self.stream.write((json.dumps({'execute': name, 'arguments': arguments or {}}) + '\n').encode())
        self.stream.flush()
        while True:
            line = self.stream.readline()
            if not line:
                raise RuntimeError('QMP connection closed')
            result = json.loads(line)
            if 'event' in result:
                self.events.append(result['event'])
                continue
            if 'error' in result:
                raise RuntimeError(result['error'])
            if 'return' in result:
                return result['return']

    def key(self, *key_names):
        self.execute('send-key', {'keys': [{'type': 'qcode', 'data': name} for name in key_names],
                     'hold-time': 80})

    def type_text(self, value):
        for character in value:
            self.key(*qcode_for(character))
            time.sleep(0.11)

    def text(self, value):
        self.type_text(value)
        self.key('ret')

    def close(self):
        self.stream.close()
        self.sock.close()


class InstallerRun:
    def __init__(self, qmp, work, evidence):
        self.qmp = qmp
        self.work = work
        self.evidence = evidence
        self.frame_number = 0
        self.last_ocr = None

    @staticmethod
    def read_screen(path):
        return subprocess.run(['tesseract', str(path), 'stdout', '--psm', '11'],
                              env={**os.environ, 'OMP_THREAD_LIMIT': '1'},
                              check=True, capture_output=True, text=True, timeout=30).stdout

    def capture(self, keep=False, greeter=False):
        ppm = self.work / 'screen.ppm'
        self.qmp.execute('screendump', {'filename': str(ppm)})
        text = self.read_screen(ppm)
        if greeter and not (breeze_visible(text) or desktop_visible(text)):
            # Breeze dims the unselected account over a coloured background.
            # Read the same frame in high contrast, keeping the original for
            # evidence and for rejecting terminals and other unexpected screens.
            from PIL import Image
            contrast = self.work / 'greeter.png'
            with Image.open(ppm) as image:
                image.convert('L').point(lambda level: 0 if level >= 125 else 255).save(contrast)
            alternate = self.read_screen(contrast)
            if breeze_visible(alternate):
                text += '\n' + alternate
        if text != self.last_ocr:
            with (self.evidence / 'ocr.log').open('a', encoding='utf-8') as log:
                log.write(f'\n--- {int(time.monotonic())} ---\n{text[:5000]}')
            self.last_ocr = text
        if keep:
            from PIL import Image
            path = self.evidence / f'stage-{self.frame_number:02d}.png'
            with Image.open(ppm) as image:
                image.save(path)
            path.with_suffix('.txt').write_text(text, encoding='utf-8')
            self.frame_number += 1
        return text

    def wait_for(self, description, predicate, timeout, interval=2):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            text = self.capture()
            if predicate(text.lower()):
                self.capture(keep=True)
                print(f'PASS: saw {description}', flush=True)
                return text
            time.sleep(interval)
        last_text = self.capture(keep=True)
        excerpt = ' '.join(last_text.split())[:1800]
        raise RuntimeError(f'Timed out waiting for {description}; last screen OCR: {excerpt}')

    def choose_installer(self, timeout=180):
        # GRUB's timer runs while the host performs OCR. Freeze the VM while
        # reading each frame so a loaded runner cannot miss the menu.
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.qmp.execute('stop')
            try:
                frame = self.capture().lower()
                found = 'install to disk' in frame and 'live' in frame
                if found:
                    self.capture(keep=True)
            finally:
                self.qmp.execute('cont')
            if found:
                self.qmp.key('home')
                for _ in range(3):
                    time.sleep(0.2)
                    self.qmp.key('down')
                time.sleep(0.25)
                self.qmp.key('ret')
                print('PASS: selected the GRUB installer entry', flush=True)
                return
            time.sleep(0.4)
        raise RuntimeError('The regular GRUB installer entry did not appear')

    def wait_for_serial(self, description, predicate, timeout, interval=0.5):
        serial = self.evidence / 'serial.log'
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            text = serial.read_text(errors='replace') if serial.exists() else ''
            if '[nova-install-test] fatal:' in text or '[nova-install-test] installation failed' in text:
                self.capture(keep=True)
                raise RuntimeError('Installer stopped: ' + ' '.join(text[-1200:].split()))
            if predicate(text):
                time.sleep(0.4)  # Allow the terminal to finish painting before sending a key.
                print(f'PASS: saw serial event {description}', flush=True)
                return text
            time.sleep(interval)
        tail = ' '.join(text[-1200:].split())
        raise RuntimeError(f'Timed out waiting for serial event {description}; tail: {tail}')

    def login(self, username, password, timeout=240):
        # Keep the daily and administrator shells on known, separate VTs.
        # A graphical sign-in cannot be used for the shell assertions below.
        vt = self.current_vt
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.switch_vt(vt)
            time.sleep(1)
            if active_console_login_prompt(self.capture()):
                break
        else:
            self.capture(keep=True)
            raise RuntimeError(f'No console login prompt on VT{vt}')
        self.capture(keep=True)
        self.qmp.text(username)
        self.wait_for(f'password prompt for {username}',
                      lambda text: re.search(r'pass[wuv]+ord:\s*[_|]?\s*$', text), 45)
        self.qmp.text(password)
        self.wait_for(f'authenticated shell for {username}',
                      lambda text: console_ready(text, username), 60)
        # Keep shell output markers clear of the MOTD and old login prompts.
        self.qmp.key('ctrl', 'l')
        time.sleep(0.5)
        self.qmp.text('id -un')
        self.wait_for(f'confirmed account {username}', lambda text: saw_output(text, username), 35)

    def switch_vt(self, number):
        # Longer modifier dwell avoids losing Ctrl+Alt+Fn in graphics-heavy X11
        # boots, especially when switching back into SDDM's active VT.
        self.qmp.execute('send-key', {
            'keys': [{'type': 'qcode', 'data': key} for key in ('ctrl', 'alt', f'f{number}')],
            'hold-time': 500,
        })
        time.sleep(0.7)
        self.current_vt = number

    def ensure_plasma_desktop(self, password, timeout=150):
        """Authenticate on the boot greeter before switching to any console."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            # A modifier wakes the Breeze controls without submitting a form.
            self.qmp.key('shift')
            time.sleep(1)
            screen = self.capture(greeter=True)
            if desktop_visible(screen):
                raise RuntimeError('Unexpected automatic desktop login after installation')
            if breeze_visible(screen):
                # Never submit a test password to a getty or to shell scrollback.
                if breeze_visible(self.capture(keep=True, greeter=True)):
                    print('PASS: saw the installed SDDM user selector', flush=True)
                    self.qmp.text(password)
                    return self.wait_for('authenticated Plasma desktop', desktop_visible, 120)
            time.sleep(1)
        self.capture(keep=True, greeter=True)
        raise RuntimeError('SDDM user selector and power controls were not visible')


def installed_graphics_diagnostics(run, admin_password):
    """Report SDDM logs and capture its actual VT without exposing credentials."""
    run.switch_vt(4)
    run.login(TEST_ADMIN_NAME, admin_password, 90)
    run.qmp.text('sudo -v')
    run.wait_for('administrator sudo diagnostic password prompt',
                 lambda text: sudo_password_prompt(text, TEST_ADMIN_NAME), 30)
    run.qmp.text(admin_password)
    run.wait_for('administrator sudo diagnostic shell',
                 lambda text: text.rstrip().endswith('$'), 30)
    run.qmp.text('sudo SYSTEMD_PAGER=cat journalctl -b -u sddm --no-pager -o cat -n 20 > /tmp/sddm.log; tail -n 10 /tmp/sddm.log; ps -eo pid,comm | grep -E "sddm|Xorg|plasma|kwin"; echo NOVADIAGDONE')
    try:
        run.wait_for('installed SDDM journal diagnostics complete',
                     lambda text: 'novadiagdone' in text.lower(), 30)
        journal = ' '.join(run.capture(keep=True).split())[:3000]
    except RuntimeError as error:
        run.qmp.key('ctrl', 'c')
        journal = f'{error}; screen: {" ".join(run.capture(keep=True).split())[:1800]}'
    run.switch_vt(2)
    time.sleep(1)
    screen = run.capture(keep=True)
    return f'{journal}; graphical VT2 OCR: {" ".join(screen.split())[:1200]}'


def wait_for_qmp(path, process, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'QEMU exited early with status {process.returncode}')
        if path.exists():
            return QMP(path)
        time.sleep(0.2)
    raise RuntimeError('QEMU did not create its QMP socket')


def run_test(iso, iso_sha256, firmware, evidence, timeout, installer_default, serial_dialogs=False):
    from PIL import Image  # fail early with a useful dependency error
    del Image
    code = None
    variables = None
    if firmware == 'uefi':
        code = Path('/usr/share/OVMF/OVMF_CODE_4M.fd')
        variables = Path('/usr/share/OVMF/OVMF_VARS_4M.fd')
        if not code.is_file() or not variables.is_file():
            raise RuntimeError('OVMF 4M firmware files are required for the UEFI test')

    with tempfile.TemporaryDirectory(prefix='nova-install-qemu-') as temp_dir:
        work = Path(temp_dir)
        disk = work / 'nova-disposable.qcow2'
        subprocess.run(['qemu-img', 'create', '-f', 'qcow2', str(disk), '24G'],
                       check=True, capture_output=True, text=True)
        if not disk.is_file() or disk.is_symlink():
            raise RuntimeError('Disposable disk creation did not produce a regular file')
        command = ['qemu-system-x86_64', '-machine', 'q35', '-m', '4096', '-smp', '2',
                   '-accel', 'kvm' if os.access('/dev/kvm', os.R_OK | os.W_OK) else 'tcg',
                   # CD-ROM is used for this one boot only; installed disk is the normal boot target.
                   '-boot', 'once=d,order=c', '-drive', f'file={disk},if=virtio,format=qcow2',
                   '-cdrom', str(iso), '-nic', 'none', '-vga', 'std', '-display', 'none',
                   '-monitor', 'none', '-serial', f'file:{evidence / "serial.log"}',
                   '-qmp', f'unix:{work / "qmp.sock"},server=on,wait=off']
        if serial_dialogs:
            # Opt in to non-secret installer milestones. No unattended answers.
            command += ['-smbios', 'type=1,product=NOVA-Installer-QA']
        if firmware == 'uefi':
            shutil.copyfile(variables, work / 'vars.fd')
            command += ['-drive', f'if=pflash,format=raw,readonly=on,file={code}',
                        '-drive', f'if=pflash,format=raw,file={work / "vars.fd"}']
        result = {'firmware': firmware, 'iso_sha256': iso_sha256, 'installed': False, 'iso_ejected': False,
                  'daily_login': False, 'desktop_detected': False, 'file_created': False,
                  'rebooted': False, 'file_persisted': False,
                  'method': 'fresh temporary qcow2 disk, optical ISO, no host block devices, no network',
                  'limits': 'Disposable VM acceptance only; not real-hardware, Secure Boot, or release certification.'}
        (evidence / 'qemu-command.json').write_text(json.dumps(command, indent=2) + '\n')
        qmp = None
        process = None
        started = time.monotonic()
        try:
            with (evidence / 'qemu.log').open('wb') as qemu_log:
                process = subprocess.Popen(command, stdout=qemu_log, stderr=subprocess.STDOUT)
                qmp = wait_for_qmp(work / 'qmp.sock', process)
                run = InstallerRun(qmp, work, evidence)

                if installer_default:
                    # The unpublished test ISO has a single installer entry and
                    # zero timeout, so wait for its test-only startup marker.
                    run.wait_for_serial('installer process startup',
                                        lambda text: '[nova-install-test] installer started' in text, 240)
                else:
                    run.choose_installer()
                use_serial = installer_default or serial_dialogs
                if use_serial:
                    run.wait_for_serial('installer welcome dialog',
                                        lambda text: '[nova-install-test] welcome dialog' in text or
                                        'Welcome to the NOVA OS installer.' in text, 240)
                else:
                    run.wait_for('installer welcome dialog', lambda text: contains_phrases(text, 'welcome to the nova', 'installer'), 600)
                # Welcome defaults to Yes. Confirm just once.
                qmp.key('ret')
                if use_serial:
                    run.wait_for_serial('single disposable disk selection',
                                        lambda text: '[nova-install-test] disk selection dialog' in text or
                                        'Choose the disk to install NOVA OS on.' in text, 60)
                else:
                    run.wait_for('single disposable disk selection', lambda text: 'choose the disk to install nova os on' in text, 60)
                qmp.key('ret')
                if use_serial:
                    # The runner VM has exactly one writable disk: a new 24 GiB
                    # qcow2 exposed as /dev/vda. Confirm the selected target and
                    # installer size over serial before answering Whiptail's
                    # otherwise OCR-invisible destructive confirmation.
                    run.wait_for_serial('only disposable QEMU disk selected',
                                        lambda text: '[nova-install-test] disk selected: /dev/vda' in text, 30)
                    run.wait_for_serial('24 GiB disk confirmation displayed',
                                        lambda text: '[nova-install-test] selected disk size: 24 GiB' in text, 30)
                    run.wait_for_serial('specific destructive confirmation dialog',
                                        lambda text: '[nova-install-test] erase dialog' in text or
                                        'Really erase /dev/vda' in text, 30)
                    qmp.key('left')
                    time.sleep(0.3)
                    qmp.key('ret')
                    run.wait_for_serial('disposable disk erase confirmation accepted',
                                        lambda text: '[nova-install-test] selected disk erase confirmed' in text, 30)
                else:
                    run.wait_for('selected-disk confirmation',
                                 lambda text: contains_phrases(text, 'really erase', '/dev/vda', '24 gib'), 60)
                    qmp.key('left')
                    time.sleep(0.3)
                    qmp.key('ret')

                if use_serial:
                    run.wait_for_serial('administrator username prompt',
                                        lambda text: '[nova-account-test] administrator username prompt' in text, 120)
                else:
                    run.wait_for('administrator username prompt', lambda text: 'administrator username:' in text, 120)
                qmp.text(TEST_ADMIN_NAME)
                if use_serial:
                    run.wait_for_serial('daily password prompt',
                                        lambda text: '[nova-account-test] daily password prompt' in text, 45)
                else:
                    run.wait_for('daily password prompt', lambda text: 'daily nova login passphrase:' in text, 45)
                qmp.text(TEST_NOVA_PASSWORD)
                if use_serial:
                    run.wait_for_serial('daily password confirmation',
                                        lambda text: '[nova-account-test] daily repeat passphrase prompt' in text, 45)
                else:
                    run.wait_for('daily password confirmation', lambda text: 'repeat passphrase:' in text, 45)
                qmp.text(TEST_NOVA_PASSWORD)
                if use_serial:
                    run.wait_for_serial('administrator password prompt',
                                        lambda text: '[nova-account-test] administrator password prompt' in text, 45)
                else:
                    run.wait_for('administrator password prompt', lambda text: 'separate administrator passphrase:' in text, 45)
                qmp.text(TEST_ADMIN_PASSWORD)
                if use_serial:
                    run.wait_for_serial('administrator password confirmation',
                                        lambda text: '[nova-account-test] administrator repeat passphrase prompt' in text, 45)
                else:
                    run.wait_for('administrator password confirmation', lambda text: 'repeat passphrase:' in text, 45)
                qmp.text(TEST_ADMIN_PASSWORD)
                if use_serial:
                    run.wait_for_serial('final erase confirmation',
                                        lambda text: '[nova-install-test] final confirmation dialog' in text or
                                        'Type ERASE (all caps) to wipe /dev/vda' in text, 60)
                else:
                    run.wait_for('final erase confirmation', lambda text: 'type erase' in text, 60)
                qmp.text('ERASE')
                if use_serial:
                    run.wait_for_serial('final erase confirmation accepted',
                                        lambda text: '[nova-install-test] final erase confirmation accepted' in text, 30)

                # Give the disk copy/GRUB install a generous ceiling; any failure is retained in logs.
                if use_serial:
                    run.wait_for_serial('installer completion before reboot',
                                        lambda text: '[nova-install-test] installer completion dialog displayed' in text, timeout)
                else:
                    run.wait_for('installer completion before reboot', lambda text: 'nova os was installed to' in text, timeout)
                result['installed'] = True
                if use_serial:
                    run.capture(keep=True)
                    qmp.key('ret')
                    run.wait_for_serial('completion message dismissed',
                                        lambda text: '[nova-install-test] installer completion dialog dismissed' in text, 60)
                    run.wait_for_serial('post-install reboot prompt',
                                        lambda text: '[nova-install-test] installer reboot prompt displayed' in text, 60)
                    run.capture(keep=True)
                else:
                    run.wait_for('installer completion message',
                                 lambda text: 'live usb' in text, 60)
                    qmp.key('ret')
                    run.wait_for('post-install reboot prompt', lambda text: 'reboot now?' in text, 60)
                reboot_then_eject(qmp, iso)
                result['iso_ejected'] = True
                # Do not interrupt the bootloader countdown with a VT shortcut.
                time.sleep(15)
                # Verify graphical authentication on the initial display first.
                try:
                    run.ensure_plasma_desktop(TEST_NOVA_PASSWORD)
                except RuntimeError as desktop_error:
                    try:
                        diagnostics = installed_graphics_diagnostics(run, TEST_ADMIN_PASSWORD)
                    except RuntimeError as diagnostic_error:
                        diagnostics = f'diagnostic collection failed: {diagnostic_error}'
                    raise RuntimeError(f'{desktop_error}; installed display-manager diagnostics: {diagnostics}') from desktop_error
                result['desktop_detected'] = True

                # Create the marker as the unprivileged daily account on its authenticated getty.
                run.switch_vt(3)
                run.login('nova', TEST_NOVA_PASSWORD, 180)
                result['daily_login'] = True
                qmp.text(f'echo nova > Documents/{PERSISTENCE_FILE} && sync && echo file""created')
                run.wait_for('file created and synchronized by nova',
                             lambda text: saw_output(text, 'filecreated'), 45)
                result['file_created'] = True

                # Use the separate installed administrator's password-authenticated sudo to reboot.
                run.switch_vt(4)
                run.login(TEST_ADMIN_NAME, TEST_ADMIN_PASSWORD, 90)
                qmp.text('sudo reboot')
                run.wait_for('administrator sudo password prompt',
                             lambda text: sudo_password_prompt(text, TEST_ADMIN_NAME), 30)
                reset_count = reset_event_count(qmp.events)
                qmp.text(TEST_ADMIN_PASSWORD)
                run.wait_for('second system reset', lambda _text: reset_event_count(qmp.events) > reset_count, 180)
                result['rebooted'] = True
                time.sleep(15)

                run.ensure_plasma_desktop(TEST_NOVA_PASSWORD)
                run.switch_vt(3)
                run.login('nova', TEST_NOVA_PASSWORD, 180)
                qmp.text(f'grep -qx nova Documents/{PERSISTENCE_FILE} && echo persist""ok || echo persist""fail')
                final_text = run.wait_for('post-reboot marker contents',
                                          lambda text: saw_output(text, 'persistok') or saw_output(text, 'persistfail'), 30)
                if not saw_output(final_text, 'persistok') or saw_output(final_text, 'persistfail'):
                    raise RuntimeError('Persistence check did not confirm marker contents after reboot')
                result['file_persisted'] = True
                result['elapsed_seconds'] = round(time.monotonic() - started)
                print(f'{firmware}: installer, login, desktop, reboot and file persistence passed', flush=True)
        except Exception as error:
            result['error'] = str(error)
            raise
        finally:
            if qmp:
                qmp.close()
            if process and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            result['elapsed_seconds'] = round(time.monotonic() - started)
            (evidence / 'result.json').write_text(json.dumps(result, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iso', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--firmware', choices=['bios', 'uefi'], required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--serial-dialogs', action='store_true',
                        help='Request only diagnostic events from a compatible live installer')
    parser.add_argument('--installer-default', action='store_true',
                        help='ISO is an unpublished test image with the installer as GRUB entry zero')
    parser.add_argument('--timeout', type=int, default=2400,
                        help='maximum seconds for the installation-completion stage')
    args = parser.parse_args()
    iso = args.iso.resolve(strict=True)
    evidence = args.output.resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    with iso.open('rb') as image:
        actual = hashlib.file_digest(image, 'sha256').hexdigest()
    if not re.fullmatch(r'[a-fA-F0-9]{64}', args.sha256) or actual != args.sha256.lower():
        raise SystemExit('ISO digest mismatch; refusing to boot')
    try:
        run_test(iso, actual, args.firmware, evidence, args.timeout, args.installer_default, args.serial_dialogs)
    except Exception as error:
        result_path = evidence / 'result.json'
        if result_path.exists():
            result = json.loads(result_path.read_text())
        else:
            result = {'firmware': args.firmware, 'iso_sha256': actual}
        result['iso_sha256'] = actual
        result['error'] = str(error)
        result['failed'] = True
        result_path.write_text(json.dumps(result, indent=2) + '\n')
        escaped = str(error).replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
        print(f'::error title={args.firmware} installer VM failure::{escaped}', flush=True)
        raise


if __name__ == '__main__':
    main()
