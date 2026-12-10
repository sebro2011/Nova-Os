"""Offline tests: fake Flatpak, real local HTTP; no install/network/VM boot."""
import http.client
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('nova_native', ROOT / 'bootable/rootfs/usr/local/sbin/nova-native-apps.py')
native = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(native)
APP = 'org.videolan.VLC'


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.manager = native.NativeApps(ROOT / 'bootable/rootfs/usr/share/nova/native-apps.json')
        self.manager.job = {'id': 'one', 'action': 'install', 'appId': APP, 'state': 'queued', 'output': '', 'error': None}

    def test_rejects_unknown_actions_ids_and_shell_injection(self):
        for action, app in [('exec', APP), ('install', 'org.bad.Unknown'), ('install', APP + ';id'), ('launch', []), ([], APP)]:
            with self.assertRaises(ValueError):
                self.manager.start(action, app)

    def test_single_job_and_queued_snapshot(self):
        self.manager.job['state'] = 'running'
        with self.assertRaises(BlockingIOError):
            self.manager.start('install', APP)
        self.manager.job['state'] = 'failed'
        with patch.object(native.threading, 'Thread') as thread:
            job = self.manager.start('install', APP)
            self.assertEqual(job['state'], 'queued')
            thread.return_value.start.assert_called_once()
        job['state'] = 'tampered'
        self.assertEqual(self.manager.snapshot()['state'], 'queued')

    def test_list_user_apps_and_real_versions(self):
        result = Mock(stdout=f'{APP}\t3.0.21\tflathub\norg.other.App\t1\tother\n')
        with patch.object(native.subprocess, 'run', return_value=result) as run:
            self.assertEqual(self.manager.installed(), {APP: {'version': '3.0.21', 'origin': 'flathub'}})
            self.assertEqual(run.call_args.args[0], [native.FLATPAK, 'list', '--user', '--app', '--columns=application,version,origin'])
            self.assertNotIn('shell', run.call_args.kwargs)

    def test_install_uses_allowlisted_user_remote_and_no_auto_launch(self):
        self.manager.installed = Mock(return_value={})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock()
        self.manager.launch = Mock()
        self.manager.work('install', APP)
        self.manager.ensure_remote.assert_called_once()
        self.manager.command.assert_called_once_with(['install', '--user', '--noninteractive', '--assumeyes', 'flathub', APP])
        self.manager.launch.assert_not_called()
        self.assertEqual(self.manager.snapshot()['state'], 'succeeded')

    def test_remove_keeps_data_and_runtimes(self):
        self.manager.installed = Mock(return_value={APP: {'origin': 'flathub'}})
        self.manager.command = Mock()
        self.manager.work('remove', APP)
        self.manager.command.assert_called_once_with(['uninstall', '--user', '--noninteractive', '--assumeyes', APP])
        self.assertIn('not deleted', self.manager.snapshot()['output'])

    def test_launch_requires_installed_app_from_managed_remote(self):
        self.manager.installed = Mock(return_value={})
        self.manager.launch = Mock()
        self.manager.work('launch', APP)
        self.manager.launch.assert_not_called()
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.manager.installed.return_value = {APP: {'origin': 'unknown'}}
        self.manager.work('launch', APP)
        self.manager.launch.assert_not_called()
        self.manager.installed.return_value = {APP: {'origin': 'flathub'}}
        self.manager.work('launch', APP)
        self.manager.launch.assert_called_once_with(APP)

    def test_download_error_is_visible_not_fake_success(self):
        self.manager.installed = Mock(return_value={})
        self.manager.ensure_remote = Mock(side_effect=RuntimeError('Network unavailable'))
        self.manager.work('install', APP)
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.assertEqual(self.manager.snapshot()['error'], 'Network unavailable')

    def test_remote_rejects_unsigned_or_redirected_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.manager.env['FLATPAK_USER_DIR'] = tmp
            repo = Path(tmp) / 'repo'
            repo.mkdir()
            for url, verify in [('https://evil.invalid/', 'true'), ('https://dl.flathub.org/repo/', 'false')]:
                (repo / 'config').write_text(f'[remote "flathub"]\nurl={url}\ngpg-verify={verify}\n')
                with self.assertRaises(RuntimeError):
                    self.manager.ensure_remote()
            (repo / 'config').write_text('[remote "flathub"]\nurl=https://dl.flathub.org/repo/\ngpg-verify=true\n')
            with patch.object(self.manager, 'command') as command:
                self.manager.ensure_remote()
                command.assert_not_called()

    def test_first_install_adds_only_official_remote_and_rechecks(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.manager.env['FLATPAK_USER_DIR'] = tmp
            repo = Path(tmp) / 'repo'
            def add_remote(*args, **kwargs):
                repo.mkdir()
                (repo / 'config').write_text('[remote "flathub"]\nurl=https://dl.flathub.org/repo/\ngpg-verify=true\n')
            with patch.object(self.manager, 'command', side_effect=add_remote) as command:
                self.manager.ensure_remote()
                command.assert_called_once_with(['remote-add', '--user', '--if-not-exists', '--from', 'flathub', native.REMOTE_FILE], timeout=120)

    def test_bounded_command_output_timeout_and_exit_code(self):
        # Use Python as a harmless fake executable to exercise the actual pipe reader.
        with patch.object(native, 'FLATPAK', sys.executable):
            self.manager.command(['-c', 'print("x" * 40000)'])
            self.assertEqual(len(self.manager.snapshot()['output']), native.MAX_OUTPUT)
            with self.assertRaises(RuntimeError):
                self.manager.command(['-c', 'raise SystemExit(7)'])
            with self.assertRaises(TimeoutError):
                self.manager.command(['-c', 'import time; time.sleep(5)'], timeout=0.05)

    def test_missing_flatpak_degrades_gracefully(self):
        with patch.object(native.shutil, 'which', return_value=None):
            status = self.manager.status()
            self.assertFalse(status['available'])
            self.assertEqual(status['apps'], [])


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = native.ThreadingHTTPServer(('127.0.0.1', 0), native.Handler)
        cls.manager = Mock()
        cls.manager.status.return_value = {'apiVersion': 1, 'available': True, 'apps': [], 'job': None}
        cls.manager.start.return_value = {'id': 'one', 'state': 'queued'}
        cls.server.manager = cls.manager
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def request(self, method, path='/actions', headers=None, body=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=2)
        default = {'Host': '127.0.0.1:8080', 'Origin': native.ORIGIN,
                   'Content-Type': 'application/json', 'X-Nova-Native': '1'}
        default.update(headers or {})
        connection.request(method, path, body=body, headers=default)
        response = connection.getresponse()
        data = json.loads(response.read())
        connection.close()
        return response.status, data

    def test_status_is_no_side_effect_and_wrong_hosts_blocked(self):
        code, status = self.request('GET', '/status')
        self.assertEqual(code, 200)
        self.assertTrue(status['available'])
        self.assertEqual(self.request('GET', '/status', {'Host': 'attacker.invalid'})[0], 403)

    def test_csrf_dns_rebinding_and_form_posts_rejected(self):
        for headers in [{'Origin': 'https://evil.invalid'}, {'Origin': ''}, {'X-Nova-Native': ''},
                        {'Host': 'evil.invalid'}, {'Content-Type': 'text/plain'},
                        {'Origin': 'null'}, {'Origin': 'http://127.0.0.1:8081'}]:
            self.assertEqual(self.request('POST', headers=headers, body='{}')[0], 403)

    def test_strict_body_and_route_validation(self):
        for body in ['{}', '[]', 'broken', json.dumps({'action': 'install', 'appId': APP, 'command': 'id'}), 'x' * 2049]:
            self.assertEqual(self.request('POST', body=body)[0], 400)
        self.assertEqual(self.request('POST', '/exec', body='{}')[0], 404)

    def test_update_policy_is_same_origin_and_strictly_scoped(self):
        policy = {'mode': 'check', 'intervalHours': 24, 'lastAttemptAt': None, 'error': None}
        with patch.object(self.manager, 'set_policy', return_value=policy) as save:
            code, data = self.request('POST', '/update-policy', body=json.dumps({'mode': 'check'}))
            self.assertEqual(code, 200)
            self.assertEqual(data['updatePolicy']['mode'], 'check')
            save.assert_called_once_with('check')
            for body in ['{}', '[]', '{"mode":"update","command":"id"}']:
                self.assertEqual(self.request('POST', '/update-policy', body=body)[0], 400)
            for headers in [{'Origin': 'https://evil.invalid'}, {'X-Nova-Native': ''}, {'Host': 'evil.invalid'}]:
                self.assertEqual(self.request('POST', '/update-policy', headers, '{"mode":"update"}')[0], 403)
            self.assertEqual(save.call_count, 1)
        with patch.object(self.manager, 'set_policy', side_effect=ValueError('invalid mode')):
            self.assertEqual(self.request('POST', '/update-policy', body='{"mode":"always"}')[0], 400)
        with patch.object(self.manager, 'set_policy', side_effect=OSError('disk full')):
            self.assertEqual(self.request('POST', '/update-policy', body='{"mode":"off"}')[0], 503)

    def test_job_accepted_and_busy_is_conflict(self):
        body = json.dumps({'action': 'install', 'appId': APP})
        self.assertEqual(self.request('POST', body=body)[0], 202)
        self.manager.start.assert_called_with('install', APP)
        with patch.object(self.manager, 'start', side_effect=BlockingIOError('busy')):
            self.assertEqual(self.request('POST', body=body)[0], 409)


if __name__ == '__main__':
    unittest.main()
