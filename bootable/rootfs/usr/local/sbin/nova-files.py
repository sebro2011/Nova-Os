#!/usr/bin/env python3
"""Unprivileged personal-folder bridge, not an arbitrary filesystem/shell API.

Linux only. All path traversal is relative to open, no-follow directory FDs.
The systemd unit also hides the rest of /home with a private mount namespace.
"""
import ctypes
import errno
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import stat
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
import uuid

ORIGIN = 'http://127.0.0.1:8080'
ROOTS = {name.lower(): name for name in ('Documents', 'Downloads', 'Desktop', 'Pictures', 'Music', 'Videos')}
TEXT_LIMIT = 2 * 1024 * 1024
UPLOAD_LIMIT = 25 * 1024 * 1024
LIST_LIMIT = 500
TEXT_EXT = set('txt md csv json log xml yml yaml ini conf cfg html htm css js mjs cjs ts tsx jsx svg sh py rs go java c h cpp hpp cs rb php sql toml properties gradle ps1 bat cmd'.split())
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
LIBC = ctypes.CDLL(None, use_errno=True)
RENAME = getattr(LIBC, 'renameat2', None)
if RENAME:
    RENAME.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    RENAME.restype = ctypes.c_int


class FileError(Exception):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.code = code


def name_ok(name):
    if (not isinstance(name, str) or not name or name.startswith('.') or '/' in name or '\\' in name
            or any(ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF for c in name)
            or len(name.encode('utf-8')) > 255):
        raise FileError('Use a visible filename without slashes, dot-prefixes, or control characters (up to 255 UTF-8 bytes).')
    return name


def path_ok(path):
    if not isinstance(path, list) or len(path) > 32:
        raise FileError('Invalid relative folder path.')
    return [name_ok(part) for part in path]


def no_replace(source_fd, source, target_fd, target):
    if RENAME is None:
        raise FileError('Safe no-overwrite rename is unavailable on this system.', 503)
    if RENAME(source_fd, os.fsencode(source), target_fd, os.fsencode(target), 1) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def version(info, content):
    identity = f'{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}:'.encode()
    return hashlib.sha256(identity + content).hexdigest()


class FileStore:
    def __init__(self, home=None):
        self.home = Path(home) if home is not None else Path('/home/nova')
        self.lock = threading.RLock()

    @contextmanager
    def directory(self, root, parts):
        path_ok(parts)
        if not isinstance(root, str) or root not in ROOTS:
            raise FileError('Choose one of the personal folders.')
        # Home is an image-owned, fixed location; clients cannot change it.
        home = os.open(self.home, DIR_FLAGS)
        fd = None
        try:
            fd = os.open(ROOTS[root], DIR_FLAGS, dir_fd=home)
            device = os.fstat(fd).st_dev
            for part in parts:
                child = os.open(part, DIR_FLAGS, dir_fd=fd)
                if os.fstat(child).st_dev != device:
                    os.close(child)
                    raise FileError('Mounted volumes are not exposed by this personal-folder bridge.', 403)
                os.close(fd)
                fd = child
            yield fd
        finally:
            os.close(home)
            if fd is not None:
                os.close(fd)

    @contextmanager
    def regular(self, parent, name, writable=False):
        fd = os.open(name, FILE_FLAGS | (os.O_RDWR if writable else os.O_RDONLY), dir_fd=parent)
        try:
            self.safe_info(os.fstat(fd), os.fstat(parent).st_dev)
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise FileError('Only regular files can be read or edited.', 403)
            yield fd
        finally:
            os.close(fd)

    @staticmethod
    def safe_info(info, device):
        if (info.st_dev != device or stat.S_ISLNK(info.st_mode)
                or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
                or (stat.S_ISREG(info.st_mode) and info.st_nlink != 1)):
            raise FileError('Links, special files, and foreign mounted volumes are blocked.', 403)
        return info

    def status(self):
        roots = []
        for key, title in ROOTS.items():
            try:
                with self.directory(key, []):
                    available = True
            except (OSError, FileError):
                available = False
            roots.append({'id': key, 'name': title, 'available': available})
        return {'apiVersion': 1, 'roots': roots,
                'limits': {'textBytes': TEXT_LIMIT, 'uploadBytes': UPLOAD_LIMIT, 'listEntries': LIST_LIMIT}}

    def listing(self, root, path):
        entries = []
        skipped = 0
        truncated = False
        with self.lock, self.directory(root, path) as fd, os.scandir(fd) as scan:
            for item in scan:
                if len(entries) + skipped >= LIST_LIMIT:
                    truncated = True
                    break
                try:
                    name_ok(item.name)
                except FileError:
                    skipped += 1
                    continue
                try:
                    info = item.stat(follow_symlinks=False)
                    blocked = False
                    try:
                        self.safe_info(info, os.fstat(fd).st_dev)
                    except FileError:
                        blocked = True
                    entries.append({'name': item.name, 'kind': 'blocked' if blocked else 'folder' if stat.S_ISDIR(info.st_mode) else 'file',
                                    'size': info.st_size if stat.S_ISREG(info.st_mode) and not blocked else None,
                                    'modifiedAt': info.st_mtime})
                except FileNotFoundError:
                    continue
        entries.sort(key=lambda entry: (entry['kind'] != 'folder', entry['name'].casefold()))
        return {'entries': entries, 'truncated': truncated, 'skipped': skipped}

    @staticmethod
    def text_name(name):
        return name.rsplit('.', 1)[-1].lower() in TEXT_EXT or name.lower() in ('readme', 'license', 'makefile', 'dockerfile')

    def read(self, root, path, text=False):
        path_ok(path)
        if not path:
            raise FileError('Select a file.')
        if text and not self.text_name(path[-1]):
            raise FileError('This file type is not supported by the text editor. Download a copy instead.', 415)
        limit = TEXT_LIMIT if text else UPLOAD_LIMIT
        with self.lock, self.directory(root, path[:-1]) as parent, self.regular(parent, path[-1]) as fd:
            before = os.fstat(fd)
            if before.st_size > limit:
                raise FileError(f'File exceeds the {limit // 1024 // 1024} MiB limit.', 413)
            with os.fdopen(os.dup(fd), 'rb') as handle:
                content = handle.read(limit + 1)
            after = os.fstat(fd)
            if len(content) > limit:
                raise FileError('File grew beyond the size limit.', 413)
            if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                raise FileError('File changed while it was being read. Reload and try again.', 409)
            if text:
                try:
                    decoded = content.decode('utf-8')
                except UnicodeDecodeError as exc:
                    raise FileError('The editor supports UTF-8 text only.', 415) from exc
                if '\x00' in decoded:
                    raise FileError('Binary content cannot be edited as text.', 415)
                return {'content': decoded, 'version': version(after, content)}
            return content

    def create(self, root, path, name, kind, content=b''):
        name_ok(name)
        path_ok(path)
        if len(path) >= 32:
            raise FileError('Maximum folder depth reached.')
        if kind not in ('file', 'folder') or not isinstance(content, bytes) or len(content) > UPLOAD_LIMIT:
            raise FileError('Invalid file creation request.')
        with self.lock, self.directory(root, path) as fd:
            if kind == 'folder':
                os.mkdir(name, 0o700, dir_fd=fd)
            else:
                # Write to an unguessable private sibling, then publish without
                # overwriting anything, including a concurrently-created target.
                temp = '.nova-write-' + uuid.uuid4().hex
                file_fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | FILE_FLAGS, 0o600, dir_fd=fd)
                try:
                    with os.fdopen(file_fd, 'wb') as handle:
                        handle.write(content)
                        handle.flush()
                        os.fsync(handle.fileno())
                    no_replace(fd, temp, fd, name)
                finally:
                    try:
                        os.unlink(temp, dir_fd=fd)
                    except FileNotFoundError:
                        pass
        return {'ok': True}

    def save(self, root, path, content, expected):
        path_ok(path)
        if (not path or not isinstance(content, str) or not self.text_name(path[-1])
                or not isinstance(expected, str) or not re.fullmatch('[0-9a-f]{64}', expected)):
            raise FileError('A supported text file and its original version are required.')
        raw = content.encode('utf-8')
        if len(raw) > TEXT_LIMIT or '\x00' in content:
            raise FileError('Text must be UTF-8 without NUL characters and at most 2 MiB.', 413)
        with self.lock, self.directory(root, path[:-1]) as parent, self.regular(parent, path[-1], writable=True) as fd:
            info = os.fstat(fd)
            if info.st_size > TEXT_LIMIT:
                raise FileError('File is now too large for the text editor.', 413)
            with os.fdopen(os.dup(fd), 'rb') as handle:
                existing = handle.read(TEXT_LIMIT + 1)
            if version(os.fstat(fd), existing) != expected:
                raise FileError('The file changed on disk. Your draft is kept; download it or reload the disk version.', 409)
            temp = '.nova-write-' + uuid.uuid4().hex
            temp_fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | FILE_FLAGS, 0o600, dir_fd=parent)
            try:
                with os.fdopen(temp_fd, 'wb') as handle:
                    handle.write(raw)
                    os.fchmod(handle.fileno(), stat.S_IMODE(info.st_mode) & 0o777)
                    handle.flush()
                    os.fsync(handle.fileno())
                current = os.stat(path[-1], dir_fd=parent, follow_symlinks=False)
                if (current.st_ino, current.st_dev, current.st_mtime_ns, current.st_ctime_ns, current.st_size) != (info.st_ino, info.st_dev, info.st_mtime_ns, info.st_ctime_ns, info.st_size):
                    raise FileError('The file changed on disk. Your draft has not been saved.', 409)
                os.replace(temp, path[-1], src_dir_fd=parent, dst_dir_fd=parent)
            finally:
                try:
                    os.unlink(temp, dir_fd=parent)
                except FileNotFoundError:
                    pass
            # Return the new version, not an assumed client-side timestamp.
            return self.read(root, path, text=True)

    def rename(self, root, path, name):
        path_ok(path)
        name_ok(name)
        if not path:
            raise FileError('Personal folder roots cannot be renamed.')
        with self.lock, self.directory(root, path[:-1]) as fd:
            self.safe_info(os.stat(path[-1], dir_fd=fd, follow_symlinks=False), os.fstat(fd).st_dev)
            if path[-1] != name:
                no_replace(fd, path[-1], fd, name)
        return {'ok': True}

    @contextmanager
    def trash_dirs(self, root, create=False):
        descriptors = []
        with self.directory(root, []) as fd:
            try:
                for parent, name in [(fd, '.nova-trash')]:
                    if create:
                        try:
                            os.mkdir(name, 0o700, dir_fd=parent)
                        except FileExistsError:
                            pass
                    trash = os.open(name, DIR_FLAGS, dir_fd=parent)
                    descriptors.append(trash)
                for name in ('files', 'info'):
                    if create:
                        try:
                            os.mkdir(name, 0o700, dir_fd=trash)
                        except FileExistsError:
                            pass
                    child = os.open(name, DIR_FLAGS, dir_fd=trash)
                    if os.fstat(child).st_dev != os.fstat(fd).st_dev:
                        os.close(child)
                        raise FileError('Trash must stay on the same filesystem.', 403)
                    descriptors.append(child)
                yield descriptors[-2], descriptors[-1]
            finally:
                for item in reversed(descriptors):
                    os.close(item)

    def trash(self, root, path):
        path_ok(path)
        if not path:
            raise FileError('Personal folder roots cannot be trashed.')
        token = uuid.uuid4().hex
        with self.lock, self.directory(root, path[:-1]) as parent, self.trash_dirs(root, create=True) as (files, info):
            self.safe_info(os.stat(path[-1], dir_fd=parent, follow_symlinks=False), os.fstat(parent).st_dev)
            record = json.dumps({'path': path, 'deletedAt': time.time()}, ensure_ascii=False).encode('utf-8')
            fd = os.open(token, os.O_WRONLY | os.O_CREAT | os.O_EXCL | FILE_FLAGS, 0o600, dir_fd=info)
            try:
                with os.fdopen(fd, 'wb') as handle:
                    handle.write(record)
                    handle.flush()
                    os.fsync(handle.fileno())
                no_replace(parent, path[-1], files, token)
            except Exception:
                os.unlink(token, dir_fd=info)
                raise
        return {'ok': True}

    def trash_record(self, info, token):
        if not isinstance(token, str) or not re.fullmatch('[0-9a-f]{32}', token):
            raise FileError('Invalid Trash entry.')
        with self.regular(info, token) as fd, os.fdopen(os.dup(fd), 'rb') as handle:
            raw = handle.read(16385)
        if len(raw) > 16384:
            raise FileError('Invalid Trash metadata.')
        try:
            data = json.loads(raw)
            path_ok(data['path'])
            if (not data['path'] or type(data['deletedAt']) not in (int, float)
                    or not math.isfinite(data['deletedAt']) or not 0 <= data['deletedAt'] < 1e12):
                raise ValueError('invalid metadata')
            return data
        except (KeyError, ValueError, TypeError) as exc:
            raise FileError('Invalid Trash metadata; the entry was not restored.') from exc

    def trash_list(self, root):
        entries = []
        skipped = 0
        truncated = False
        try:
            with self.lock, self.trash_dirs(root) as (files, info), os.scandir(info) as scan:
                for item in scan:
                    if len(entries) + skipped >= LIST_LIMIT:
                        truncated = True
                        break
                    try:
                        record = self.trash_record(info, item.name)
                        data = self.safe_info(os.stat(item.name, dir_fd=files, follow_symlinks=False), os.fstat(files).st_dev)
                        entries.append({'id': item.name, 'name': record['path'][-1], 'path': record['path'],
                                        'deletedAt': record['deletedAt'], 'kind': 'folder' if stat.S_ISDIR(data.st_mode) else 'file'})
                    except (OSError, FileError):
                        skipped += 1
        except FileNotFoundError:
            pass
        entries.sort(key=lambda entry: -entry['deletedAt'])
        return {'entries': entries, 'skipped': skipped, 'truncated': truncated}

    def restore(self, root, token):
        with self.lock, self.trash_dirs(root) as (files, info):
            record = self.trash_record(info, token)
            self.safe_info(os.stat(token, dir_fd=files, follow_symlinks=False), os.fstat(files).st_dev)
            with self.directory(root, record['path'][:-1]) as parent:
                no_replace(files, token, parent, record['path'][-1])
            # A metadata cleanup failure must not imply that the restore failed.
            try:
                os.unlink(token, dir_fd=info)
            except OSError:
                pass
        return {'ok': True}


class Handler(BaseHTTPRequestHandler):
    server_version = 'nova-files/1.0'

    def log_message(self, *_args):
        pass  # Never log personal paths, filenames, or document contents.

    def reply(self, code, data):
        payload = json.dumps(data).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'none'; sandbox")
        super().end_headers()

    def access(self, write=False, token=True):
        if (self.headers.get('Host') not in ('127.0.0.1:8080', '127.0.0.1:8083')
                or self.headers.get('X-Nova-Files') != '1'
                or (write and self.headers.get('Origin') != ORIGIN)
                or self.headers.get('Origin', ORIGIN) != ORIGIN
                or self.headers.get('Sec-Fetch-Site', 'same-origin') not in ('same-origin', 'none')):
            raise FileError('A same-origin local NOVA request is required.', 403)
        if token:
            auth = self.headers.get('Authorization', '')
            with self.server.session_lock:
                deadline = self.server.sessions.get(auth)
                if deadline is None or deadline <= time.monotonic():
                    raise FileError('Reconnect personal folders; this access session expired.', 401)
                self.server.sessions[auth] = time.monotonic() + 3600

    @staticmethod
    def fields(data, expected):
        if not isinstance(data, dict) or set(data) != set(expected):
            raise FileError('Invalid file operation fields.')

    def failure(self, exc):
        if isinstance(exc, FileError):
            self.reply(exc.code, {'error': str(exc)})
        elif isinstance(exc, (ValueError, UnicodeError)):
            self.reply(400, {'error': 'Invalid UTF-8 JSON request.'})
        elif isinstance(exc, OSError):
            code, message = {
                errno.ENOENT: (404, 'Item or personal folder is missing. Refresh the listing.'),
                errno.EEXIST: (409, 'An item with that name already exists. Nothing was overwritten.'),
                errno.EACCES: (403, 'Permission denied. File permissions were not changed.'),
                errno.EPERM: (403, 'This operation is not permitted.'),
                errno.EROFS: (403, 'This folder is read-only.'),
                errno.ENOSPC: (507, 'Not enough disk space; the operation could not finish.'),
                errno.EDQUOT: (507, 'The disk quota is exhausted.'),
                errno.ELOOP: (403, 'Symbolic links are blocked.'),
                errno.ENOTDIR: (403, 'A path component is not an accessible folder.'),
                errno.EXDEV: (403, 'Cross-filesystem moves are not supported.'),
            }.get(exc.errno, (500, 'The disk operation failed. Refresh before retrying.'))
            self.reply(code, {'error': message})
        else:
            self.reply(500, {'error': 'The file service could not complete the operation.'})

    def do_GET(self):
        try:
            route = urlsplit(self.path)
            if route.path == '/status' and not route.query:
                self.access(token=False)
                self.reply(200, self.server.store.status())
                return
            self.access()
            query = parse_qs(route.query, keep_blank_values=True)
            self.fields(query, ('root', 'path'))
            if any(len(value) != 1 for value in query.values()):
                raise FileError('Duplicate file query fields.')
            root, path = query['root'][0], json.loads(query['path'][0])
            if route.path == '/list':
                result = self.server.store.listing(root, path)
            elif route.path == '/text':
                result = self.server.store.read(root, path, text=True)
            elif route.path == '/trash' and path == []:
                result = self.server.store.trash_list(root)
            elif route.path == '/download':
                content = self.server.store.read(root, path)
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Disposition', 'attachment')
                self.send_header('Content-Length', str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            else:
                raise FileError('Unknown file endpoint.', 404)
            self.reply(200, result)
        except Exception as exc:
            self.failure(exc)

    def do_POST(self):
        try:
            self.connection.settimeout(30)
            route = urlsplit(self.path)
            self.access(write=True, token=route.path == '/actions' or route.path in ('/upload', '/disconnect'))
            length = int(self.headers.get('Content-Length', '-1'))
            if route.path == '/upload':
                if self.headers.get('Content-Type') != 'application/octet-stream' or not 0 <= length <= UPLOAD_LIMIT:
                    raise FileError('Uploads must be raw files of at most 25 MiB.', 413)
                query = parse_qs(route.query, keep_blank_values=True)
                self.fields(query, ('root', 'path', 'name'))
                if any(len(value) != 1 for value in query.values()):
                    raise FileError('Duplicate upload query fields.')
                body = self.rfile.read(length)
                if len(body) != length:
                    raise FileError('Upload was interrupted.')
                result = self.server.store.create(query['root'][0], json.loads(query['path'][0]), query['name'][0], 'file', body)
            else:
                if self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json' or not 0 < length <= TEXT_LIMIT * 6 + 8192:
                    raise FileError('A bounded JSON body is required.', 413)
                raw = self.rfile.read(length)
                data = json.loads(raw)
                if route.path == '/connect':
                    self.fields(data, ())
                    token = 'Bearer ' + secrets.token_urlsafe(32)
                    with self.server.session_lock:
                        self.server.sessions = {key: value for key, value in self.server.sessions.items() if value > time.monotonic()}
                        if len(self.server.sessions) >= 16:
                            raise FileError('Too many connected file views. Disconnect another view or wait for it to expire.', 429)
                        self.server.sessions[token] = time.monotonic() + 3600
                    result = {'token': token}
                elif route.path == '/disconnect':
                    self.fields(data, ())
                    with self.server.session_lock:
                        self.server.sessions.pop(self.headers.get('Authorization'), None)
                    result = {'ok': True}
                elif route.path == '/actions':
                    self.fields(data, ('action', 'root', 'path', 'payload'))
                    action, root, path, payload = data['action'], data['root'], data['path'], data['payload']
                    path_ok(path)
                    if action == 'create':
                        self.fields(payload, ('name', 'kind'))
                        result = self.server.store.create(root, path, payload['name'], payload['kind'])
                    elif action == 'save':
                        self.fields(payload, ('content', 'version'))
                        result = self.server.store.save(root, path, payload['content'], payload['version'])
                    elif action == 'rename':
                        self.fields(payload, ('name',))
                        result = self.server.store.rename(root, path, payload['name'])
                    elif action == 'trash':
                        self.fields(payload, ())
                        result = self.server.store.trash(root, path)
                    elif action == 'restore' and path == []:
                        self.fields(payload, ('id',))
                        result = self.server.store.restore(root, payload['id'])
                    else:
                        raise FileError('Unknown personal-file action.')
                else:
                    raise FileError('Unknown file endpoint.', 404)
            self.reply(200, result)
        except Exception as exc:
            self.failure(exc)


def make_server(address, store):
    server = ThreadingHTTPServer(address, Handler)
    server.store = store
    server.sessions = {}
    server.session_lock = threading.Lock()
    return server


def main():
    if os.geteuid() == 0:
        raise SystemExit('Run nova-files as the unprivileged nova user, never root.')
    make_server(('127.0.0.1', 8083), FileStore()).serve_forever()


if __name__ == '__main__':
    main()
