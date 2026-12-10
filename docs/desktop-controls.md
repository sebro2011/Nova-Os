# Desktop-session power and Wi-Fi controls

## Implementation and deployment

Quick Settings now uses `/__desktop/` → `127.0.0.1:8085` →
`nova-desktop-controls.py`, started **as nova inside Openbox's login session**.
It is not a root/system service. The script refuses root and missing DISPLAY.
Python DBus bindings and polkit are explicitly included in the Ubuntu image.
The existing unprivileged Terminal agent retains NoNewPrivileges and is not
used for scanning, joining, reboot, shutdown, or suspend. CPU/RAM stats remain
on that agent's read-only stats endpoint, independently of desktop controls.

No custom polkit override or new sudo privilege is installed. The old
`nova-system` power/Wi-Fi passwordless sudo grants are removed on newly built
images. The legacy power CLI now propagates systemctl's exit status; the legacy
Wi-Fi connect CLI explicitly refuses password-in-argv operation. Its read-only
status/list functionality remains for diagnostics.

The bridge, autostart, Python dependencies, proxy, sudo policy and frontend must
be provisioned together. A web-bundle-only update does not install these files
or remove old grants from an existing image. Nothing in this editing session
changes a running user's NetworkManager configuration, accounts or power state.

## Power authorization

The bridge checks logind `GetSessionByPID` and Session properties: the session
must be active, local (not Remote), and belong to the process UID. These checks
run when granting a client session and again before each action.

Capabilities come from `CanPowerOff`, `CanReboot`, `CanSuspend`. Only literal
`yes` is enabled. `no`, `na`, `challenge`, missing services or lookup errors are
not permission to elevate. Execution calls the corresponding logind method
with `interactive=False`; it does not pass force flags, bypass inhibitors,
invoke sudo, or expose arbitrary systemctl units. Normal system policy remains
in charge (including multiple logged-in sessions and inhibitors).

The UI requires explicit power confirmation and reports denials. A disconnect
while shutdown/suspend starts is **uncertain**, not fabricated success. It never
automatically repeats an uncertain power request. A successful method reply
means the request was accepted, not proof that hardware shut down or resumed.
A secure lock screen is not yet implemented: **suspend must not be treated as
password-protected session locking**. That remains a daily-use release blocker.

## Wi-Fi behavior and limits

- Explicit Scan requests NetworkManager's asynchronous RequestScan and then
  shows currently available AP data. The UI explains that another scan/refresh
  after a few seconds may be needed. No fabricated scan-completion event.
- Each AP is represented by an opaque random ID; the browser never chooses a
  DBus object path, device, profile path or command. IDs expire after 2 minutes
  or a subsequent scan, and selected SSID/security/mode are revalidated.
- Supports infrastructure **open networks and WPA/WPA2 Personal PSK** only.
  Personal passphrases must be 8–63 printable ASCII characters or 64 hex digits.
  WPA3-only, WEP, enterprise/802.1X, ad-hoc, hidden, non-UTF-8 and control-character
  SSIDs are not configured by this iteration. Unsupported APs are disabled.
- `GetPermissions` must allow network-control and settings.modify.own, with no
  interactive authentication. Denials are errors, not a reason to add a broad
  policy override. Turning on disabled/rfkill-blocked radios is not implemented.
- `AddAndActivateConnection2` receives a profile restricted to the current user,
  `autoconnect=False`, and `persist=volatile`. The profile is not written to disk
  and is destroyed when disconnected. PSK secrets use NOT_SAVED flags.
- Credentials go directly in DBus messages, never a shell, subprocess argv,
  command history, query URL, localStorage/IDB, status JSON or application log.
  The input is cleared when submitting or canceling. This is not guaranteed
  zeroization of JavaScript/Python memory or protection from root/system daemons.
- Activation is polled for up to 45 seconds. Only active state is success;
  a failed/timed-out activation requests deactivation. Cleanup failure can leave
  an uncertain outcome: inspect current status before retrying.
- There is no persisted network editor, “remember password”, disconnect/forget,
  saved-profile activation or certificate UI yet. Use deliberate administrator/
  native-network tooling for unsupported setup; no native fallback editor is
  promised to ship in this image.
- The displayed Wi-Fi state is a timestamped snapshot, not a directory/event
  watcher. Refresh after external changes. It is separate from the browser's
  `navigator.onLine`; Wi-Fi association does not prove Internet reachability.

The [NetworkManager 1.46 introspection source](https://github.com/NetworkManager/NetworkManager/blob/1.46.0/introspection/org.freedesktop.NetworkManager.xml)
was consulted for AddAndActivateConnection2's settings/options, volatile
persistence, and activation lifetime semantics. Default activation is not bound
to the temporary DBus client's lifetime, so closing that bus does not itself
cancel a successfully activated connection. Runtime Ubuntu policy/driver
behavior still needs testing.

## HTTP and job lifecycle

Only `/status`, `/session` and `/actions` exist. Requests require exact local
Host plus `X-Nova-Desktop: 1`; mutations additionally require the exact local
Origin, same-origin Fetch-Site and bounded JSON bodies. No CORS is granted.
Actions need an opaque Authorization token; tokens stay in component memory,
expire after 30 minutes of inactivity, are capped at 16, and vanish on bridge
restart. Closing the panel drops its client token; server tokens expire or are
evicted (no claim of immediate revocation). GET status performs no scan/join or
power mutation. It hides the cached Wi-Fi list while the session is inactive.
The PWA bypasses this endpoint in caches and navigation fallbacks.

Exactly one action runs at a time. Status retains its job ID, action, completion
state and sanitized error, allowing a reopened panel to follow a running job.
No credentials/settings are copied into job records, and raw DBus exceptions
are never logged/returned because they may contain secrets. Cached AP data is
bounded and public snapshots strip internal device/AP paths and SSID bytes.

This is cross-origin defense, **not OS password authentication or XSS isolation**:
trusted same-origin scripts and other programs running as the local user can
imitate requests. Normal OS policy and the bridge's active-session checks remain
the authority for the actual action. Do not describe this as a multi-user kiosk
sandbox or a replacement for an authenticated lock screen.

## Validation

Offline tests mock every logind/NetworkManager operation, including the DBus
adapter. HTTP tests run an ephemeral loopback server with a fake backend. Tests
cover origin/Host/grants, active/remote/UID checks, capability/OS denials, opaque
AP IDs/expiry, PSK validation, action serialization, secret-safe errors, volatile
profile settings, failed activation cleanup, UI confirmation/denials, password
clearing and uncertain-request no-replay behavior. **They never connect a real
Wi-Fi adapter, reboot, suspend or power off the sandbox.**

Deferred image checklist (do not disable security to make a test pass):

1. Verify Openbox bridge PID maps to the local tty1 logind session via
   GetSessionByPID; active/remote/user properties and DBus policy are correct.
2. Switch to another VT/admin session and confirm inactive controls are refused.
3. Exercise allowed/denied/inhibited logind actions only in a disposable VM.
4. Test real adapters, rfkill/offline/no-device and scan throttling; wrong PSK,
   DHCP failure, successful association and native-tool changes.
5. Verify profile volatility, no password in process argv/logs/backups, reconnect
   behavior after panel close, bridge restart and reboot.
6. Verify old sudo grants are absent, no new polkit override exists and the
   Terminal agent still cannot elevate.

ISO build/VM/hardware validation remains deferred. This is implemented source
with offline evidence, not verified power/Wi-Fi behavior on a booted NOVA image.
