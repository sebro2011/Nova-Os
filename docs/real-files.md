# Real personal files — scoped Ubuntu image integration

## What is implemented

**Files → On this device** is a new mode, independent of the virtual IndexedDB
filesystem and Chromium's existing permission-based **This PC** folder picker.
It works through a local service, so it does not require Firefox to implement
`showDirectoryPicker`. It is an image feature, not unrestricted disk access for
the hosted website.

After an explicit **Allow access to personal folders** click, the view can:

- Browse Documents, Downloads, Desktop, Pictures, Music, and Videos, including
  nested visible folders. Enter/double-click opens a folder or supported text file;
  on a phone, select then tap again to open.
- Create folders/empty files; upload binary files; rename within the current folder.
  Create/upload/rename never overwrite an existing name.
- Read/edit UTF-8 text up to **2 MiB**, save with an original-version check,
  explicitly reload from disk, or download the unsaved draft.
- Download an attachment of any accessible regular file up to **25 MiB**; upload
  files up to the same limit. Binary/HTML/SVG files are not embedded or executed.
- Move files or whole folders to this root's **NOVA Disk Trash**, and restore to
  the original path without overwriting. There is deliberately no permanent-delete
  or automatic Trash-cleanup endpoint yet.
- Filter the current listing by name, manually refresh, disconnect/reconnect,
  and see actual errors rather than fabricated successful writes.

Lists are limited to **500 scanned entries**, including omitted hidden entries.
The displayed subset is sorted folders-first/by name; it is not a globally sorted
or recursively searched view of every item in a huge folder.

## Scope and architecture

```text
Firefox or Chromium / NOVA Files
  → same-origin /__files/ (nginx on 127.0.0.1:8080)
  → nova-files.py (127.0.0.1:8083, systemd User=nova, no sudo)
  → six fixed personal roots only
```

The image creates these root directories with owner `nova` and mode 0700 during
build. Missing roots are reported unavailable, never silently recreated by GET
requests. Root names/paths cannot be supplied by a browser or configured through
this API. Desktop labels and files are the actual disk directories, not NOVA's
virtual desktop icons. Renaming an entire root outside the service may require
restarting the service because its private bind mounts pin those directories.

`nova-files.service` uses `NoNewPrivileges=true`, `ProtectSystem=strict`,
`ProtectHome=tmpfs`, private devices/tmp, and binds only the six personal folders
back into its private /home namespace with read/write access. It does not need
the graphical DBus session or the shell/native-app services. There are no new
sudo rules or arbitrary system commands. The original Home, browser profile,
`.ssh`, `.config`, Flatpak data, and other users' homes are not exposed through
the file API. No USB volumes, arbitrary mount roots, or full `/home/nova` browsing
are implemented in this iteration.

### Path handling

Every directory walk uses anchored directory file descriptors with
`O_DIRECTORY|O_NOFOLLOW`; file operations use `dir_fd` APIs, not joined untrusted
absolute paths or a `resolve()`-then-open check. Roots/relative components are
validated on every operation. Dot-prefixed names, `.`/`..`, slashes/backslashes,
control characters, invalid Unicode, overlong names, and paths beyond 32
components are rejected. Hidden files are intentionally not an optional toggle.

Symlinks, regular files with multiple hard links, special files/FIFOs, and foreign
filesystem devices are blocked. A blocked item can be displayed but is not
editable/downloadable/renamable/trashable through this API. Reads are size-bounded
and use nonblocking opens so FIFOs cannot hang a request. Native Linux
permissions remain in force; this service cannot grant administrator access.

Safe publishing/rename/restore require Linux `renameat2(RENAME_NOREPLACE)`. If it
is unavailable, the operation fails instead of falling back to a racy overwrite.
Folder moves do not recursively follow links in the moved directory tree.

This is defense in depth, **not isolation from a malicious local program running
as `nova` or from root**. Such a program can manipulate its own files concurrently;
the existing shell agent already has the user's ordinary privileges. Systemd
namespace isolation and privileged/nested bind-mount behavior still need image
validation; don't claim the offline tests establish a full security sandbox.

## Access and HTTP security

All endpoints require `X-Nova-Files: 1` and the exact local Host. Cross-origin
Origin/Sec-Fetch-Site values are rejected and no CORS permissions are granted.
POST also requires the exact `http://127.0.0.1:8080` Origin and an appropriate
content type. Plain forms and DNS-rebinding hostnames do not authorize access.

- `GET /status`: fixed root metadata/availability and limits; no personal listing
  or grant, no file/directory creation.
- `POST /connect` with `{}`: explicit UI consent issues an opaque access token.
- All listing/read/write/upload/download/Trash operations require that token in
  the Authorization header. It is in component memory, never localStorage/IDB,
  cookies, or a URL. Up to 16 grants exist per service; they expire after one
  hour of inactivity, are revoked on Disconnect/view unmount when possible, and
  vanish when the service restarts. Reconnect revokes the previous token first.
- `POST /disconnect`: revokes the supplied grant.
- `GET /list`, `/text`, `/download`, `/trash`: exact `root` and JSON relative
  `path` query fields. Personal paths go only to the loopback service.
- `POST /actions`: exact action/root/path/payload fields; actions are create,
  save, rename, trash, restore. No permanent delete, chmod, execute, or shell API.
- `POST /upload`: raw octet-stream bytes and bounded root/path/name query fields.

Responses are no-store/nosniff. Downloads are octet-stream attachments with a
sandbox CSP, not served as same-origin active HTML. The service never logs paths,
filenames, or document contents. All three local APIs bypass the PWA's caches and
navigation fallbacks. A hosted deployment shows an explanatory fallback; merely
opening virtual Files does not probe/authorize disk access.

These protections do not stop a trusted same-origin script/XSS from imitating
consent. The grant is a UX/capability lifecycle, not OS authentication or a defense
against other programs with this user's privileges.

## Saving, conflicts, and failure recovery

Opening a text file returns a version hash of its contents and inode/device,
size, mtime, and ctime. Save requires that version and checks the opened file
and final directory entry before an atomic sibling-temp replacement. A conflict
returns 409 and the UI preserves the unsaved draft, offering Download draft or
an explicit, confirmed Reload disk version. Switching modes/roots or closing the
Files window also guards unsaved edits. Create/rename/restore conflicts leave
existing targets untouched. Temp writes are fsynced and cleaned on normal errors.

The save check is optimistic, **not a filesystem compare-and-swap**: an external
program that writes in the tiny interval between the final check and replace
can still race it. There is no shared locking contract with arbitrary editors,
cross-process transaction system, or automatic merge. Atomic replacement changes
the inode and preserves ordinary permission bits, not ACLs/xattrs/ownership
metadata or every editor's save semantics. Hard-linked files are refused. Power
loss and interrupted HTTP responses require inspection/refresh; a request timeout
or error does not guarantee that a previously authorized mutation was rolled
back. Do not blindly repeat uncertain operations or treat this as backup software.

## Trash and persistence

Each root holds its own hidden `.nova-trash/files` and `.nova-trash/info`
directories, created only on an authorized Trash action. Keeping Trash in the
same bound root avoids cross-mount rename/copy-delete operations. Payload names
are opaque random IDs; metadata stores the original validated relative path and
deletion time. Restore revalidates metadata and every target directory, and
fails safely if a parent is missing or an item with that name already exists.
This is **not** freedesktop Trash, the virtual Files Trash, or another app's Trash.

A crash between metadata creation and the move can leave an orphan record;
invalid/orphaned records are omitted and counted rather than followed/restored.
There is no automatic repair/cleanup or permanent erase in this release. Moving
a large folder into Trash does not free its disk space. Restore it and use a
trusted external file manager/administrator for any deliberate permanent cleanup.

The roots and their Trash persist on installed disks or live `/home union`
persistence. A normal volatile live session loses them on reboot. NOVA's JSON
browser-data backup **does not contain these disk files** or native app data.
Keep a separate real-file backup before maintenance or reinstalling.

## Deliberate remaining limitations

No full Home/system browsing, arbitrary connected-directory grants, USB mounting,
copy/paste/move between roots, recursive search, automatic directory watcher,
large-file streaming above 25 MiB, native-app launch/file associations, or direct
NOVA Office import/open of binary disk files is implemented yet. Use explicit
upload/download/import or a native application's file dialog where appropriate.
The browser-picker and virtual files remain independent modes rather than being
silently merged into a single storage system.

## Validation

Offline tests use disposable directories and local HTTP servers, not the real
NOVA user's files. They cover actual filesystem creation/read/save, optimistic
conflicts, Unicode names, no-overwrite operations, Trash/Restore, malformed
metadata, traversal, symlinks/hard links/FIFOs, size/list limits, capability expiry,
cross-origin/Host denials, bounded uploads, and attachment headers. Client/UI
tests cover consent, errors, drafts/close guards, and unchanged virtual/picker modes.

```bash
bash bootable/tests/test-image-config.sh
python3 -m unittest discover -s bootable/tests -p 'test_*.py' -v
npm test
npm run typecheck
npm run lint
npm run build
npm run test:pwa
```

ISO build, boot, and graphical-session tests remain deferred. When resumed, verify
systemd's private Home namespace and write permissions for exactly these roots,
nginx upload limits, Firefox download behavior, editing files from native apps,
connection expiry, unsaved-draft navigation, Trash restoration, and persistence
across installed/live reboots. Read the unit's journal on startup failures; do not
work around isolation problems by running the service as root or exposing all Home.
