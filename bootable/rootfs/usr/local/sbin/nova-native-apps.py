#!/usr/bin/env python3
"""Session-owned, loopback-only Flatpak bridge. Never run as root.

Started inside NOVA's X/DBus session, NOT by the NoNewPrivileges system agent.
Only a fixed root-owned catalog and the verified user Flathub remote are managed.
No shell commands, paths, remote URLs, or arbitrary app IDs are accepted by HTTP.
"""

import configparser
import json
import os
import re
import tempfile
from pathlib import Path
import selectors
import shutil
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CATALOG = Path('/usr/share/nova/native-apps.json')
FLATPAK = '/usr/bin/flatpak'
ORIGIN = 'http://127.0.0.1:8080'
REMOTE_FILE = 'https://flathub.org/repo/flathub.flatpakrepo'
REMOTE_URLS = {'https://dl.flathub.org/repo/', 'https://flathub.org/repo/'}
MAX_OUTPUT = 16_384
MAX_QUERY_OUTPUT = 512 * 1024
AUTO_INTERVAL = 24 * 60 * 60
AUTO_START_DELAY = 60
CATALOG_TARGET = 'catalog'
UPDATE_MODES = ('off', 'check', 'update')


class NativeApps:
    def __init__(self, catalog_path=CATALOG, settings_path=None):
        self.apps = json.loads(catalog_path.read_text(encoding='utf-8'))
        self.ids = {app['id'] for app in self.apps}
        self.lock = threading.Lock()
        self.job = None
        # Keep session DISPLAY, DBUS_SESSION_BUS_ADDRESS, and XAUTHORITY, but
        # fix Flatpak's user storage and executable search path.
        self.env = dict(os.environ)
        self.env.update(PATH='/usr/local/bin:/usr/bin:/bin',
                        XDG_DATA_HOME=str(Path.home() / '.local/share'),
                        XDG_CONFIG_HOME=str(Path.home() / '.config'),
                        FLATPAK_USER_DIR=str(Path.home() / '.local/share/flatpak'))
        self.settings_path = settings_path or Path.home() / '.config/nova/native-updates.json'
        self.started_at = time.time()
        self.updates = {'checkedAt': None, 'refs': [], 'error': None, 'stale': True}
        self.settings_error = None
        self.settings = {'mode': 'off', 'lastAttemptAt': None}
        try:
            saved = json.loads(self.settings_path.read_text(encoding='utf-8'))
            if (not isinstance(saved, dict) or saved.get('mode') not in UPDATE_MODES
                    or not self.valid_timestamp(saved.get('lastAttemptAt'))):
                raise ValueError('Invalid update preferences')
            self.settings = {'mode': saved['mode'], 'lastAttemptAt': saved.get('lastAttemptAt')}
        except FileNotFoundError:
            pass
        except (ValueError, OSError):
            # Fail closed: a corrupt/unreadable file must never enable downloads.
            self.settings_error = 'Update preferences could not be loaded. Automatic updates are off; save a preference to repair them.'

    @staticmethod
    def valid_timestamp(value):
        return value is None or (type(value) in (int, float) and 0 <= value < 1e12)

    def save_settings_locked(self, settings):
        """Atomic user-only storage. Caller holds self.lock; commit memory last."""
        self.settings_path.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix='.native-updates-', dir=self.settings_path.parent)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as handle:
                json.dump(settings, handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(name, self.settings_path)
        finally:
            if os.path.exists(name):
                os.unlink(name)
        self.settings = dict(settings)
        self.settings_error = None

    def policy_locked(self):
        return dict(self.settings, intervalHours=24, error=self.settings_error)

    def set_policy(self, mode):
        if not isinstance(mode, str) or mode not in UPDATE_MODES:
            raise ValueError('Choose off, check, or update.')
        with self.lock:
            try:
                self.save_settings_locked(dict(self.settings, mode=mode))
            except OSError:
                # A failed opt-out save must not leave background downloads
                # running unchecked in this service. The old on-disk mode may
                # return after restart, so keep this pause visible to the user.
                self.settings_error = 'Preference was not saved. Automatic work is paused for this session. Retry saving before restarting; the old on-disk preference may return.'
                raise
            return self.policy_locked()

    def installed_refs(self):
        """Exact local refs, filtered to catalog apps installed from Flathub."""
        result = subprocess.run(
            [FLATPAK, 'list', '--user', '--app', '--columns=application,origin,branch,arch'],
            capture_output=True, text=True, timeout=8, check=True, env=self.env)
        refs = {}
        for line in result.stdout.splitlines():
            fields = line.split('\t')
            if len(fields) != 4:
                raise RuntimeError('Unexpected installed Flatpak ref data. No updates were applied.')
            app_id, origin, branch, arch = fields
            if app_id in self.ids and origin == 'flathub':
                if not all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', part) for part in (branch, arch)):
                    raise RuntimeError('Invalid installed Flatpak ref. No updates were applied.')
                refs[f'app/{app_id}/{arch}/{branch}'] = app_id
        return refs

    def check_updates(self):
        try:
            installed = self.installed_refs()
            pending = []
            if installed:
                # Checking updates never creates a remote or installs anything.
                self.ensure_remote(allow_add=False)
                raw = self.command(['remote-ls', '--user', '--app', '--updates', '--show-details', '--arch=*',
                                    '--columns=application,branch,arch', 'flathub'],
                                   timeout=120, capture=True)
                seen = set()
                for line in raw.splitlines():
                    fields = line.split('\t')
                    if len(fields) != 3:
                        raise RuntimeError('Unexpected remote Flatpak update data. Check again later.')
                    app_id, branch, arch = fields
                    ref = f'app/{app_id}/{arch}/{branch}'
                    if ref in installed and ref not in seen:
                        seen.add(ref)
                        pending.append({'appId': app_id, 'ref': ref})
            with self.lock:
                self.updates = {'checkedAt': time.time(), 'refs': pending, 'error': None, 'stale': False}
            self.append(f'Checked the installed catalog: {len(pending)} app ref update(s) available.\n')
            return pending
        except Exception as exc:
            with self.lock:
                self.updates['error'] = str(exc)[:1000]
                self.updates['stale'] = True
            raise

    def apply_updates(self, app_id):
        pending = self.check_updates()
        targets = [item for item in pending if app_id == CATALOG_TARGET or item['appId'] == app_id]
        if not targets:
            self.append('No matching catalog app updates are available.\n')
        for item in targets:
            with self.lock:
                automatic = self.job.get('source') == 'automatic'
                if automatic and (self.settings_error or self.settings['mode'] != 'update'):
                    raise RuntimeError('Automatic updates were turned off. Remaining app updates were skipped.')
            # Revalidate after the network check. Do not turn an uninstalled app
            # into a new install, or follow an externally changed remote/ref.
            self.ensure_remote(allow_add=False)
            if self.installed_refs().get(item['ref']) != item['appId']:
                raise RuntimeError('The installed app changed. Refresh updates before retrying.')
            self.append(f"Updating {item['ref']} for this user. Required runtimes may also be downloaded.\n")
            with self.lock:
                self.updates['stale'] = True
            self.command(['update', '--user', '--app', '--noninteractive', '--assumeyes', item['ref']])
            with self.lock:
                self.updates['refs'] = [entry for entry in self.updates['refs'] if entry['ref'] != item['ref']]
        if targets:
            self.append('Targeted updates completed. Running apps were not restarted. Check again to refresh availability.\n')

    def scheduled_tick(self, now=None):
        now = time.time() if now is None else now
        with self.lock:
            if self.settings_error or self.settings['mode'] == 'off' or now < self.started_at + AUTO_START_DELAY:
                return
            last = self.settings['lastAttemptAt']
            if last is not None and 0 <= now - last < AUTO_INTERVAL:
                return
            if self.job and self.job['state'] in ('queued', 'running'):
                return
            action = 'update-all' if self.settings['mode'] == 'update' else 'check-updates'
        try:
            self.start(action, CATALOG_TARGET, automatic=True, now=now)
        except (BlockingIOError, ValueError):
            # Another action or preference change won the lock. Retry next tick.
            pass
        except OSError:
            with self.lock:
                self.settings_error = 'Could not save the update schedule. Automatic checks are paused until preferences can be saved.'

    def scheduler(self, stop):
        while not stop.wait(60):
            self.scheduled_tick()

    def installed(self):
        result = subprocess.run(
            [FLATPAK, 'list', '--user', '--app', '--columns=application,version,origin'],
            capture_output=True, text=True, timeout=8, check=True, env=self.env)
        entries = {}
        for line in result.stdout.splitlines():
            fields = line.split('\t')
            if len(fields) == 3 and fields[0] in self.ids:
                entries[fields[0]] = {'version': fields[1][:100], 'origin': fields[2]}
        return entries

    def snapshot(self):
        with self.lock:
            return dict(self.job) if self.job else None

    def status(self):
        if not shutil.which(FLATPAK):
            return {'apiVersion': 1, 'available': False, 'apps': [], 'job': None,
                    'error': 'Flatpak is not installed in this image.'}
        installed = self.installed()
        with self.lock:
            updates = dict(self.updates, refs=[dict(item) for item in self.updates['refs']])
            policy = self.policy_locked()
        return {'apiVersion': 1, 'available': True, 'job': self.snapshot(),
                'capabilities': ['flatpak-updates-v1'], 'updates': updates, 'updatePolicy': policy, 'apps': [
            dict(app, installed=app['id'] in installed,
                 version=installed.get(app['id'], {}).get('version'),
                 managed=installed.get(app['id'], {}).get('origin', 'flathub') == 'flathub')
            for app in self.apps]}

    def start(self, action, app_id, automatic=False, now=None):
        batch = action in ('check-updates', 'update-all') and app_id == CATALOG_TARGET
        single = action in ('install', 'remove', 'launch', 'update') and isinstance(app_id, str) and app_id in self.ids
        if not batch and not single:
            raise ValueError('Choose an action and app from the NOVA Linux catalog.')
        now = time.time() if now is None else now
        with self.lock:
            if self.job and self.job['state'] in ('queued', 'running'):
                raise BlockingIOError('Another Linux app operation is running. Wait for it to finish.')
            if automatic:
                expected = 'update-all' if self.settings['mode'] == 'update' else 'check-updates'
                last = self.settings['lastAttemptAt']
                if (self.settings_error or self.settings['mode'] == 'off' or action != expected
                        or (last is not None and 0 <= now - last < AUTO_INTERVAL)):
                    raise ValueError('The automatic update preference or schedule changed.')
            if action in ('check-updates', 'update', 'update-all'):
                # Persist attempts (including failures) to avoid a reboot/retry storm.
                # Saving must succeed before a worker may download anything.
                self.save_settings_locked(dict(self.settings, lastAttemptAt=now))
            self.job = {'id': str(time.monotonic_ns()), 'action': action, 'appId': app_id,
                        'state': 'queued', 'output': '', 'error': None,
                        'source': 'automatic' if automatic else 'manual'}
            job = dict(self.job)
        threading.Thread(target=self.work, args=(action, app_id), daemon=True).start()
        return job

    def append(self, text):
        with self.lock:
            self.job['output'] = (self.job['output'] + text)[-MAX_OUTPUT:]

    def command(self, args, timeout=1800, capture=False):
        """Bounded live output + timeout; kill/reap the entire command group."""
        with self.lock:
            # Serialize the final opt-out check with preference writes and the
            # actual process start, not just with the earlier metadata query.
            if (args[0] == 'update' and self.job.get('source') == 'automatic'
                    and (self.settings_error or self.settings['mode'] != 'update')):
                raise RuntimeError('Automatic updates were turned off before this transaction started.')
            proc = subprocess.Popen([FLATPAK, *args], env=self.env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE if capture else subprocess.STDOUT,
                                    start_new_session=True)
        deadline = time.monotonic() + timeout
        captured = bytearray()
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout, selectors.EVENT_READ)
                if capture:
                    selector.register(proc.stderr, selectors.EVENT_READ)
                while selector.get_map():
                    if time.monotonic() >= deadline:
                        raise TimeoutError('Flatpak operation timed out. Refresh status before retrying.')
                    for key, _ in selector.select(timeout=0.5):
                        chunk = os.read(key.fileobj.fileno(), 4096)
                        if not chunk:
                            selector.unregister(key.fileobj)
                        elif capture and key.fileobj is proc.stdout:
                            captured.extend(chunk)
                            if len(captured) > MAX_QUERY_OUTPUT:
                                raise RuntimeError('Flatpak query output exceeded the safe limit.')
                        else:
                            self.append(chunk.decode('utf-8', errors='replace'))
            code = proc.wait(timeout=max(0.1, deadline - time.monotonic()))
            if code != 0:
                if capture:
                    self.append(captured.decode('utf-8', errors='replace'))
                raise RuntimeError(f'Flatpak exited with code {code}. See the operation output.')
            return captured.decode('utf-8', errors='replace') if capture else None
        finally:
            # Also kill descendants if the parent exited while a child held stdout.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()
            proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()

    def ensure_remote(self, allow_add=True):
        # A pre-existing remote must not silently redirect the catalog elsewhere
        # or bypass signature verification, even if named "flathub".
        config = configparser.ConfigParser(interpolation=None)
        config.read(Path(self.env['FLATPAK_USER_DIR']) / 'repo/config')
        section = 'remote "flathub"'
        if config.has_section(section):
            url = config.get(section, 'url', fallback='')
            verified = config.getboolean(section, 'gpg-verify', fallback=False)
            if url not in REMOTE_URLS or not verified:
                raise RuntimeError('Existing user Flathub remote is not a trusted signed Flathub source. Ask an administrator to repair it.')
        else:
            if not allow_add:
                raise RuntimeError('The signed user Flathub remote is missing. An update check will not create it.')
            self.command(['remote-add', '--user', '--if-not-exists', '--from', 'flathub', REMOTE_FILE], timeout=120)
            # Re-read what Flatpak wrote, instead of assuming setup was successful.
            config.read(Path(self.env['FLATPAK_USER_DIR']) / 'repo/config')
            if (not config.has_section(section)
                    or config.get(section, 'url', fallback='') not in REMOTE_URLS
                    or not config.getboolean(section, 'gpg-verify', fallback=False)):
                raise RuntimeError('Flathub setup did not produce a signed trusted remote.')

    def launch(self, app_id):
        proc = subprocess.Popen([FLATPAK, 'run', '--user', app_id], env=self.env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            code = proc.wait(timeout=1.5)
            if code != 0:
                raise RuntimeError(f'App exited immediately (code {code}). Check the desktop session/Flatpak sandbox logs.')
        except subprocess.TimeoutExpired:
            threading.Thread(target=proc.wait, daemon=True).start()
        self.append('Launch requested in the native desktop session. Use Alt+Tab to switch windows.\n')

    def work(self, action, app_id):
        with self.lock:
            self.job['state'] = 'running'
        try:
            if action in ('check-updates', 'update', 'update-all'):
                if action == 'check-updates':
                    self.check_updates()
                else:
                    self.apply_updates(app_id)
                with self.lock:
                    self.job['state'] = 'succeeded'
                return
            installed = self.installed()
            current = installed.get(app_id)
            if current and current['origin'] != 'flathub':
                raise RuntimeError('This app belongs to another remote and is not managed by NOVA.')
            if action == 'install':
                if current:
                    raise RuntimeError('App is already installed. Refresh the catalog.')
                self.append('Setting up signed Flathub for this user; downloading app and required runtimes.\n')
                self.ensure_remote()
                with self.lock:
                    self.updates['stale'] = True
                self.command(['install', '--user', '--noninteractive', '--assumeyes', 'flathub', app_id])
            elif not current:
                raise RuntimeError('App is not installed for this user. Refresh the catalog.')
            elif action == 'remove':
                # No --delete-data and no global runtime cleanup.
                with self.lock:
                    self.updates['stale'] = True
                self.command(['uninstall', '--user', '--noninteractive', '--assumeyes', app_id])
                self.append('Removed the application. Its user data was not deleted.\n')
            else:
                self.launch(app_id)
            with self.lock:
                if action in ('install', 'remove'):
                    self.updates['stale'] = True
                self.job['state'] = 'succeeded'
        except Exception as exc:
            with self.lock:
                self.job['state'] = 'failed'
                self.job['error'] = str(exc)[:1000]


class Handler(BaseHTTPRequestHandler):
    server_version = 'nova-native/1.0'

    def log_message(self, fmt, *args):
        pass

    def reply(self, code, body):
        payload = json.dumps(body).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)

    def allowed_host(self):
        return self.headers.get('Host') in ('127.0.0.1:8080', '127.0.0.1:8082')

    def do_GET(self):
        if not self.allowed_host():
            self.reply(403, {'error': 'Local NOVA host required.'})
        elif self.path != '/status':
            self.reply(404, {'error': 'Not found.'})
        else:
            try:
                self.reply(200, self.server.manager.status())
            except Exception:
                self.reply(503, {'error': 'Unable to read Flatpak status. Retry after the current operation finishes.'})

    def do_POST(self):
        # Cross-origin pages cannot trigger changes using HTML forms, fetch, or
        # DNS rebinding. No CORS/preflight permission is granted. Origin is the
        # fixed nginx kiosk origin, never an untrusted forwarded header.
        if (not self.allowed_host() or self.headers.get('Origin') != ORIGIN
                or self.headers.get('X-Nova-Native') != '1'
                or self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json'):
            self.reply(403, {'error': 'A same-origin NOVA request is required.'})
            return
        if self.path not in ('/actions', '/update-policy'):
            self.reply(404, {'error': 'Not found.'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 2048:
                raise ValueError('Invalid request size.')
            data = json.loads(self.rfile.read(length))
            if self.path == '/update-policy':
                if not isinstance(data, dict) or set(data) != {'mode'}:
                    raise ValueError('Expected mode only.')
                self.reply(200, {'updatePolicy': self.server.manager.set_policy(data['mode'])})
                return
            if not isinstance(data, dict) or set(data) != {'action', 'appId'}:
                raise ValueError('Expected action and appId only.')
            job = self.server.manager.start(data['action'], data['appId'])
            self.reply(202, {'job': job})
        except BlockingIOError as exc:
            self.reply(409, {'error': str(exc)})
        except (ValueError, TypeError) as exc:
            self.reply(400, {'error': str(exc)})
        except OSError:
            self.reply(503, {'error': 'Unable to save update preferences/schedule. No new operation was started.'})


def main():
    if os.geteuid() == 0:
        raise SystemExit('nova-native-apps must run as the unprivileged desktop user, never root.')
    if not os.environ.get('DISPLAY') or not os.environ.get('DBUS_SESSION_BUS_ADDRESS'):
        raise SystemExit('An active X11 and DBus desktop session is required.')
    server = ThreadingHTTPServer(('127.0.0.1', 8082), Handler)
    server.manager = NativeApps()
    stop = threading.Event()
    threading.Thread(target=server.manager.scheduler, args=(stop,), daemon=True).start()
    try:
        server.serve_forever()
    finally:
        stop.set()
        server.server_close()


if __name__ == '__main__':
    main()
