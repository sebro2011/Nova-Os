"""Pure logic checks for the disposable-QEMU installer test helper."""
import importlib.machinery
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, call, patch

path = Path(__file__).resolve().parents[2] / 'tools/install-test-iso.py'
loader = importlib.machinery.SourceFileLoader('install_test_iso', str(path))
spec = importlib.util.spec_from_loader(loader.name, loader)
installer_test = importlib.util.module_from_spec(spec)
loader.exec_module(installer_test)


class InstallerTestHelperTests(unittest.TestCase):
    def test_only_plasma_desktop_ocr_is_accepted(self):
        self.assertTrue(installer_test.desktop_visible('Application Launcher Home Trash'))
        self.assertTrue(installer_test.desktop_visible('Plasma Home Trash'))
        self.assertFalse(installer_test.desktop_visible('Welcome to Firefox'))
        self.assertFalse(installer_test.desktop_visible('NOVA Desktop Files Terminal'))

    def test_markers_must_be_output_not_command_echoes(self):
        command = 'nova@nova-os:~$ test -f marker && echo persistok || echo persistfail'
        self.assertFalse(installer_test.saw_output(command, 'persistok'))
        self.assertFalse(installer_test.saw_output(command + '\npersistfail', 'persistok'))
        self.assertTrue(installer_test.saw_output(command + '\nPERSISTOK\nnova@nova-os:~$', 'persistok'))

    def test_login_detection_accepts_sddm_and_console_prompts(self):
        self.assertTrue(installer_test.login_screen_visible('nova Password', 'nova'))
        self.assertTrue(installer_test.login_screen_visible('NOVA OS login:', 'nova'))
        self.assertTrue(installer_test.login_screen_visible('Password:', 'nova'))
        self.assertFalse(installer_test.login_screen_visible('KDE Plasma Desktop', 'nova'))
        shell = 'nova-os tty3 login:\nWelcome to Ubuntu 24.04\nnova@nova-os:~$ nova-test-login-2026: command not found\nnova@nova-os:~$'
        self.assertFalse(installer_test.login_screen_visible(shell, 'nova'))
        self.assertFalse(installer_test.login_screen_visible(
            'Welcome to Firefox DuckDuckGo Password nova-test-login-2026', 'nova'))
        self.assertFalse(installer_test.active_console_login_prompt(shell))
        self.assertTrue(installer_test.active_shell_prompt(shell))
        self.assertTrue(installer_test.active_console_login_prompt('nova-os tty3 login:'))

    def test_account_prompt_with_misread_dollar_sign(self):
        for line in ["nova@nova-os:“'", "nova@nova-os :~$", "nova@nova-os :~§ _"]:
            self.assertTrue(installer_test.console_ready('Welcome to Ubuntu\n' + line, 'nova'))
        for line in ['nova-os login: nova', 'Password:', 'smokeadmin@nova-os:~$',
                     'nova@nova-os:~$ sudo reboot', 'nova@nova-os:~$\nnova-os login:']:
            self.assertFalse(installer_test.console_ready(line, 'nova'))

    def test_breeze_controls_and_both_users_are_required_before_typing(self):
        self.assertTrue(installer_test.breeze_visible(
            '2:03 PM\nnova\nsmokeadmin\n[ecocms|\nRestart Shut Dow\nOther...\nSleep'))
        for frame in ('Password:', 'nova smokeadmin', 'nova@nova-os:~$ Password:',
                      'nova smokeadmin Restart Sleep tty3', '2:02 PM Sunday'):
            self.assertFalse(installer_test.breeze_visible(frame))

    def test_dimmed_greeter_requires_full_confirmation_on_the_same_frame(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('requires Pillow')
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            run = installer_test.InstallerRun(Mock(), root, root)
            frame = Image.new('RGB', (2, 1), (36, 48, 88))
            frame.putpixel((1, 0), (151, 160, 184))
            frame.save(root / 'screen.ppm')
            partial = 'smoke: in nova Restart Shut Down Sleep'
            complete = 'smokeadmin nova Restart Shut Down Sleep'
            run.read_screen = Mock(side_effect=[partial, complete, 'tty3 login:', complete,
                                               partial, 'smokeadmin', partial])
            self.assertTrue(installer_test.breeze_visible(run.capture(keep=True, greeter=True)))
            with Image.open(root / 'greeter.png') as bw:
                self.assertEqual((bw.getpixel((0, 0)), bw.getpixel((1, 0))), (255, 0))
            with Image.open(root / 'stage-00.png') as saved:
                self.assertEqual(saved.tobytes(), frame.tobytes())
            self.assertFalse(installer_test.breeze_visible(run.capture(greeter=True)))
            self.assertFalse(installer_test.breeze_visible(run.capture(greeter=True)))
            self.assertEqual(run.capture(), partial)
            self.assertEqual(run.qmp.execute.call_count, 4)

    def test_ocr_matcher_survives_common_whiptail_ocr_errors(self):
        text = 'Welcome to the NOVA 0! installer. Continue? <No>'
        self.assertTrue(installer_test.contains_phrases(text, 'welcome to the nova', 'installer'))
        self.assertFalse(installer_test.contains_phrases(text, 'welcome to the nova os installer'))

    def test_keyboard_mapping_supports_installer_and_shell_input(self):
        self.assertEqual(installer_test.qcode_for('a'), ['a'])
        self.assertEqual(installer_test.qcode_for('A'), ['shift', 'a'])
        self.assertEqual(installer_test.qcode_for('_'), ['shift', 'minus'])
        self.assertEqual(installer_test.qcode_for('/'), ['slash'])
        self.assertEqual(installer_test.qcode_for('&'), ['shift', '7'])
        with self.assertRaises(ValueError):
            installer_test.qcode_for('\n')

    def test_sudo_password_prompt_tolerates_ocr_substitutions(self):
        self.assertTrue(installer_test.sudo_password_prompt(
            '[sudo] passuord for smokeadmin:', 'smokeadmin'))
        self.assertTrue(installer_test.sudo_password_prompt(
            '[sudo] password for smokeadmin:', 'smokeadmin'))
        self.assertFalse(installer_test.sudo_password_prompt(
            'smokeadmin@nova-os:~$ sudo reboot', 'smokeadmin'))

    @patch.object(installer_test.time, 'sleep')
    def test_boot_picker_pauses_only_for_ocr_and_resumes_on_error(self, _):
        run = object.__new__(installer_test.InstallerRun)
        run.qmp = Mock()
        run.capture = Mock(return_value='NOVA OS Live\nInstall to disk')
        run.choose_installer()
        self.assertEqual(run.qmp.mock_calls, [call.execute('stop'), call.execute('cont'),
                          call.key('home'), call.key('down'), call.key('down'),
                          call.key('down'), call.key('ret')])
        run.qmp.reset_mock()
        run.capture.side_effect = RuntimeError('capture failed')
        with self.assertRaisesRegex(RuntimeError, 'capture failed'):
            run.choose_installer()
        self.assertEqual(run.qmp.mock_calls, [call.execute('stop'), call.execute('cont')])

    def test_reset_events_are_counted_as_qmp_event_names(self):
        self.assertEqual(installer_test.reset_event_count(['RESET', 'SHUTDOWN', 'RESET']), 2)
        self.assertEqual(installer_test.reset_event_count([]), 0)

    def test_install_media_stays_attached_until_a_new_reset(self):
        class QMP:
            def __init__(self):
                self.events = ['RESET']
                self.actions = []

            def key(self, name):
                self.actions.append(name)

            def execute(self, name, args=None):
                self.actions.append(name)
                if self.actions.count('query-status') == 3 and name == 'query-status':
                    self.events.append('RESET')
                if name == 'query-block':
                    return [{'device': 'cd', 'removable': True,
                             'inserted': {'file': '/tmp/live.iso'}}]

        machine = QMP()
        installer_test.reboot_then_eject(machine, '/tmp/live.iso', 1)
        self.assertEqual(machine.actions, ['query-status', 'ret', 'query-status', 'query-status',
                                           'stop', 'query-block', 'eject', 'cont'])
        timed_out = QMP()
        with self.assertRaises(RuntimeError):
            installer_test.reboot_then_eject(timed_out, '/tmp/live.iso', 0)
        self.assertNotIn('eject', timed_out.actions)

    def test_eject_targets_only_the_attached_installer_iso(self):
        class FakeQMP:
            def __init__(self):
                self.commands = []

            def execute(self, command, arguments=None):
                self.commands.append((command, arguments))
                if command == 'query-block':
                    return [
                        {'device': 'system-disk', 'removable': False,
                         'inserted': {'file': '/tmp/disk.qcow2'}},
                        {'device': 'installer-cd', 'removable': True,
                         'inserted': {'file': '/tmp/installer.iso'}},
                    ]

        qmp = FakeQMP()
        installer_test.eject_installer_iso(qmp, '/tmp/installer.iso')
        self.assertEqual(qmp.commands, [
            ('query-block', None),
            ('eject', {'device': 'installer-cd', 'force': True}),
        ])

    def test_eject_refuses_to_guess_when_installer_iso_is_ambiguous(self):
        class FakeQMP:
            def execute(self, command, arguments=None):
                return [
                    {'device': 'cd0', 'removable': True,
                     'inserted': {'file': '/tmp/other.iso'}},
                ]

        with self.assertRaisesRegex(RuntimeError, 'Could not uniquely identify'):
            installer_test.eject_installer_iso(FakeQMP(), '/tmp/installer.iso')

    def test_serial_event_wait_reads_test_only_installer_markers(self):
        with tempfile.TemporaryDirectory() as directory:
            run = object.__new__(installer_test.InstallerRun)
            run.evidence = Path(directory)
            (run.evidence / 'serial.log').write_text(
                '[nova-install-test] disk selected: /dev/vda')
            result = run.wait_for_serial(
                'disposable disk selection',
                lambda text: '[nova-install-test] disk selected: /dev/vda' in text,
                timeout=1)
            self.assertIn('/dev/vda', result)

    def test_test_credentials_are_only_synthetic_and_meet_installer_policy(self):
        self.assertRegex(installer_test.TEST_ADMIN_NAME, r'^[a-z][a-z0-9_-]{0,30}$')
        for password in (installer_test.TEST_NOVA_PASSWORD, installer_test.TEST_ADMIN_PASSWORD):
            self.assertGreaterEqual(len(password), 12)
            self.assertLessEqual(len(password.encode()), 256)
            self.assertFalse(any(ord(character) < 32 or ord(character) == 127 for character in password))


if __name__ == '__main__':
    unittest.main()
