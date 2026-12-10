# Native Linux apps and Flatpak updates

## Scope / status

App Center → **Linux Apps** manages four curated Flathub applications: VLC,
GIMP, Inkscape, and LibreOffice. This is **user-scoped Flatpak integration** for
the Ubuntu NOVA image, not arbitrary `.deb` execution or a full native window
manager. Native apps open as independent X11/Openbox windows. Use Alt+Tab to
switch between them and the Firefox kiosk. They do not yet appear in NOVA's
web Task Manager, launcher, or dock.

ISO building and VM boot validation were intentionally deferred. Offline backend,
HTTP security, client/UI, and image configuration tests cover the implementation;
real Flatpak downloads/updates, scheduled checks, app launches, portal dialogs, window stacking, and persistence
still require the eventual image/session tests. Do not label these runtime paths
verified based only on the unit tests.

## Session and privilege model

```text
xinit → .xinitrc → dbus-run-session → Openbox
                                  ├─ Firefox kiosk / NOVA UI
                                  └─ nova-native-apps.py (nova user, X11 + DBus environment)
NOVA → /__native/ (nginx, 127.0.0.1:8080)
     → 127.0.0.1:8082 → fixed Flatpak argv, --user only
```

The existing `nova-agent.service` stays unchanged with `NoNewPrivileges=true`.
The new bridge **does not use sudo, the shell command API, or a root service**.
It refuses to start as root or without the graphical session environment. This
separation matters: the system agent's privilege restrictions can prevent
Flatpak's sandbox setup, and it does not have the graphical session's DBus/X11
credentials. We do not disable those restrictions or Flatpak's sandbox.

The image installs Ubuntu's `flatpak`, `xdg-desktop-portal`, and
`xdg-desktop-portal-gtk`, with a GTK portal preference for Openbox. The session
bridge and Firefox are restarted by Openbox autostart if they exit. Logs go to
`/home/nova/native-apps.log` (bridge startup/errors) and the UI's bounded operation
output. Launch output reports a **launch request**, not proof of a visible or
fully functional app; early nonzero process exits are reported as errors.

## Catalog and source trust

`bootable/rootfs/usr/share/nova/native-apps.json` is the root-owned catalog baked
into the image. The UI receives it dynamically; it cannot submit command lines,
filesystem paths, new repository URLs, arbitrary app IDs, or Flatpak options.
Extend the catalog deliberately and rebuild the image to add more applications.

An explicit Install confirmation explains that the official user-level Flathub
remote will be added if missing, and that apps/runtimes may download substantial
data. Only the fixed HTTPS `.flatpakrepo` URL is used. Existing remotes named
`flathub` must point to the official Flathub repository URL and have GPG checking
enabled. Otherwise the job fails instead of trusting a renamed/unsigned mirror.
Newly added remotes are rechecked too. We do not pass `--no-gpg-verify`.

Flatpak runs apps with their published permissions: some permit broad home,
network, device, or X11 access. There is no NOVA permission editor or isolated
security boundary between apps running as the same user. A user can also invoke
Flatpak independently in a real terminal; this API is not a way to restrict an
adversarial local user.

## HTTP protocol

- `GET /__native/status`: protocol version, availability, curated catalog with
  actual installed state/version, latest job snapshot, cached update results, and
  persisted update policy. No remote checks, app downloads, or mutations.
- `POST /__native/actions`: exactly `{ "action": "…", "appId": "…" }`.
  Actions `install`, `remove`, `launch`, and `update` require a catalog app ID.
  `check-updates` and `update-all` require the fixed `appId: "catalog"` target.
  Returns HTTP 202 + a job snapshot; HTTP 409 if another operation is active.
- `POST /__native/update-policy`: exactly `{ "mode": "off|check|update" }`.
  Saves the user-scoped automatic-update preference; no immediate app transaction.
  It uses the same Host/Origin/JSON/custom-header protections as `/actions`.
- Update support is advertised by `capabilities: ["flatpak-updates-v1"]` on status.
  Older bridges remain usable for their existing actions; the new UI hides
  unsupported update controls instead of sending unknown operations.
- Writes require `Origin: http://127.0.0.1:8080`, JSON content type, and the custom
  `X-Nova-Native: 1` header. Requests with unexpected Host are rejected. No CORS
  permissions are granted. nginx preserves the incoming Host rather than
  laundering arbitrary hostnames through a trusted loopback header.
- Jobs execute asynchronously and sequentially, with a timeout and a 16 KiB
  output tail. Flatpak is spawned with argv arrays, never `shell=True`.
- The panel polls sequentially and reconnects when reopened. Jobs survive closing
  a NOVA window, **not** a reboot or bridge restart; the job record is in memory.
  An interrupted request is uncertain: refresh status, do not blindly resubmit.
- Flatpak failures are failures, not fake installed/success states. The app list
  is reread from Flatpak; there is no percentage-based progress fabrication.

The server is loopback only and is intended for a single-user local kiosk.
Same-user native programs can access it; Origin checks protect against browser
cross-origin requests/DNS rebinding, not malicious local programs or a NOVA XSS.
The normal hosted/PWA deployment has no bridge and explains that native apps
require the updated bootable image. It does not download an executable or request
installation by opening this tab. There is no development mock backend bundled
into production.

## Storage / removal / updates

- All managed Flatpaks/runtimes live in `/home/nova/.local/share/flatpak`.
- Application data normally lives in `/home/nova/.var/app/<app-id>`.
- Installed systems and live `/home union` persistence retain these files;
  normal volatile live sessions lose them on reboot.
- Remove only uninstalls the selected user application: **no `--delete-data`**,
  no automatic runtime cleanup, no NOVA document deletion, and no system package
  removals. Apps installed from another remote are not opened/removed by this API.
- Catalog Flatpak apps support manual and explicitly opted-in scheduled updates
  (below). Ubuntu/Firefox/kernel updates remain outside this bridge. A new NOVA
  app bundle alone cannot add or upgrade the bridge/Flatpak/DBus session on an old
  ISO: the new client detects whether update support exists.
- No `.deb` uploads, app marketplace search, install-size estimates, permission
  editor, cancel/resume queue, system-wide installation, or native window/dock
  integration is implemented yet.

## Flatpak app updates

### Manual updates

App Center → Linux Apps has **Check for app updates**, individual **Update**
buttons, and **Update all catalog apps**. Installation requires a confirmation;
update checks do not authorize installation. Every manual update rechecks for
current updates, so newer updates since the displayed check may be included;
this is stated in the confirmation. This is not an immutable reviewed-commit
approval mechanism.

The service reads exact installed branch/architecture refs from the user's
installation. Only catalog IDs with origin `flathub` are eligible. It verifies
the existing remote and runs `remote-ls --user --app --updates --show-details
--arch=* --columns=application,branch,arch flathub`. Discovery never creates a
remote. No installed eligible apps means no remote request is needed. Remote
warnings go into the job log, separately from machine-readable stdout.

Updates are run **one exact `app/<id>/<arch>/<branch>` ref at a time**, with
`flatpak update --user --app --noninteractive --assumeyes <ref>`. There is never
an unscoped global `flatpak update`, automatic install of an uninstalled catalog
app, `--delete-data`, process termination, or system APT command. Flatpak may
install/update required runtimes and related components. Each target and the
signed Flathub remote are revalidated before updating. Running apps are not
restarted; they use the new deployment on a subsequent launch.

Checks and mutations share the existing single-job lock and bounded output.
A failed check retains old results as **stale**, with its error, rather than
claiming the system is up to date. After a mutation, the UI requires a new check
to refresh availability. A partially failed batch keeps successful changes;
there is no cross-app rollback. Its remaining refs/output and failure remain
visible in the current session.

### Automatic modes — off by default

The UI offers:

- **Off**: no automatic remote checks or installs. Manual operations still work.
- **Check daily**: refresh cached availability without installing anything.
- **Check and install daily**: user must explicitly confirm unattended updates.
  Downloads may be large/on metered networks and app permissions may change.
  This mode authorizes those future catalog updates without asking each time.

The session bridge owns the scheduler, not a React timer. It checks eligibility
every minute while the graphical session service is running, even with App
Center closed. It waits at least 60 seconds after service startup and at least
24 hours after the most recent manual or automatic update-check attempt. Failed
attempts are also throttled. Busy jobs are not interrupted, and no jobs run
while the device/session service is off. Enabling a mode does not itself queue
an immediate job; **Check now** remains available manually. Results are visible
when App Center is reopened; this does not add a tray notification service.

Mode and last-attempt time are atomically saved with owner-only file permissions
at `/home/nova/.config/nova/native-updates.json`, outside browser storage. Reboot
preserves the schedule on installed or `/home`-persistent systems, but not normal
volatile live sessions. These preferences are not part of NOVA's browser-data
backup. Corrupt preferences fail closed to Off; a persistence failure prevents
a new update-check worker from starting and pauses automatic checks until the
preference can be saved. A failed preference save also pauses subsequent automatic
transactions in the current service; retry saving before restarting because the
old on-disk preference may otherwise return. Successful result caches and job history remain
in memory, not a durable operation queue.

Turning a mode Off (or changing install mode to check-only) prevents subsequent
automatic transactions. It **does not cancel a transaction already started**;
the service checks the current mode atomically with each update process start,
and skips remaining refs if unattended installs were disabled. Checks and
updates never remove app data deliberately, but app updates themselves can
migrate data; keep backups. This is not permission-change review, bandwidth
budgeting, battery-aware scheduling, or release pinning.

## Offline tests

```bash
bash bootable/tests/test-image-config.sh
python3 -m unittest discover -s bootable/tests -p 'test_*.py' -v
npm test
npm run typecheck
npm run lint
npm run build
npm run test:pwa
```

Python tests fake Flatpak (plus harmless local Python subprocesses to exercise
bounded output/timeouts). HTTP tests bind an ephemeral loopback port. None
install software, contact Flathub, build an ISO, or boot a VM.

## Deferred graphical-session acceptance checks

When ISO/VM work resumes, verify:

1. The bridge runs as `nova`, has the actual DISPLAY/DBus/Xauthority environment,
   and listens only on 127.0.0.1:8082. The existing agent still has its restrictions.
2. Open Linux Apps with no network: status works, installs report a real failure.
3. Confirm one install; Flathub signatures are checked, runtimes download, and
   only after completion does the app become installed. Test disk-full failure.
4. Open each app, confirm its native window can appear above the fullscreen kiosk,
   Alt+Tab returns to NOVA, and file dialogs work through the GTK portal.
5. Close App Center during an install and reopen it: the same job is displayed;
   conflicting operations are rejected, including from another NOVA window.
6. Remove/reinstall preserves application data and does not delete shared runtimes.
7. Installed-system and persistent-live reboots preserve apps; normal live boot
   does not. App data and NOVA backup are different things—document both.
8. AppArmor/user namespace restrictions allow the Ubuntu-packaged Flatpak sandbox.
   Investigate denials instead of globally disabling security controls.

9. Check for updates, update one app, and confirm update-all affects only eligible
   catalog refs. Verify permission-expansion, runtime, network, disk-full, and
   partially failed batch behavior with real Flatpak.
10. Confirm automatic mode defaults Off. Test check-only and install opt-in with
    App Center closed; restart the bridge and confirm last-attempt throttling
    persists. Turning Off during a batch must skip the next app transaction.
