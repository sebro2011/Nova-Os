#!/usr/bin/env python3
"""Unprivileged, active-local-session power/Wi-Fi bridge. No shell or sudo.

Uses logind/NetworkManager's normal polkit decisions without interactive
privilege prompts or policy overrides. Wi-Fi credentials stay in memory.
"""
import pwd
import json
import os
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ORIGIN = 'http://127.0.0.1:8080'
NM = 'org.freedesktop.NetworkManager'
NMP = '/org/freedesktop/NetworkManager'
DEVICE = NM + '.Device'
WIRELESS = DEVICE + '.Wireless'
AP = NM + '.AccessPoint'
PROPS = 'org.freedesktop.DBus.Properties'
LOGIN = 'org.freedesktop.login1'
POWER = {'poweroff': ('CanPowerOff', 'PowerOff'), 'reboot': ('CanReboot', 'Reboot'), 'suspend': ('CanSuspend', 'Suspend')}


class Refused(Exception):
    pass


class DesktopBus:
    """Each operation owns its private bus connection, no cross-thread proxies."""
    def __enter__(self):
        import dbus
        self.dbus = dbus
        self.bus = dbus.SystemBus(private=True)
        return self

    def __exit__(self, *_args):
        self.bus.close()

    def interface(self, service, path, interface):
        return self.dbus.Interface(self.bus.get_object(service, path), interface)

    def properties(self, service, path, interface):
        return self.interface(service, path, PROPS).GetAll(interface, timeout=5)

    def active(self):
        manager = self.interface(LOGIN, '/org/freedesktop/login1', LOGIN + '.Manager')
        path = manager.GetSessionByPID(self.dbus.UInt32(os.getpid()), timeout=5)
        session = self.properties(LOGIN, path, LOGIN + '.Session')
        return (bool(session.get('Active')) and not bool(session.get('Remote', True))
                and int(session.get('User', [-1])[0]) == os.getuid())

    def powers(self):
        manager = self.interface(LOGIN, '/org/freedesktop/login1', LOGIN + '.Manager')
        return {action: str(getattr(manager, names[0])(timeout=5)) == 'yes' for action, names in POWER.items()}

    def power(self, action):
        if not self.powers()[action]:
            raise Refused('Power action unavailable, inhibited, or requires administrator authentication.')
        manager = self.interface(LOGIN, '/org/freedesktop/login1', LOGIN + '.Manager')
        # False means no interactive authentication agent / password prompt.
        getattr(manager, POWER[action][1])(False, timeout=15)

    def wifi(self, rescan=False):
        manager = self.interface(NM, NMP, NM)
        devices = manager.GetDevices(timeout=5)
        networks = []
        connected_ssid = None
        wifi_device = False
        permissions = manager.GetPermissions(timeout=5)
        connect_allowed = (str(permissions.get(NM + '.network-control')) == 'yes'
                           and str(permissions.get(NM + '.settings.modify.own')) == 'yes')
        for path in devices:
            device = self.properties(NM, path, DEVICE)
            if int(device['DeviceType']) != 2:
                continue
            wifi_device = True
            wireless = self.interface(NM, path, WIRELESS)
            if rescan:
                wireless.RequestScan(self.dbus.Dictionary({}, signature='sv'), timeout=8)
                # Scan is asynchronous. Cached results are honest; refresh later
                # for newly discovered APs. Never claim scan completion here.
            info = self.properties(NM, path, WIRELESS)
            active_ap = str(info.get('ActiveAccessPoint', '/'))
            for ap_path in wireless.GetAllAccessPoints(timeout=5)[:256]:
                ap = self.properties(NM, ap_path, AP)
                raw_ssid = bytes(ap.get('Ssid', []))
                try:
                    ssid = raw_ssid.decode('utf-8')
                except UnicodeError:
                    continue
                if not ssid or len(raw_ssid) > 32 or any(ord(c) < 32 or ord(c) == 127 for c in ssid):
                    continue
                wpa, rsn, flags = int(ap.get('WpaFlags', 0)), int(ap.get('RsnFlags', 0)), int(ap.get('Flags', 0))
                mode = 'psk' if (wpa | rsn) & 0x100 else 'open' if not (flags & 1 or wpa or rsn) else 'unsupported'
                in_use = str(ap_path) == active_ap and int(device.get('State', 0)) == 100
                if in_use:
                    connected_ssid = ssid
                networks.append({'ssid': ssid, 'signal': max(0, min(100, int(ap.get('Strength', 0)))),
                                 'inUse': in_use, 'security': None if mode == 'open' else 'WPA/WPA2 Personal' if mode == 'psk' else 'Unsupported security',
                                 'supported': mode != 'unsupported' and int(ap.get('Mode', 0)) == 2,
                                 '_mode': mode, '_device': str(path), '_ap': str(ap_path), '_ssid': raw_ssid})
        return {'nmAvailable': True, 'connected': connected_ssid is not None, 'ssid': connected_ssid,
                'wifiDevice': wifi_device, 'canConnect': connect_allowed, '_networks': networks}

    def connect(self, network, password):
        dbus = self.dbus
        # Re-read the selected AP. Refuse stale identifiers/security changes.
        current = self.properties(NM, network['_ap'], AP)
        wpa, rsn, flags = int(current.get('WpaFlags', 0)), int(current.get('RsnFlags', 0)), int(current.get('Flags', 0))
        mode = 'psk' if (wpa | rsn) & 0x100 else 'open' if not (flags & 1 or wpa or rsn) else 'unsupported'
        if bytes(current.get('Ssid', [])) != network['_ssid'] or mode != network['_mode'] or int(current.get('Mode', 0)) != 2:
            raise Refused('The selected access point changed. Scan again.')
        settings = {
            'connection': {'id': 'NOVA ' + network['ssid'], 'type': '802-11-wireless',
                           'permissions': dbus.Array(['user:' + pwd.getpwuid(os.getuid()).pw_name + ':'], signature='s'),
                           'autoconnect': False},
            '802-11-wireless': {'ssid': dbus.ByteArray(network['_ssid']), 'mode': 'infrastructure'},
            'ipv4': {'method': 'auto'}, 'ipv6': {'method': 'auto'}}
        if mode == 'psk':
            settings['802-11-wireless-security'] = {'key-mgmt': 'wpa-psk', 'psk': password,
                                                   'psk-flags': dbus.UInt32(2)}
        typed = dbus.Dictionary({key: dbus.Dictionary(value, signature='sv') for key, value in settings.items()}, signature='sa{sv}')
        manager = self.interface(NM, NMP, NM)
        _, active, _ = manager.AddAndActivateConnection2(typed, dbus.ObjectPath(network['_device']),
            dbus.ObjectPath(network['_ap']), dbus.Dictionary({'persist': 'volatile'}, signature='sv'), timeout=15)
        activated = False
        try:
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                state = self.properties(NM, active, NM + '.Connection.Active')
                if int(state['State']) == 2:
                    activated = True
                    return
                if int(state['State']) == 4:
                    raise Refused('Wi-Fi activation failed. Check the password, signal, and access point.')
                time.sleep(.5)
            raise Refused('Wi-Fi activation timed out. Check status before retrying.')
        finally:
            if not activated:
                try:
                    manager.DeactivateConnection(active, timeout=5)
                except Exception:
                    pass  # Outcome is uncertain; never expose DBus settings.



class Controls:
    def __init__(self, backend=DesktopBus):
        self.backend = backend
        self.lock = threading.RLock()
        self.tokens = {}
        self.networks = {}
        self.cache = None
        self.job = None

    def active(self, bus):
        if not bus.active():
            raise Refused('An active local desktop session is required. Return to its console and retry.')

    def issue(self):
        with self.backend() as bus:
            self.active(bus)
        with self.lock:
            now = time.monotonic()
            self.tokens = {key: value for key, value in self.tokens.items() if value > now}
            if len(self.tokens) >= 16:
                self.tokens.pop(next(iter(self.tokens)))
            token = secrets.token_urlsafe(32)
            self.tokens[token] = now + 1800
            return token

    def authorize(self, token):
        with self.lock:
            if self.tokens.get(token, 0) <= time.monotonic():
                self.tokens.pop(token, None)
                raise Refused('Desktop session grant expired. Reopen Quick settings to reconnect.')
            self.tokens[token] = time.monotonic() + 1800

    def snapshot(self):
        active, powers, error = False, {action: False for action in POWER}, None
        try:
            with self.backend() as bus:
                self.active(bus)
                active, powers = True, bus.powers()
        except Exception:
            error = 'Desktop controls require the active local login session and logind. No administrator access was attempted.'
        with self.lock:
            return {'service': 'nova-desktop-controls', 'apiVersion': 1, 'active': active,
                    'power': powers, 'wifi': self.cache if active else None, 'job': dict(self.job) if self.job else None, 'error': error}

    def start(self, payload):
        action = payload.get('action')
        if action not in ('scan', 'connect', *POWER):
            raise Refused('Unsupported desktop action.')
        if action == 'connect':
            if set(payload) != {'action', 'networkId', 'password'} or not isinstance(payload['networkId'], str) or not isinstance(payload['password'], str):
                raise Refused('Invalid connection request.')
        elif set(payload) != {'action'}:
            raise Refused('Unexpected action fields.')
        with self.backend() as bus:
            self.active(bus)
        with self.lock:
            if self.job and self.job['state'] == 'running':
                raise Refused('A desktop action is already running. Wait for its result.')
            network = None
            if action == 'connect':
                saved = self.networks.get(payload['networkId'])
                if not saved or saved[0] < time.monotonic() - 120 or not saved[1]['supported']:
                    raise Refused('Access point is stale or unsupported. Scan again.')
                network = dict(saved[1])
                password = payload['password']
                if network['_mode'] == 'open':
                    if password:
                        raise Refused('Open networks do not take a password.')
                elif not (re.fullmatch(r'[\x20-\x7e]{8,63}', password) or re.fullmatch(r'[a-fA-F0-9]{64}', password)):
                    raise Refused('WPA Personal needs 8–63 printable ASCII characters or 64 hexadecimal digits.')
            self.job = {'id': secrets.token_urlsafe(12), 'action': action, 'state': 'running', 'error': None}
            threading.Thread(target=self.work, args=(action, network, payload.get('password', '')), daemon=True).start()

    def refresh(self, bus, rescan=False):
        data = bus.wifi(rescan)
        networks = {}
        visible = []
        now = time.monotonic()
        for item in sorted(data.pop('_networks'), key=lambda entry: entry['signal'], reverse=True)[:256]:
            ident = secrets.token_urlsafe(16)
            networks[ident] = (now, item)
            visible.append({key: value for key, value in item.items() if not key.startswith('_')} | {'id': ident})
        data['networks'] = visible
        data['checkedAt'] = time.time()
        with self.lock:
            self.networks, self.cache = networks, data

    def work(self, action, network, password):
        error = None
        try:
            with self.backend() as bus:
                self.active(bus)
                if action in POWER:
                    bus.power(action)
                elif action == 'scan':
                    self.refresh(bus, True)
                else:
                    # Recheck OS permissions, never add a polkit override.
                    if not bus.wifi()['canConnect']:
                        raise Refused('NetworkManager did not allow connection changes for this session.')
                    bus.connect(network, password)
                    self.refresh(bus)
        except Refused as exc:
            error = str(exc)
        except Exception:
            # DBus errors can contain connection settings/secrets. Never echo
            # or log them, including tracebacks and failed-call parameters.
            error = 'Desktop action failed or was denied by the OS. Check session permissions, NetworkManager, and device availability.'
        finally:
            password = ''
        with self.lock:
            self.job.update(state='failed' if error else 'succeeded', error=error)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def allowed(self, write=False):
        return (self.headers.get('Host') in ('127.0.0.1:8080', '127.0.0.1:8085')
                and self.headers.get('X-Nova-Desktop') == '1'
                and self.headers.get('Origin', '' if write else ORIGIN) == ORIGIN
                and self.headers.get('Sec-Fetch-Site', 'same-origin') in ('same-origin', 'none'))

    def do_GET(self):
        if not self.allowed():
            self.send(403, {'error': 'Local same-origin desktop access required.'})
        elif self.path == '/status':
            self.send(200, self.server.controls.snapshot())
        else:
            self.send(404, {'error': 'Not found.'})

    def do_POST(self):
        if not self.allowed(True):
            self.send(403, {'error': 'Local same-origin desktop access required.'})
            return
        if self.path not in ('/session', '/actions'):
            self.send(404, {'error': 'Not found.'})
            return
        try:
            self.connection.settimeout(5)
            length = int(self.headers.get('Content-Length', 0))
            if (not 0 < length <= 2048 or self.headers.get('Transfer-Encoding')
                    or self.headers.get('Content-Type') != 'application/json'):
                raise Refused('A small JSON body is required.')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise Refused('Invalid request.')
            if self.path == '/session':
                if payload:
                    raise Refused('Empty session request required.')
                self.send(200, {'token': self.server.controls.issue()})
            else:
                auth = self.headers.get('Authorization', '')
                if not auth.startswith('Bearer '):
                    raise Refused('Desktop grant required.')
                self.server.controls.authorize(auth[7:])
                self.server.controls.start(payload)
                self.send(202, self.server.controls.snapshot())
        except (Refused, ValueError, OSError) as exc:
            self.send(409, {'error': str(exc) if isinstance(exc, Refused) else 'Invalid desktop request.'})
        except Exception:
            self.send(503, {'error': 'Desktop session service unavailable. No privilege escalation was attempted.'})


def make_server(address=('127.0.0.1', 8085), controls=None):
    server = ThreadingHTTPServer(address, Handler)
    server.controls = controls or Controls()
    return server


if __name__ == '__main__':
    if os.geteuid() == 0 or not os.environ.get('DISPLAY'):
        raise SystemExit('Start inside the unprivileged graphical login session, never as root.')
    make_server().serve_forever()
