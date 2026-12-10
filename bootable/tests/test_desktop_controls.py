"""Offline controls tests; all logind/NM calls mocked, never touch host Wi-Fi/power."""
import importlib.util
import json
from pathlib import Path
import threading
import time
import types
import unittest
import urllib.error
import urllib.request
from unittest.mock import Mock, patch

path = Path(__file__).resolve().parents[1] / 'rootfs/usr/local/sbin/nova-desktop-controls.py'
spec = importlib.util.spec_from_file_location('desktop_controls_test', path)
controls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controls)


def network(mode='psk'):
    return {'ssid': 'Test Wi-Fi', 'signal': 75, 'inUse': False, 'security': 'WPA/WPA2 Personal' if mode == 'psk' else None,
            'supported': True, '_mode': mode, '_device': '/mock/device', '_ap': '/mock/ap', '_ssid': b'Test Wi-Fi'}


class FakeBus:
    def __init__(self):
        self.local = True
        self.allowed = True
        self.fail = False
        self.connected = False
        self.mode = 'psk'
        self.calls = []
        self.gate = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def active(self):
        return self.local

    def powers(self):
        return {'reboot': True, 'poweroff': True, 'suspend': False}

    def power(self, action):
        self.calls.append(('power', action))

    def wifi(self, rescan=False):
        self.calls.append(('wifi', rescan))
        return {'nmAvailable': True, 'connected': self.connected, 'ssid': 'Test Wi-Fi' if self.connected else None,
                'wifiDevice': True, 'canConnect': self.allowed, '_networks': [network(self.mode)]}

    def connect(self, selected, password):
        self.calls.append(('connect', selected['ssid']))  # No password in test logs either.
        if self.gate:
            self.gate.wait(2)
        if self.fail:
            raise RuntimeError('sensitive-internal-dbus-error ' + password)
        self.connected = True


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.bus = FakeBus()
        self.manager = controls.Controls(lambda: self.bus)

    def wait(self):
        for _ in range(200):
            status = self.manager.snapshot()
            if status['job'] and status['job']['state'] != 'running':
                return status
            time.sleep(.005)
        self.fail('worker failed to finish')

    def scan(self):
        self.manager.start({'action': 'scan'})
        return self.wait()['wifi']['networks'][0]['id']

    def test_snapshot_does_not_scan_connect_or_power(self):
        status = self.manager.snapshot()
        self.assertTrue(status['active'])
        self.assertIsNone(status['wifi'])
        self.assertEqual(self.bus.calls, [])

    def test_grants_expire_are_bounded_and_require_local_active_session(self):
        tokens = [self.manager.issue() for _ in range(20)]
        self.assertEqual(len(self.manager.tokens), 16)
        with self.assertRaises(controls.Refused):
            self.manager.authorize(tokens[0])
        self.manager.tokens[tokens[-1]] = time.monotonic() - 1
        with self.assertRaises(controls.Refused):
            self.manager.authorize(tokens[-1])
        self.bus.local = False
        with self.assertRaises(controls.Refused):
            self.manager.issue()
        with self.assertRaises(controls.Refused):
            self.manager.start({'action': 'reboot'})
        self.assertFalse(self.manager.snapshot()['active'])
        self.assertEqual(self.bus.calls, [])

    def test_scan_opaque_ids_and_confirmed_connect_no_paths_or_secrets_in_status(self):
        ident = self.scan()
        status = self.manager.snapshot()
        encoded = json.dumps(status)
        self.assertNotIn('/mock/', encoded)
        self.assertNotIn('_ssid', encoded)
        self.manager.start({'action': 'connect', 'networkId': ident, 'password': 'test-passphrase'})
        status = self.wait()
        self.assertEqual(status['job']['state'], 'succeeded')
        self.assertTrue(status['wifi']['connected'])
        self.assertNotIn('test-passphrase', json.dumps(status))

    def test_stale_unknown_unsupported_and_invalid_passwords_rejected(self):
        ident = self.scan()
        for password in ['', 'short', 'x\n' * 8, 'é' * 16]:
            with self.assertRaises(controls.Refused):
                self.manager.start({'action': 'connect', 'networkId': ident, 'password': password})
        for invalid in ['/org/freedesktop/path', 'unknown']:
            with self.assertRaises(controls.Refused):
                self.manager.start({'action': 'connect', 'networkId': invalid, 'password': 'test-passphrase'})
        timestamp, item = self.manager.networks[ident]
        self.manager.networks[ident] = (timestamp - 121, item)
        with self.assertRaises(controls.Refused):
            self.manager.start({'action': 'connect', 'networkId': ident, 'password': 'test-passphrase'})
        self.assertFalse(any(call[0] == 'connect' for call in self.bus.calls))

    def test_os_permission_denials_and_backend_errors_never_leak_passwords(self):
        ident = self.scan()
        self.bus.allowed = False
        self.manager.start({'action': 'connect', 'networkId': ident, 'password': 'test-passphrase'})
        self.assertEqual(self.wait()['job']['state'], 'failed')
        self.assertFalse(any(call[0] == 'connect' for call in self.bus.calls))
        self.bus.allowed = True
        self.bus.fail = True
        self.manager.start({'action': 'connect', 'networkId': ident, 'password': 'test-passphrase'})
        status = self.wait()
        self.assertEqual(status['job']['state'], 'failed')
        self.assertNotIn('test-passphrase', json.dumps(status))
        self.assertNotIn('sensitive-internal', json.dumps(status))

    def test_open_network_and_serialization(self):
        self.bus.mode = 'open'
        ident = self.scan()
        with self.assertRaises(controls.Refused):
            self.manager.start({'action': 'connect', 'networkId': ident, 'password': 'not-needed'})
        self.bus.gate = threading.Event()
        self.manager.start({'action': 'connect', 'networkId': ident, 'password': ''})
        with self.assertRaises(controls.Refused):
            self.manager.start({'action': 'reboot'})
        self.bus.gate.set()
        self.assertEqual(self.wait()['job']['state'], 'succeeded')

    def test_actions_accept_no_commands_urls_paths_or_extra_arguments(self):
        for payload in [{'action': 'exec', 'command': 'id'}, {'action': 'scan', 'url': 'bad'},
                        {'action': 'reboot', 'force': True}, {'action': 'connect', 'networkId': 'x'}]:
            with self.assertRaises(controls.Refused):
                self.manager.start(payload)
        self.assertEqual(self.bus.calls, [])


class DBusAdapterTests(unittest.TestCase):
    def make_adapter(self):
        adapter = controls.DesktopBus()
        adapter.dbus = types.SimpleNamespace(Dictionary=lambda value, **_: value, Array=lambda value, **_: value,
                                             ByteArray=bytes, UInt32=int, ObjectPath=str)
        return adapter

    def test_session_check_refuses_remote_inactive_and_foreign_users(self):
        adapter = self.make_adapter()
        adapter.dbus.UInt32 = int
        manager = Mock()
        manager.GetSessionByPID.return_value = '/session'
        adapter.interface = Mock(return_value=manager)
        uid = controls.os.getuid()
        for remote, active, owner in [(False, True, uid), (True, True, uid), (False, False, uid), (False, True, uid + 1)]:
            adapter.properties = Mock(return_value={'Remote': remote, 'Active': active, 'User': [owner, '/user']})
            self.assertEqual(adapter.active(), not remote and active and owner == uid)

    def test_power_respects_capability_and_never_requests_interactive_auth(self):
        adapter = self.make_adapter()
        manager = Mock()
        adapter.interface = Mock(return_value=manager)
        adapter.powers = lambda: {'reboot': True, 'poweroff': False, 'suspend': False}
        adapter.power('reboot')
        manager.Reboot.assert_called_once_with(False, timeout=15)
        with self.assertRaises(controls.Refused):
            adapter.power('poweroff')
        manager.PowerOff.assert_not_called()

    def test_wifi_uses_volatile_own_profile_and_secrets_in_dbus_not_argv(self):
        adapter = self.make_adapter()
        manager = Mock()
        manager.AddAndActivateConnection2.return_value = ('/profile', '/active', {})
        adapter.interface = Mock(return_value=manager)
        adapter.properties = Mock(side_effect=[{'Ssid': b'Test Wi-Fi', 'WpaFlags': 256, 'RsnFlags': 256, 'Mode': 2}, {'State': 2}])
        adapter.connect(network(), 'test-passphrase')
        args, kwargs = manager.AddAndActivateConnection2.call_args
        settings, device, ap, options = args
        self.assertEqual(options, {'persist': 'volatile'})
        self.assertFalse(settings['connection']['autoconnect'])
        self.assertEqual(len(settings['connection']['permissions']), 1)
        self.assertEqual(settings['802-11-wireless-security']['psk'], 'test-passphrase')
        self.assertEqual(settings['802-11-wireless-security']['psk-flags'], 2)
        manager.DeactivateConnection.assert_not_called()

    def test_failed_activation_requests_cleanup(self):
        adapter = self.make_adapter()
        manager = Mock()
        manager.AddAndActivateConnection2.return_value = ('/profile', '/active', {})
        adapter.interface = Mock(return_value=manager)
        adapter.properties = Mock(side_effect=[{'Ssid': b'Test Wi-Fi', 'WpaFlags': 256, 'Mode': 2}, {'State': 4}])
        with self.assertRaises(controls.Refused):
            adapter.connect(network(), 'test-passphrase')
        manager.DeactivateConnection.assert_called_once_with('/active', timeout=5)


class HTTPTests(unittest.TestCase):
    def test_origin_grants_and_action_routing(self):
        bus = FakeBus()
        server = controls.make_server(('127.0.0.1', 0), controls.Controls(lambda: bus))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        headers = {'Host': '127.0.0.1:8080', 'Origin': controls.ORIGIN, 'X-Nova-Desktop': '1', 'Content-Type': 'application/json'}
        def request(path, payload=None, change=None):
            req = urllib.request.Request(f'http://127.0.0.1:{server.server_port}' + path,
                data=json.dumps(payload).encode() if payload is not None else None, headers={**headers, **(change or {})})
            try:
                with urllib.request.urlopen(req) as response:
                    return response.status, json.load(response)
            except urllib.error.HTTPError as error:
                return error.code, json.load(error)
        for change in [{'Host': 'evil.example'}, {'Origin': 'null'}, {'Origin': ''}, {'X-Nova-Desktop': ''}, {'Sec-Fetch-Site': 'cross-site'}]:
            self.assertEqual(request('/session', {}, change)[0], 403)
        self.assertEqual(request('/actions', {'action': 'reboot'})[0], 409)
        self.assertEqual(bus.calls, [])
        token = request('/session', {})[1]['token']
        self.assertEqual(request('/actions', {'action': 'scan'}, {'Authorization': 'Bearer ' + token})[0], 202)
        self.assertEqual(request('/status')[1]['service'], 'nova-desktop-controls')
        self.assertFalse(any(call[0] == 'power' for call in bus.calls))


if __name__ == '__main__':
    unittest.main()
