# Daily-use readiness — engineering status, not a release certification

This branch is a work in progress. Do not replace a primary operating system
based only on automated source tests. An installer attempt was made against
throwaway virtual disks on a GitHub runner, but it stopped on image defects before
installation completed. Installed login, reboot, persistence, and real-hardware
validation are still unverified. No Windows/macOS feature-parity claim is made.

## Installer validation checkpoint — 2026-12-11

The first automation attempt missed the GRUB installer menu entry and only
reached the ordinary live desktop; that run is not installer evidence. A later
attempt reached installer mode and exposed two image-build defects: the copied
`/etc/sudoers.d` directory/rules were not guaranteed to be owned by root, so the
live `sudo` grant was rejected, and the image lacked `grub-install` despite
containing GRUB platform modules. The existing release image was not replaced.

The builder now prevents source-checkout ownership from leaking into the rootfs,
normalizes the sudoers directory/rules to root ownership and restrictive modes,
installs `grub2-common`, and fails the image build if `grub-install` is absent.
Offline image-config checks cover these safeguards. An opt-in workflow now
builds an unpublished image and runs separate BIOS/UEFI installations against
new temporary qcow2 disks, followed by daily-user login/desktop, file creation,
password-authenticated administrator reboot, and file-persistence checks. That
workflow still needs to run against the corrected image. No successful install,
account login, reboot, or file-persistence result is claimed yet.

## Implemented in this working tree

| Area | Implementation | Remaining validation / limitations |
| --- | --- | --- |
| Base | Ubuntu Noble, maintained generic kernel/firmware, native Firefox | Build + BIOS/UEFI boots + graphics/network/audio/suspend |
| Personal files | Six scoped roots, text save/conflicts, upload/download, Disk Trash/Restore | systemd namespace, native app interoperability, persistence; no arbitrary Home/USB |
| Linux apps | Curated Flatpak install/open/remove/update; optional update policy | Real desktop/portal/Flathub and persistent reboot tests |
| Interface updates | Protocol-v2 job bridge, pinned-key RSA signed manifests, size/digest checks, journalled recovery, numeric downgrade refusal | Production trust key/secret provisioning and rotation, actual power-loss/boot tests, real signed release; no browser health watchdog |
| Shell agent | Exact Host/Origin, custom header, expiring execution token; bounded process group | Not a PTY; no sudo elevation, persistent daemons or same-origin XSS protection |
| Installed accounts | Password daily nova + separate sudo admin; no installed tty1 autologin | Real PAM/getty/X startup and admin-console tests; no graphical account manager |
| Desktop controls | Unprivileged local-session logind/NetworkManager bridge; no power/Wi-Fi sudo | Real polkit/session tests, Wi-Fi hardware, secure suspend lock; volatile open/WPA Personal only |
| Browser framing | CSP frame-ancestors none + X-Frame-Options DENY on local shell / hosted config | Real-browser redirect/isolation tests, not just config assertions |

## Installed account setup

The disk installer now collects credentials **before its final ERASE confirmation**.
It requires a real interactive terminal and refuses password-echo fallback.
`nova-account-setup --collect` asks for an administrator username, daily `nova`
passphrase, and separate administrator passphrase. Each passphrase must contain
at least 12 characters, at most 256 UTF-8 bytes, and no control characters.
No default password is shipped. Passwords are not passed to subprocess argv,
logged, stored in the repository, or sent to a web/HTTP service.

OpenSSL generates a random-salted SHA-512-crypt hash via stdin. Only hashes enter
a mode-0600 temporary file under `/run`, outside the rsync copy; EXIT cleanup
removes it, including on normal cancellation. Root may inspect process memory or
this file: this is not protection from root. Hashes are sensitive and should
never be shared as logs. A sudden power loss may bypass cleanup, but `/run` is
volatile. Installer logs must still be reviewed on real hardware for accidental
terminal disclosure; mocked tests do not establish that guarantee.

After copying, the installer provisions only its mounted target through fixed
`chroot` argv. It refuses `/` and an existing admin username, sets password hashes
with `chpasswd -e` on stdin, adds only the new admin to `sudo`, locks root password
login, removes the live-installer sudo grant, and removes NOVA's autologin drop-in.
An account setup error aborts installation rather than announcing success. This
is not transactional: after disk erasure a failure can leave a partially
configured, **incomplete** target. Do not boot it as a successful installation;
review/fix using the live environment or reinstall after resolving the problem.

On installed boot:

1. tty1 presents a Linux login prompt. Sign in as `nova` with the daily passphrase.
2. `.profile` replaces that login shell with `xinit`, starting the NOVA desktop.
3. If the entire X session exits, the login ends rather than dropping to a
   password-free daily-user shell. Firefox itself still restarts inside Openbox.
4. For maintenance switch to another virtual console, sign in as the separate
   admin, and use ordinary password-authenticated `sudo`. The daily `nova` user
   remains non-admin; the web Terminal cannot elevate because of NoNewPrivileges.
5. Do not sign the admin into a web kiosk or share its password. No SSH server,
   remote login, password-reset API, or browser-based admin shell is added.

The live demo still autologins as a locked `nova` user. That is not an authenticated
personal session. The installed mode does **not** yet provide a trusted graphical
login/lock screen, screen-lock-on-suspend, full-disk encryption, or account recovery
wizard. The NOVA UI's cosmetic lock is not a replacement for those protections.

## Shell security contract

Protocol v2 is intentionally incompatible with an old bridge. Both the new
frontend and new service/proxy must be provisioned together; don't silently fall
back to unsecured exec on an old image.

All agent requests require `X-Nova-Agent: 1`, an exact local Host and same-origin
Fetch-Site/Origin rules. POST additionally requires an explicit Origin, JSON body
and bounded Content-Length. `/session` issues an in-memory opaque token, at most
16 sessions with 1-hour inactivity expiry; `/exec` requires it as Authorization.
No token is stored in IDB/localStorage, a cookie or URL. Restarting the service
revokes tokens. A denied/expired command is not automatically replayed; the next
explicit command acquires a new grant. Health/statistics require the header and
request-origin checks but not a grant; they do not execute shell commands.

A token is **not user authentication**. Trusted same-origin code can acquire it.
This blocks accidental/cross-origin calls and hostile Host/origin requests; it
does not isolate the user from a compromised NOVA script or another local program.
The agent is deliberately a real shell as `nova`, and can modify that user's
accessible Home files, browser profile, and data. It is not a safe place to run
untrusted pasted commands. NoNewPrivileges is retained, system paths are
read-only in its namespace, and only Home/private tmp are writable there.

One short command runs at a time (15 seconds). stdout/stderr are drained into
bounded buffers (512 KiB each). The process group is killed on timeout or exit,
including background children; tasks/memory also have systemd limits. This is
not a full interactive PTY, app daemon runner, or machine-wide defense against
all resource abuse. Non-PTY commands requiring passwords/stdin will not work.

## Priorities before a daily-use release

### P0 — safety/release blockers

- Signed-update verification, signing tooling and transaction recovery now have
  offline tests, but **production keys are not provisioned**. Owner-controlled
  trust/secret setup, rotation/revocation and a real signed release remain
  blockers. Never commit a private signing key; see [setup](signed-updates-recovery.md).
- Validate journalled directory/version recovery across real crashes and boot,
  filesystem/inode semantics and disk-full conditions. Current recovery is not
  a full A/B OS or an automatic browser-health rollback system.
- Rebuild the corrected image and complete a disposable-disk installer run;
  verify installed login/PAM/admin sudo, fixed privilege boundaries, reboot,
  persistent files, and recovery. The earlier installer attempt stopped before
  installation completed; see the validation checkpoint above.
- Real filesystem/native-app data backup and restore (not only browser JSON),
  with disk-full/interruption handling and a verified recovery copy.

### P1 — essential daily-machine support

- Ubuntu security-update integration with explicit policy, package-manager locks,
  administrator authentication, progress, reboot-required state and failure recovery.
- Power/Wi-Fi: new session integration needs real logind/NetworkManager policy
  and hardware verification. Add deliberate persistent-profile/secret-agent UX,
  enterprise/WPA3/hidden-network support, and a safe native fallback without
  weakening the shell sandbox. See [desktop controls](desktop-controls.md).
- Real session lock/suspend/resume; password change/recovery UX and device encryption.
- User-facing USB/mount management and native file associations; printing,
  Bluetooth, mic/camera/screen sharing and accessibility evaluation.
- BIOS/UEFI + Intel/AMD/NVIDIA + Wi-Fi/audio hardware matrix and persistence tests.

### P2 — polish / productivity

- Consistent error/retry/offline states, app crash recovery, notifications,
  multi-monitor scaling, keyboard navigation and localization review.
- Browser compatibility (many sites intentionally block iframe embedding),
  Office fidelity, native application catalog expansion.
- Performance/memory budgets and documented support/release policy; select a
  project license explicitly rather than inventing one on the owner's behalf.

## Verification without touching a real installation

```sh
bash bootable/tests/test-image-config.sh
python3 -m unittest discover -s bootable/tests -p 'test_*.py' -v
npm test
npm run typecheck
npm run lint
npm run build
npm run test:pwa
```

Account tests mock all chroot/useradd/chpasswd calls and use disposable target
folders. Agent tests use loopback ephemeral ports and temporary directories for
short shell commands, including output/timeout tests. None of these tools run
the disk installer, partition disks, build an ISO, boot a VM or change host users.
