# Security Policy — NOVA OS

## Scope

NOVA OS is a kiosk-style Debian appliance: it serves the NOVA web app from
`127.0.0.1:8080`, executes as the locked, unprivileged `nova` user, and grants
a **minimal, explicitly documented** privilege surface (see below).

## Supported versions

Only the latest tagged release receives security fixes. Older tags are not
patched; reinstall from the newest ISO.

## Privilege surface (as shipped)

| Component | Privilege | Notes |
|---|---|---|
| `nova` user | none (locked password) | autologin on tty1 only |
| `nginx` | root (master) / `www-data` (workers) | loopback only |
| `nova-update` | root via NOPASSWD, args pinned (`--check`/`--apply`) | verifies openssl signature before extraction; sha256 secondary; rollback copy kept |
| `nova-power` | root via NOPASSWD, args pinned (`poweroff|reboot|suspend`) | action validated argv-wise |
| `nova-wifi` | root via NOPASSWD (`status|list`, `connect *`) | argv-only `nmcli` exec, no shell; SSIDs with leading `-` rejected |
| `nova-install` | root via NOPASSWD | live image only; **deleted on install** |
| `nova-agent.service` | unprivileged `nova` | loopback agent; systemd sandbox: `ProtectSystem=full`, `PrivateTmp`, cgroup limits |

## Update trust model

- Releases are signed with an RSA-3072 openssl detached signature (`.sig`).
- The verification key (`/etc/nova-update.pub`) is baked into the image at build
  time; trust is anchored there, not in release assets.
- Phase-1 and later images **refuse** unsigned/invalid releases (fail-closed).
- SHA-256 sidecar retained as an additional integrity control.
- Rollback: `/opt/nova.previous` holds the previous bundle; failed swaps roll
  back best-effort and never replace a working install.

## Known limitations (by design, documented)

- ISO is unsigned — no Secure Boot support; verify the ISO SHA-256.
- Persistence (`/home`) is unencrypted by default.
- Wi-Fi PSKs pass `nmcli` as a single argv element (transient same-user `argv`
  exposure; single-user kiosk; secret-agent redesign is future work).
- Kiosk CSP allows `frame-src http: https:` for the in-app Browser (embedded
  browsing); it is the broadest directive in the policy.
- The `boot-smoke` CI job does **not** execute GRUB/firmware boot.

## Reporting a vulnerability

Do not open public issues for exploitable findings. Contact the repository
owner privately via the GitHub profile on `sebro2011/Nova-Os` (or email listed
there). Include: affected component, reproduction steps, impact assessment.

You can expect: acknowledgement within 7 days, a fixed release as soon as
practical, and credit in the release notes if desired.
