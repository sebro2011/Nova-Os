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
    """Recognize Plasma labels or an app window plus the panel clock/date."""
    normalized = text.lower()
    words = set(re.findall(r'[a-z]+', normalized))
    plasma_panel = bool(words & {'launcher', 'applications', 'plasma'})
    desktop_surface = bool(words & {'home', 'dolphin', 'trash', 'systemsettings'})
    panel_clock = (bool(re.search(r'\b\d{1,2}:\d{2}\b', text)) and
                   bool(re.search(r'\b\d{1,2}\s+[A-Z][a-z]{2}\s+20\d{2}\b', text)))
    desktop_app = (bool(words & {'firefox', 'dolphin', 'konsole', 'systemsettings'}) or
                   {'system', 'settings'} <= words)
    return (plasma_panel and desktop_surface) or (panel_clock and desktop_app)


def active_console_login_prompt(text):
    """Match a getty prompt only when it is the current bottom-line input."""
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    return bool(lines and re.search(r'\blogin:\s*$', lines[-1]))


def active_shell_prompt(text):
    """Recognize an authenticated shell so stale prompts in scrollback are ignored."""
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    if not lines:
        return False
    tail = ' '.join(lines[-2:])
    return ('@nova-os' in tail and bool(re.search(r'[$#§>]\s*$', lines[-1])))


def console_password_prompt(text, username):
    """Distinguish a getty password prompt from an SDDM session prompt."""
    words = set(re.findall(r'[a-z]+', text.lower()))
    return username.lower() in words and 'password' in words and 'tty' in words


def active_password_prompt(text):
    """Only accept a password prompt on the current screen's last input line."""
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    return bool(lines and re.search(r'\bpassword:\s*$', lines[-1]))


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


def sudo_password_prompt(text, username):
    """Recognize the current sudo prompt, not stale scrollback, despite OCR errors."""
    if active_shell_prompt(text):
        return False
    lines = [line.strip().lower() for line in text.splitlines() if line.strip()]
    current = ' '.join(lines[-2:])
    words = set(re.findall(r'[a-z]+', current))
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
            time.sleep(0.03)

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
        self.started = time.monotonic()
        self.milestones = []

    def mark(self, name, **details):
        event = {'name': name, 'elapsed_seconds': round(time.monotonic() - self.started, 2), **details}
        self.milestones.append(event)
        print('MILESTONE ' + json.dumps(event, sort_keys=True), flush=True)

    def capture(self, keep=False):
        ppm = self.work / 'screen.ppm'
        self.qmp.execute('screendump', {'filename': str(ppm)})
        result = subprocess.run(['tesseract', str(ppm), 'stdout', '--psm', '11'],
                                check=True, capture_output=True, text=True, timeout=30)
        text = result.stdout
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

    def wait_for_serial(self, description, predicate, timeout, interval=0.5):
        serial = self.evidence / 'serial.log'
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            text = serial.read_text(errors='replace') if serial.exists() else ''
            if predicate(text):
                print(f'PASS: saw serial event {description}', flush=True)
                return text
            time.sleep(interval)
        tail = ' '.join(text[-1200:].split())
        raise RuntimeError(f'Timed out waiting for serial event {description}; tail: {tail}')

    def login(self, username, password, timeout=240):
        # The installed greeter and gettys may occupy different VTs depending
        # on BIOS/UEFI boot. Probe the requested tty first, then the other
        # standard VTs; never type credentials until OCR sees a real prompt.
        preferred = getattr(self, 'current_vt', 3)
        candidates = [preferred] + [vt for vt in (2, 3, 4, 5, 6, 7, 1) if vt != preferred]
        deadline = time.monotonic() + timeout
        screen = ''
        selected_vt = None
        while time.monotonic() < deadline and selected_vt is None:
            for vt in candidates:
                self.switch_vt(vt)
                time.sleep(1)
                screen = self.capture()
                if active_console_login_prompt(screen) or (
                        vt in (1, 2, 7) and login_screen_visible(screen, username)):
                    selected_vt = vt
                    break
                # Graphical greeters/lock screens can initially show only a
                # wallpaper and clock. Wake them, then require an actual prompt.
                if vt in (1, 7):
                    self.qmp.key('ret')
                    time.sleep(2)
                    screen = self.capture()
                    if login_screen_visible(screen, username):
                        selected_vt = vt
                        break
            if selected_vt is None:
                time.sleep(2)
        if selected_vt is None:
            last_text = self.capture(keep=True)
            excerpt = ' '.join(last_text.split())[:1800]
            raise RuntimeError(f'Timed out waiting for {username} login controls across VTs {candidates}; last screen OCR: {excerpt}')
        self.current_vt = selected_vt
        self.capture(keep=True)
        print(f'PASS: saw {username} console or SDDM login screen on VT{selected_vt}', flush=True)

        normalized = screen.lower()
        if active_console_login_prompt(screen):
            self.qmp.text(username)
            self.wait_for(f'active password prompt for {username}', active_password_prompt, 45)
            self.qmp.text(password)
            self.wait_for(f'authenticated shell for {username}',
                          lambda text: f'{username.lower()}@nova-os' in text.lower() and '$' in text,
                          45)
            self.mark('account.login.success', username=username, method='getty', vt=selected_vt)
        elif console_password_prompt(screen, username):
            self.qmp.text(password)
            self.wait_for(f'authenticated shell for {username}',
                          lambda text: f'{username.lower()}@nova-os' in text.lower() and '$' in text,
                          45)
            self.mark('account.login.success', username=username, method='getty-password-prompt', vt=selected_vt)
        elif 'password' in normalized:
            self.qmp.type_text(password)
            self.qmp.key('ret')
            self.wait_for(f'graphical session for {username}', desktop_visible, 120)
            self.mark('account.login.success', username=username, method='sddm', vt=selected_vt)
        else:
            raise RuntimeError(f'Login prompt for {username} was not explicit; refusing to type into an unknown screen')

    def switch_vt(self, number):
        # Longer modifier dwell avoids losing Ctrl+Alt+Fn in graphics-heavy X11
        # boots, especially when switching back into SDDM's active VT.
        self.qmp.execute('send-key', {
            'keys': [{'type': 'qcode', 'data': key} for key in ('ctrl', 'alt', f'f{number}')],
            'hold-time': 500,
        })
        time.sleep(0.2)
        self.current_vt = number

    def ensure_plasma_desktop(self, password, timeout=90):
        """Find the graphical session VT and authenticate only a visible greeter."""
        candidates = (7, 1, 2, 3, 4, 5, 6)
        deadline = time.monotonic() + timeout
        activated = set()
        submitted = set()
        last_text = ''
        while time.monotonic() < deadline:
            for vt in candidates:
                self.switch_vt(vt)
                time.sleep(1)
                screen = self.capture()
                last_text = screen
                if desktop_visible(screen):
                    self.capture(keep=True)
                    self.mark('desktop.session.ready', vt=vt, evidence='OCR')
                    return screen

                # Some greeter/lock-screen themes reveal controls only after a
                # keypress. Reinspect the screen before considering credentials.
                if vt not in activated and vt in (1, 2, 7):
                    self.qmp.key('ret')
                    time.sleep(2)
                    screen = self.capture()
                    last_text = screen
                    activated.add(vt)
                    if desktop_visible(screen):
                        self.capture(keep=True)
                        self.mark('desktop.session.ready', vt=vt, evidence='OCR after greeter wake')
                        return screen

                if (vt in submitted or vt not in (1, 2, 7)
                        or active_console_login_prompt(screen)
                        or active_shell_prompt(screen)
                        or not login_screen_visible(screen, 'nova')):
                    continue
                self.qmp.type_text(password)
                self.qmp.key('ret')
                submitted.add(vt)
            time.sleep(2)

        self.capture(keep=True)
        excerpt = ' '.join(last_text.split())[:1800]
        raise RuntimeError(f'Could not find an authenticated NOVA desktop across VTs {candidates}; last screen OCR: {excerpt}')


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


def run_test(iso, iso_sha256, firmware, evidence, timeout, installer_default):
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
        if firmware == 'uefi':
            shutil.copyfile(variables, work / 'vars.fd')
            command += ['-drive', f'if=pflash,format=raw,readonly=on,file={code}',
                        '-drive', f'if=pflash,format=raw,file={work / "vars.fd"}']
        result = {'firmware': firmware, 'iso_sha256': iso_sha256, 'installed': False, 'iso_ejected': False,
                  'daily_login': False, 'desktop_detected': False, 'file_created': False,
                  'admin_login': False, 'rebooted': False, 'file_persisted': False, 'milestones': [],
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
                    run.wait_for('GRUB installer entry', lambda text: 'install to disk' in text, 180)
                    qmp.key('home')
                    for _ in range(3):
                        qmp.key('down')
                    qmp.key('ret')
                if installer_default:
                    run.wait_for_serial('installer welcome dialog',
                                        lambda text: 'Welcome to the NOVA OS installer.' in text, 60)
                else:
                    run.wait_for('installer welcome dialog', lambda text: contains_phrases(text, 'welcome to the nova', 'installer'), 600)
                # Whiptail defaults to No for this destructive confirmation.
                qmp.key('y')
                qmp.key('ret')
                if installer_default:
                    run.wait_for_serial('single disposable disk selection',
                                        lambda text: 'Choose the disk to install NOVA OS on.' in text, 60)
                else:
                    run.wait_for('single disposable disk selection', lambda text: 'choose the disk to install nova os on' in text, 60)
                qmp.key('ret')
                if installer_default:
                    # The runner VM has exactly one writable disk: a new 24 GiB
                    # qcow2 exposed as /dev/vda. Confirm the selected target and
                    # installer size over serial before answering Whiptail's
                    # otherwise OCR-invisible destructive confirmation.
                    run.wait_for_serial('only disposable QEMU disk selected',
                                        lambda text: '[nova-install-test] disk selected: /dev/vda' in text, 30)
                    run.wait_for_serial('24 GiB disk confirmation displayed',
                                        lambda text: '[nova-install-test] selected disk size: 24 GiB' in text, 30)
                    run.wait_for_serial('specific destructive confirmation dialog',
                                        lambda text: 'Really erase /dev/vda' in text, 30)
                    qmp.key('y'); qmp.key('ret')
                    run.wait_for_serial('disposable disk erase confirmation accepted',
                                        lambda text: '[nova-install-test] selected disk erase confirmed' in text, 30)
                else:
                    run.wait_for('selected-disk confirmation', lambda text: 'really erase' in text, 60)
                    qmp.key('y'); qmp.key('ret')

                if installer_default:
                    run.wait_for_serial('administrator username prompt',
                                        lambda text: '[nova-account-test] administrator username prompt' in text, 120)
                else:
                    run.wait_for('administrator username prompt', lambda text: 'administrator username:' in text, 120)
                qmp.text(TEST_ADMIN_NAME)
                if installer_default:
                    run.wait_for_serial('daily password prompt',
                                        lambda text: '[nova-account-test] daily password prompt' in text, 45)
                else:
                    run.wait_for('daily password prompt', lambda text: 'daily nova login passphrase:' in text, 45)
                qmp.text(TEST_NOVA_PASSWORD)
                if installer_default:
                    run.wait_for_serial('daily password confirmation',
                                        lambda text: '[nova-account-test] daily repeat passphrase prompt' in text, 45)
                else:
                    run.wait_for('daily password confirmation', lambda text: 'repeat passphrase:' in text, 45)
                qmp.text(TEST_NOVA_PASSWORD)
                if installer_default:
                    run.wait_for_serial('administrator password prompt',
                                        lambda text: '[nova-account-test] administrator password prompt' in text, 45)
                else:
                    run.wait_for('administrator password prompt', lambda text: 'separate administrator passphrase:' in text, 45)
                qmp.text(TEST_ADMIN_PASSWORD)
                if installer_default:
                    run.wait_for_serial('administrator password confirmation',
                                        lambda text: '[nova-account-test] administrator repeat passphrase prompt' in text, 45)
                else:
                    run.wait_for('administrator password confirmation', lambda text: 'repeat passphrase:' in text, 45)
                qmp.text(TEST_ADMIN_PASSWORD)
                if installer_default:
                    run.wait_for_serial('final erase confirmation',
                                        lambda text: 'Type ERASE (all caps) to wipe /dev/vda' in text, 60)
                else:
                    run.wait_for('final erase confirmation', lambda text: 'type erase' in text, 60)
                qmp.text('ERASE')
                if installer_default:
                    run.wait_for_serial('final erase confirmation accepted',
                                        lambda text: '[nova-install-test] final erase confirmation accepted' in text, 30)

                # Give the disk copy/GRUB install a generous ceiling; any failure is retained in logs.
                if installer_default:
                    run.wait_for_serial('installer completion before reboot',
                                        lambda text: 'NOVA OS was installed to' in text, timeout)
                else:
                    run.wait_for('installer completion before reboot', lambda text: 'nova os was installed to' in text, timeout)
                result['installed'] = True
                run.mark('installer.completed')
                if installer_default:
                    # Test serial output is mirrored for deterministic dialog
                    # markers, while /dev/tty keeps whiptail visible in VGA.
                    # Drive the displayed completion dialog by its explicit
                    # event rather than relying on OCR of tiny terminal text.
                    run.wait_for_serial('installer completion dialog displayed',
                                        lambda text: '[nova-install-test] installer completion dialog displayed' in text, 60)
                    run.wait_for_serial('visible installer completion message',
                                        lambda text: 'remove the live usb/iso if present' in text.lower(), 60)
                    qmp.key('ret')
                    run.wait_for_serial('completion message dismissed',
                                        lambda text: '[nova-install-test] installer completion dialog dismissed' in text, 60)
                    run.wait_for_serial('post-install reboot prompt',
                                        lambda text: '[nova-install-test] installer reboot prompt displayed' in text, 60)
                    run.wait_for_serial('visible post-install reboot prompt',
                                        lambda text: 'reboot now?' in text.lower(), 60)
                else:
                    run.wait_for('installer completion message',
                                 lambda text: 'remove the live usb' in text, 60)
                    qmp.key('ret')
                    run.wait_for('post-install reboot prompt', lambda text: 'reboot now?' in text, 60)
                # OVMF can return to the optical ISO after the installer-triggered
                # reboot despite the one-time boot order. Eject the exact source
                # image so UEFI must continue from the newly installed disk.
                eject_installer_iso(qmp, iso)
                result['iso_ejected'] = True
                run.mark('installer.iso.ejected')
                reset_count = reset_event_count(qmp.events)
                qmp.key('y'); qmp.key('ret')
                run.mark('installer.first_reboot.requested', reset_events_before=reset_count)
                run.wait_for('first system reset', lambda _text: reset_event_count(qmp.events) > reset_count, 180)
                run.mark('installer.first_reboot.observed', reset_events_after=reset_event_count(qmp.events))
                # Authenticate the installed daily account on a real getty as
                # well as checking that the KDE graphical session is usable.
                run.switch_vt(3)
                run.login('nova', TEST_NOVA_PASSWORD, 180)
                result['daily_login'] = True
                nova_tty = run.current_vt
                try:
                    run.ensure_plasma_desktop(TEST_NOVA_PASSWORD)
                except RuntimeError as desktop_error:
                    try:
                        diagnostics = installed_graphics_diagnostics(run, TEST_ADMIN_PASSWORD)
                    except RuntimeError as diagnostic_error:
                        diagnostics = f'diagnostic collection failed: {diagnostic_error}'
                    raise RuntimeError(f'{desktop_error}; installed display-manager diagnostics: {diagnostics}') from desktop_error
                result['desktop_detected'] = True

                # Write and verify a fully qualified marker as nova, then flush it
                # before reboot. Keep ownership/mode/path visible in OCR evidence.
                run.switch_vt(nova_tty)
                time.sleep(1)
                marker_command = (
                    f'marker="$HOME/Documents/{PERSISTENCE_FILE}"; '
                    'mkdir -p "$(dirname "$marker")" && '
                    'printf nova-persistence-check > "$marker" && chmod 600 "$marker" && '
                    'sync && test -f "$marker" && '
                    'test "$(stat -c %U "$marker")" = "$USER" && '
                    'echo NOVA_MARKER_PRE_REBOOT_OK')
                qmp.text(marker_command)
                run.wait_for('pre-reboot marker existence, owner and sync',
                             lambda text: 'nova_marker_pre_reboot_ok' in text, 45)
                result['file_created'] = True
                run.mark('persistence.marker.synced', username='nova', path=f'/home/nova/Documents/{PERSISTENCE_FILE}', mode='0600')

                # Capture the reset baseline BEFORE issuing the reboot command:
                # QEMU may emit RESET while sudo is still presenting its prompt.
                run.switch_vt(4)
                run.login(TEST_ADMIN_NAME, TEST_ADMIN_PASSWORD, 90)
                result['admin_login'] = True
                run.qmp.text('sudo -v')
                run.wait_for('administrator sudo password prompt',
                             lambda text: sudo_password_prompt(text, TEST_ADMIN_NAME), 30)
                qmp.text(TEST_ADMIN_PASSWORD)
                run.wait_for('administrator sudo authentication',
                             lambda text: f'{TEST_ADMIN_NAME}@nova-os' in text and '$' in text,
                             30)
                run.mark('admin.sudo.authenticated', username=TEST_ADMIN_NAME)
                reset_count = reset_event_count(qmp.events)
                run.mark('admin.reboot.requested', reset_events_before=reset_count)
                qmp.text('sudo systemctl reboot')
                run.wait_for('second system reset', lambda _text: reset_event_count(qmp.events) > reset_count, 180)
                result['rebooted'] = True
                run.mark('admin.reboot.observed', reset_events_after=reset_event_count(qmp.events))

                run.switch_vt(3)
                run.login('nova', TEST_NOVA_PASSWORD, 180)
                nova_tty = run.current_vt
                run.ensure_plasma_desktop(TEST_NOVA_PASSWORD)
                run.switch_vt(nova_tty)
                time.sleep(1)
                marker_check = (
                    f'marker="$HOME/Documents/{PERSISTENCE_FILE}"; '
                    'if test -f "$marker" && test "$(stat -c %U "$marker")" = "$USER"; '
                    'then echo NOVA_MARKER_POST_REBOOT_OK; else echo NOVA_MARKER_POST_REBOOT_MISSING; fi')
                qmp.text(marker_check)
                run.wait_for('post-reboot marker at same path with same owner',
                             lambda text: 'nova_marker_post_reboot_ok' in text or 'nova_marker_post_reboot_missing' in text,
                             45)
                final_text = run.capture(keep=True).lower()
                if 'nova_marker_post_reboot_ok' not in final_text:
                    raise RuntimeError('Persistence check did not find the owned marker at /home/nova/Documents after reboot')
                result['file_persisted'] = True
                run.mark('persistence.marker.verified_after_reboot', username='nova', path=f'/home/nova/Documents/{PERSISTENCE_FILE}')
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
            if 'run' in locals():
                result['milestones'] = run.milestones
            (evidence / 'result.json').write_text(json.dumps(result, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iso', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--firmware', choices=['bios', 'uefi'], required=True)
    parser.add_argument('--output', type=Path, required=True)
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
        run_test(iso, actual, args.firmware, evidence, args.timeout, args.installer_default)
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
