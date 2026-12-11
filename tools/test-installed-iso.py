#!/usr/bin/env python3
"""Destructive INSIDE A NEW VM ONLY: real installer -> password login -> cold boot.

Never accepts an existing disk, host block device, network, shared folder or VM
arguments. A fresh 24 GiB qcow2 exists only in TemporaryDirectory, is the sole
writable guest disk and is deleted afterwards. No sudo/mount/partition tools run
on the host. Credentials are random, in-memory and never saved.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time

SPEC = importlib.util.spec_from_file_location('boot_smoke', Path(__file__).with_name('boot-test-iso.py'))
BOOT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BOOT)

PUNCT = {' ': 'spc', '-': 'minus', '_': 'shift-minus', '/': 'slash', '.': 'dot',
         ':': 'shift-semicolon', "'": 'apostrophe', '"': 'shift-apostrophe',
         ';': 'semicolon', '>': 'shift-dot', '<': 'shift-comma', '|': 'shift-backslash',
         '=': 'equal', '+': 'shift-equal', '(': 'shift-9', ')': 'shift-0', '$': 'shift-4',
         '!': 'shift-1', '%': 'shift-5', '\\': 'backslash', '\n': 'ret'}


def keycode(char):
    if char in PUNCT:
        return PUNCT[char]
    if char.isascii() and char.isalnum():
        return 'shift-' + char.lower() if char.isupper() else char
    raise ValueError('Unsupported virtual keyboard character')


def vm_command(iso, disk, work, evidence, firmware, optical):
    # Only this private, newly created qcow2 can ever be attached as writable disk.
    if disk.parent != work or disk.name != 'disposable.qcow2' or disk.is_symlink() or not disk.is_file():
        raise ValueError('Refusing a disk outside the private disposable workspace')
    command = ['qemu-system-x86_64', '-machine', 'q35', '-m', '4096', '-smp', '2',
               '-accel', 'kvm' if os.access('/dev/kvm', os.R_OK | os.W_OK) else 'tcg',
               '-drive', f'file={disk},format=qcow2,if=virtio',
               '-boot', 'order=d' if optical else 'order=c', '-nic', 'none',
               '-vga', 'std', '-display', 'none', '-monitor', 'none',
               '-serial', f'file:{evidence / "serial.log"}',
               '-qmp', f'unix:{work / "qmp.sock"},server=on,wait=off', '-no-reboot', '-S']
    if optical:
        command += ['-cdrom', str(iso)]
    if firmware == 'uefi':
        command += ['-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',
                    '-drive', f'if=pflash,format=raw,file={work / "vars.fd"}']
    return command


class VM:
    def __init__(self, iso, disk, work, out, firmware, optical, passwords):
        self.out, self.work = out, work
        self.qmp = None
        self.process = None
        self.passwords = passwords
        self.sensitive = False
        self.last_text = ''
        self.menu_history = []
        self.counter = 0
        (work / 'qmp.sock').unlink(missing_ok=True)
        self.log = (out / 'qemu.log').open('ab')
        self.process = subprocess.Popen(vm_command(iso, disk, work, out, firmware, optical),
                                        stdout=self.log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 30
        while not (work / 'qmp.sock').exists():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.stop()
                raise RuntimeError('QEMU startup failed')
            time.sleep(.1)
        try:
            self.qmp = BOOT.QMP(work / 'qmp.sock')
            self.qmp.execute('cont')
        except Exception:
            self.stop()
            raise

    def key(self, chord):
        self.qmp.execute('send-key', {'keys': [{'type': 'qcode', 'data': k} for k in chord.split('-')],
                                      'hold-time': 10})
        time.sleep(.04)

    def type(self, text):
        for char in text:
            self.key(keycode(char))

    def screen(self, label, save=False):
        from PIL import Image
        ppm = self.work / 'screen.ppm'
        png = self.work / 'screen.png'
        self.qmp.execute('screendump', {'filename': str(ppm)})
        with Image.open(ppm) as image:
            image.save(png)
        text = subprocess.run(['tesseract', str(png), 'stdout', '--psm', '11'],
                              check=True, capture_output=True, text=True, timeout=20).stdout
        for password in self.passwords:
            text = text.replace(password, '<redacted>')
        if self.sensitive:
            # Retain only fixed public prompt labels, never OCR-derived values.
            labels = ('administrator username', 'daily nova login passphrase',
                      'repeat passphrase', 'separate administrator passphrase',
                      'passphrases did not match', 'use a passphrase', 'account setup failed',
                      'final check', 'installed to', 'login:', 'password:', 'login incorrect',
                      'nova@nova-os', 'vmadmin@nova-os', 'password for vmadmin')
            self.last_text = 'Credential/console OCR withheld; labels: ' + ', '.join(
                label for label in labels if label in text.lower())
        else:
            self.last_text = text
        if label == 'grub-live-menu' and text.strip():
            self.menu_history = (self.menu_history + [text[:1500]])[-4:]
        if save:
            self.counter += 1
            stem = self.out / f'{self.counter:03d}-{label}'
            stem.with_suffix('.txt').write_text(self.last_text)
            # No credential-entry/console screenshots, even on failure.
            if not self.sensitive:
                shutil.copyfile(png, stem.with_suffix('.png'))
        return ' '.join(text.lower().split())

    def wait(self, label, predicate, timeout=120):
        print('Stage: ' + label, flush=True)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError('VM exited during ' + label)
            menu = label == 'grub-live-menu'
            # OCR can take longer than GRUB's five-second timeout. Freeze guest
            # time while reading this menu, then immediately cancel its countdown.
            if menu:
                self.qmp.execute('stop')
            try:
                text = self.screen(label, save=menu)
            finally:
                if menu:
                    self.qmp.execute('cont')
            if 'missing required tool:' in text:
                self.screen(label + '-missing-tool', save=True)
                # Tool names are fixed public executable names, never credentials.
                tool = text.split('missing required tool:', 1)[1].split()[0]
                raise RuntimeError('ISO is missing required installer tool: ' + tool)
            if 'sudoers.d is owned by' in text:
                self.screen(label + '-invalid-sudo-ownership', save=True)
                raise RuntimeError('ISO sudoers directory has non-root ownership; refusing any authentication bypass')
            if predicate(text):
                if menu:
                    self.key('up')
                else:
                    self.screen(label, save=True)
                return
            time.sleep(.15 if label == 'grub-live-menu' else 2)
        self.screen(label + '-timeout', save=True)
        raise RuntimeError('Timed out at ' + label)

    def stop(self):
        if self.qmp:
            self.qmp.close()
            self.qmp = None
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.log.close()


def run(args, result):
    daily, admin = secrets.token_hex(16), secrets.token_hex(16)
    marker = 'nova-persist-' + secrets.token_hex(8)
    vm = None
    with tempfile.TemporaryDirectory(prefix='nova-install-test-') as private:
        work = Path(private)
        disk = work / 'disposable.qcow2'
        subprocess.run(['qemu-img', 'create', '-f', 'qcow2', str(disk), '24G'], check=True,
                       stdout=subprocess.DEVNULL)
        if args.firmware == 'uefi':
            shutil.copyfile('/usr/share/OVMF/OVMF_VARS_4M.fd', work / 'vars.fd')
        try:
            vm = VM(args.iso, disk, work, args.output, args.firmware, True, [daily, admin])
            vm.wait('grub-live-menu', lambda t: 'persistent' in t and 'install' in t and 'safe graphics' in t, 60)
            vm.key('up')  # Cancel GRUB's countdown before selecting an entry.
            vm.key('home')
            for _ in range(3):
                vm.key('down')
            vm.screen('selected-installer-menu', save=True)
            vm.key('ret')
            vm.wait('installer-welcome', lambda t: 'installer' in t and 'continue' in t, 240)
            vm.key('left')  # whiptail defaults to No; deliberately select Yes.
            vm.key('ret')
            # OCR commonly omits whiptail's inverse-video selected row. The VM
            # has exactly one disk; the NEXT plain-text erase prompt must name vda.
            vm.wait('disk-menu', lambda t: 'choose the disk' in t and 'all data' in t)
            vm.key('ret')
            vm.wait('erase-confirmation', lambda t: 'really erase' in t and '/dev/vda' in t)
            vm.key('left')
            vm.key('ret')
            vm.sensitive = True
            vm.wait('admin-name', lambda t: 'administrator username' in t)
            vm.type('vmadmin\n')
            vm.wait('daily-passphrase', lambda t: 'daily nova login passphrase' in t)
            vm.type(daily + '\n')
            vm.wait('repeat-daily', lambda t: 'repeat passphrase' in t)
            vm.type(daily + '\n')
            vm.wait('admin-passphrase', lambda t: 'separate administrator passphrase' in t)
            vm.type(admin + '\n')
            vm.wait('repeat-admin', lambda t: t.rfind('repeat passphrase') > t.rfind('separate administrator passphrase'))
            vm.type(admin + '\n')
            vm.wait('final-erase', lambda t: 'final check' in t and 'erase' in t)
            vm.type('ERASE\n')
            vm.wait('installation-complete', lambda t: 'was installed to /dev/vda' in t, 1200)
            result['installer_completed'] = True
            vm.key('ret')
            vm.wait('reboot-question', lambda t: 'reboot now' in t)
            # Stop VM instead: next launch physically has no ISO attached.
            vm.stop()
            vm = VM(args.iso, disk, work, args.output, args.firmware, False, [daily, admin])
            vm.sensitive = True
            vm.wait('installed-login', lambda t: 'login:' in t, 240)
            result['installed_login_prompt'] = True
            vm.type('nova\n')
            vm.wait('installed-password', lambda t: 'password:' in t)
            vm.type(secrets.token_hex(16) + '\n')
            vm.wait('wrong-password-rejected', lambda t: 'login incorrect' in t)
            result['wrong_password_rejected'] = True
            vm.wait('login-after-rejection', lambda t: t.rstrip().endswith('login:'))
            vm.type('nova\n')
            vm.wait('password-after-rejection', lambda t: t.rstrip().endswith('password:'))
            vm.type(daily + '\n')
            vm.wait('installed-desktop', BOOT.desktop_visible, 240)
            vm.sensitive = False
            vm.screen('installed-desktop', save=True)
            result['password_login_desktop'] = True
            # A separate native tty is used, not the restricted web shell.
            vm.key('ctrl-alt-f2')
            vm.sensitive = True
            vm.wait('tty2-login', lambda t: 'login:' in t)
            vm.type('nova\n')
            vm.wait('tty2-password', lambda t: 'password:' in t)
            vm.type(daily + '\n')
            vm.wait('tty2-shell', lambda t: 'nova@' in t)
            vm.type("printf '%s\\n' '" + marker + "' > /home/nova/Documents/install-persistence.txt; sync\n")
            time.sleep(3)
            vm.type('exit\n')
            vm.wait('logged-out', lambda t: 'login:' in t)
            result['file_written_and_synced'] = True
            vm.type('vmadmin\n')
            vm.wait('admin-login-password', lambda t: t.rstrip().endswith('password:'))
            vm.type(admin + '\n')
            vm.wait('admin-shell', lambda t: 'vmadmin@' in t)
            result['admin_password_login'] = True
            vm.type('sudo -k reboot\n')
            vm.wait('sudo-password', lambda t: 'password for vmadmin' in t)
            vm.type(admin + '\n')
            vm.process.wait(timeout=120)  # -no-reboot exits QEMU on guest reset.
            result['authenticated_admin_reboot'] = True
            # Relaunch the same disk/OVMF after the guest's graceful reboot.
            vm.stop()
            vm = VM(args.iso, disk, work, args.output, args.firmware, False, [daily, admin])
            vm.sensitive = True
            vm.wait('cold-boot-login', lambda t: 'login:' in t, 240)
            vm.type('nova\n')
            vm.wait('cold-boot-password', lambda t: 'password:' in t)
            vm.type(daily + '\n')
            vm.wait('cold-boot-desktop', BOOT.desktop_visible, 240)
            result['cold_boot_password_login_desktop'] = True
            vm.sensitive = False
            vm.screen('cold-boot-desktop', save=True)
            vm.key('ctrl-alt-f2')
            vm.sensitive = True
            vm.wait('verify-tty2-login', lambda t: 'login:' in t)
            vm.type('nova\n')
            vm.wait('verify-tty2-password', lambda t: 'password:' in t)
            vm.type(daily + '\n')
            vm.wait('verify-tty2-shell', lambda t: 'nova@' in t)
            vm.type('clear; cat /home/nova/Documents/install-persistence.txt\n')
            vm.wait('persisted-content', lambda t: marker in t)
            result['persisted_content_matches'] = True
            result['passed'] = True
        finally:
            if vm:
                result['last_ocr'] = vm.last_text[:6000]
                if vm.menu_history:
                    result['boot_menu_ocr'] = vm.menu_history
                vm.stop()
    result['disposable_disk_deleted'] = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iso', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--firmware', choices=['bios', 'uefi'], required=True)
    args = parser.parse_args()
    args.iso, args.output = args.iso.resolve(), args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    with args.iso.open('rb') as image:
        digest = hashlib.file_digest(image, 'sha256').hexdigest()
    if digest != args.sha256.lower():
        raise SystemExit('ISO checksum mismatch; no VM disk created')
    result = {'passed': False, 'firmware': args.firmware, 'iso_sha256': digest,
              'scope': 'real interactive installer on new disposable 24GiB qcow2 only; no network/shared folders',
              'reboot_method': 'guest admin sudo reboot, then relaunch same disk without ISO (-no-reboot)',
              'limitations': 'No real hardware, service/API, Secure Boot, full sudo-policy or crash-recovery certification'}
    try:
        run(args, result)
    except Exception as error:
        result['error'] = str(error)
        raise
    finally:
        report = json.dumps(result, indent=2)
        (args.output / 'result.json').write_text(report + '\n')
        print(report, flush=True)
        if os.environ.get('GITHUB_ACTIONS') == 'true':
            escaped = report.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
            print('::notice title=NOVA installed-system evidence::' + escaped, flush=True)


if __name__ == '__main__':
    main()
