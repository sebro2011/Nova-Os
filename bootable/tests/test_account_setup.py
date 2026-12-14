"""Account provisioning tests never call useradd/chpasswd on the sandbox."""
import importlib.machinery
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

path = Path(__file__).resolve().parents[1] / 'rootfs/usr/local/sbin/nova-account-setup'
loader = importlib.machinery.SourceFileLoader('account_setup_test', str(path))
spec = importlib.util.spec_from_loader(loader.name, loader)
accounts = importlib.util.module_from_spec(spec)
loader.exec_module(accounts)
HASH = '$6$testsalt$' + 'A' * 86
CONFIG = {'admin': 'maintenance', 'dailyHash': HASH, 'adminHash': HASH}


class AccountSetupTests(unittest.TestCase):
    def test_names_and_hashes_reject_injection_and_reserved_accounts(self):
        for name in ['root', 'nova', 'nobody', '-Gsudo', 'x\ny', '../root', 'bad:name', 'Upper']:
            with self.assertRaises(ValueError):
                accounts.validate({**CONFIG, 'admin': name})
        for value in ['plaintext', HASH + '\nroot:', '$1$weak', None]:
            with self.assertRaises(ValueError):
                accounts.validate({**CONFIG, 'dailyHash': value})
        self.assertEqual(accounts.validate(CONFIG), CONFIG)

    def test_password_is_hashed_on_stdin_not_argv_and_never_printed(self):
        password = 'synthetic-test-passphrase'
        with patch.object(accounts.os, 'open', return_value=99), patch.object(accounts.os, 'close'), \
             patch.object(accounts.getpass, 'getpass', side_effect=[password, password]), \
             patch.object(accounts.subprocess, 'run', return_value=Mock(stdout=HASH)) as run:
            self.assertEqual(accounts.password_hash('Password: '), HASH)
        self.assertNotIn(password, ' '.join(run.call_args.args[0]))
        self.assertEqual(run.call_args.kwargs['input'], password + '\n')
        self.assertTrue(run.call_args.kwargs['check'])

    def test_terminal_echo_fallback_aborts_without_hashing(self):
        with patch.object(accounts.os, 'open', return_value=99), patch.object(accounts.os, 'close'), \
             patch.object(accounts.getpass, 'getpass', side_effect=accounts.getpass.GetPassWarning('echo disabled unavailable')), \
             patch.object(accounts.subprocess, 'run') as run:
            with self.assertRaises(accounts.getpass.GetPassWarning):
                accounts.password_hash('Password: ')
            run.assert_not_called()

    def test_live_root_is_never_a_valid_target(self):
        run = Mock()
        with self.assertRaises(ValueError):
            accounts.apply('/', CONFIG, run)
        run.assert_not_called()

    def test_provisions_only_chroot_and_hashes_stdin_then_removes_autologin(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory)
            for file in ['etc/shadow', 'etc/passwd', 'etc/sudoers.d/nova-install',
                         'etc/sddm.conf.d/10-nova-live-autologin.conf',
                         'etc/xdg/autostart/nova-live-installer.desktop',
                         'home/nova/.config/kscreenlockerrc', 'home/nova/.profile']:
                path = target / file
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('stock profile' if file.endswith('.profile') else 'placeholder')
            run = Mock(return_value=Mock(returncode=2))
            accounts.apply(target, CONFIG, run)
            calls = run.call_args_list
            for call in calls:
                self.assertEqual(call.args[0][:2], ['/usr/sbin/chroot', str(target)])
                self.assertNotIn(HASH, ' '.join(call.args[0]))
            chpasswd = next(call for call in calls if '/usr/sbin/chpasswd' in call.args[0])
            self.assertEqual(chpasswd.kwargs['input'], f'nova:{HASH}\nmaintenance:{HASH}\n')
            self.assertFalse((target / 'etc/sddm.conf.d/10-nova-live-autologin.conf').exists())
            installed_sddm = target / 'etc/sddm.conf.d/99-nova-installed-login.conf'
            self.assertIn('User=\n', installed_sddm.read_text())
            self.assertIn('Session=plasma.desktop', installed_sddm.read_text())
            self.assertEqual(installed_sddm.stat().st_mode & 0o777, 0o644)
            self.assertFalse((target / 'etc/xdg/autostart/nova-live-installer.desktop').exists())
            self.assertFalse((target / 'home/nova/.config/kscreenlockerrc').exists())
            self.assertFalse((target / 'etc/sudoers.d/nova-install').exists())
            self.assertNotIn('xinit', (target / 'home/nova/.profile').read_text())

    def test_existing_admin_is_not_silently_promoted_or_reset(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory)
            (target / 'etc').mkdir()
            (target / 'etc/passwd').touch(); (target / 'etc/shadow').touch()
            run = Mock(return_value=Mock(returncode=0))
            with self.assertRaises(ValueError):
                accounts.apply(target, CONFIG, run)
            self.assertEqual(run.call_count, 1)
