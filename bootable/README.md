# NOVA OS — Ubuntu-based custom live system

This directory builds an **Ubuntu 24.04 LTS (Noble Numbat), amd64** derivative
with NOVA as its desktop shell. It is a real Linux userspace/kernel underneath a
web-based desktop, not a new kernel or a reskinned Ubuntu GNOME session. The
browser-only NOVA deployment continues to work independently.

**Validation status:** offline configuration/syntax checks are available. An
installer attempt on disposable GitHub-runner virtual disks stopped before a
successful installation: the test image exposed incorrect sudoers ownership and
was missing `grub-install`. The builder now normalizes sudoers ownership/modes,
installs `grub2-common`, and checks that `grub-install` exists. A fresh build and
repeat install/login/reboot/persistence test are still required before making any
success claim. The build workflow now offers an opt-in `test_install_after_build`
mode: it builds an unpublished image and runs separate BIOS/UEFI QEMU installs,
each against a newly created temporary qcow2 disk. Existing GitHub releases may
contain older images; do not assume they include these fixes.

## Architecture

| Layer | Component |
| --- | --- |
| Base | Ubuntu 24.04 LTS, `debootstrap --variant=minbase`, signed Ubuntu archive |
| APT | `noble`, `noble-updates`, `noble-security`; main/restricted/universe/multiverse |
| Kernel/drivers | Ubuntu `linux-generic` + `linux-firmware`; no custom kernel rebuild |
| Live boot | GRUB BIOS + UEFI, `live-boot`, `live-config`, squashfs + volatile overlay |
| Init | systemd; tty1 autologin for locked, unprivileged user `nova` |
| Display | X.Org + Openbox; Firefox kiosk restarts after exit |
| Browser | Mozilla's signed native Firefox `.deb`; no Snap bootstrap required |
| Desktop | NOVA production assets at `/opt/nova`, nginx on `127.0.0.1:8080` |
| Networking | NetworkManager + systemd-resolved |
| Audio | PipeWire + WirePlumber |
| Integration | Local Python system agent (`/__agent/`) + unprivileged graphical-session Flatpak bridge (`/__native/`) |
| Personal files | `nova-files.service` on loopback (`/__files/`), six fixed personal folders; no sudo |
| Native apps | Curated user-level Flathub installs/launches/removals in App Center → Linux Apps |
| Installation | Existing `nova-install` destructive disk wizard (explicit opt-in) |
| Identity | `/etc/os-release`: `ID=nova`, `ID_LIKE="ubuntu debian"`, Ubuntu codename `noble` |

Boot flow: GRUB → Ubuntu kernel/initramfs → live squashfs → systemd → nginx →
tty1 autologin → X/Openbox → Firefox kiosk → NOVA desktop (`?kiosk=1`).
The upstream `/usr/lib/os-release` remains Ubuntu's. The app release version is
stored separately at `/etc/nova-os-version`.

### Why Firefox rather than Chromium?

Ubuntu's Chromium and Firefox archive packages are Snap transitions. Installing
them into a debootstrap chroot does not produce a ready-to-run kiosk browser.
This image instead configures `https://packages.mozilla.org/apt`, verifies the
signing key against fingerprint
`35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3`, scopes trust with `signed-by`, and pins
`firefox*` to that origin. Browser updates use APT, not Firefox self-update.
No Debian repository, unsigned browser download, or `--no-sandbox` is used.
A scoped AppArmor profile allows Firefox's sandbox user namespaces on Noble
without disabling Ubuntu's system-wide restriction. That profile needs VM testing.
Browser-specific features (for example, native directory picker APIs) may differ
from Chromium; NOVA's virtual files and supported browser fallbacks still apply.

## Build

### GitHub Actions

Run **Actions → Build NOVA OS Live ISO → Run workflow** on the branch containing
this migration. Tags matching `nova-os-v*` also build and publish release assets.
The workflow uses an Ubuntu 24.04 runner and runs web tests and offline image
configuration checks before building. ISO failures and full build logs are saved.
Changes must be pushed before a remote runner can see them.

Artifacts:

- `nova-os-live.iso`: BIOS/UEFI live image
- `nova-os-live.iso.sha256`: checksum
- `nova-os-live.iso.manifest`: installed package versions
- Tagged releases also include `nova-app-<tag>.tar.gz` and its checksum for the
  existing interface updater. These bundles do **not** migrate the Linux base.

### Local Ubuntu 24.04 x86_64 host/VM

Use a real Ubuntu VM/host with root, mount/chroot permissions, Node.js 22.12+,
several GB of RAM, and at least **20 GB free build space**. Normal unprivileged
containers are not supported. Internet access to Ubuntu archives and Mozilla's
APT repository is necessary (this project's restricted coding sandbox cannot
perform that full build).

```bash
sudo apt-get update
sudo apt-get install -y debootstrap ubuntu-keyring ca-certificates \
  squashfs-tools xorriso mtools grub-pc-bin grub-efi-amd64-bin
npm ci
npm run build
bash bootable/tests/test-image-config.sh
sudo SKIP_NOVA_BUILD=1 bash bootable/build-iso.sh
```

Output defaults to `out/nova-os-live.iso`. `dist/` is built automatically only
when missing; explicitly run `npm run build` when you need fresh interface code.
Scratch files are retained for diagnostics in a fresh `/tmp/nova-iso-build.*`
directory. A supplied `WORK_DIR` must be empty; it is never recursively deleted
by the builder. After a failure, ensure no mounts remain before removing scratch
files yourself.

| Override | Default |
| --- | --- |
| `UBUNTU_SUITE` | `noble` (the only supported suite) |
| `UBUNTU_MIRROR` | `https://archive.ubuntu.com/ubuntu` |
| `UBUNTU_SECURITY_MIRROR` | `https://security.ubuntu.com/ubuntu` |
| `UBUNTU_KEYRING` | `/usr/share/keyrings/ubuntu-archive-keyring.gpg` on host |
| `WORK_DIR` | Newly created empty temporary directory |
| `OUTPUT` | `<repo>/out/nova-os-live.iso` |
| `REPO_ROOT` | Parent of `bootable/` (works from other working directories) |
| `SKIP_NOVA_BUILD=1` | Reuse existing `dist/` |

Old `DEBIAN_SUITE`/`DEBIAN_MIRROR` settings are rejected. The old Debian custom
kernel builder was removed; `NOVA_CUSTOM_KERNEL=1` is also rejected. The Ubuntu
kernel keeps its upstream version and receives normal Ubuntu package updates.
A custom OS does not require a forked kernel.

## Flash and boot

Verify before flashing:

```bash
sha256sum -c nova-os-live.iso.sha256
```

Use Rufus **DD image** mode or balenaEtcher, or on Linux:

```bash
# DANGER: replace /dev/sdX with the verified USB device, not an internal disk.
sudo dd if=nova-os-live.iso of=/dev/sdX bs=4M status=progress oflag=sync
sync
```

Boot the USB from the firmware menu. **Disable Secure Boot**: the complete boot
chain is not signed, even though the stock Ubuntu kernel package is signed.
GRUB offers normal live boot, safe graphics (`nomodeset`), persistent session,
and explicit install-to-disk mode. Normal live use does not run the installer or
intentionally mount internal data volumes. It is not a forensic write blocker.

## Install to disk — destructive

Back up first. Prefer a disposable VM with a blank **16 GB or larger** disk.
Select **NOVA OS — Install to disk (ERASES THE TARGET DISK)**. The wizard selects
a disk, asks for confirmation, and requires typing `ERASE`. It partitions for
UEFI (ESP + ext4) or legacy BIOS, copies the live rootfs (including `/boot`), and
installs GRUB. **All data on the selected disk is lost.** Remove the ISO/USB after
installation. The installed system removes the installer's sudo rule.

The installed system now provisions a separate password-protected sudo
administrator; the daily `nova` user stays non-admin. There is no general-purpose
package-management UI. App Center offers selected **user-level Flatpak** apps,
not arbitrary system packages. The interface updater uses its dedicated
fixed-action service; power/Wi-Fi use normal logind/NetworkManager authorization
from an unprivileged local-session bridge. No passwordless sudo rules are kept
for those helpers. The installer's sole live-mode rule is removed on install.
Validate login, policy and service paths in a VM rather than assuming success.

## Persistence and migration

Default live sessions are volatile. To persist NOVA data, create an ext4
partition labeled `persistence` in unused USB space, place `persistence.conf`
from `bootable/persistence/` at its root (`/home union`), and select the
**persistent session** GRUB entry. Partitioning/formatting destroys data: use a
disk utility and double-check the device. Persistence is not encrypted.
Firefox's persistent kiosk profile is `/home/nova/.mozilla/nova`.

**From an older Debian/Chromium NOVA image:** export a NOVA backup from
**Settings → Data**, build/download the Ubuntu image, test it, reinstall, and
import that backup. Chromium IndexedDB/localStorage does not automatically
transfer to Firefox. Do not reuse the old browser profile expecting that data
to appear. A `nova-app-*.tar.gz` update only replaces `/opt/nova`: it cannot
convert Debian into Ubuntu or switch the system browser/kernel.

Settings → Updates retains the existing GitHub release interface updater.
Its release checksum detects corrupted downloads, but is not an independent
release signature. Kernel, Firefox, firmware, and Ubuntu package updates are
**not automatic**: they require root maintenance outside this kiosk workflow or
a rebuilt/retested ISO and reinstall. Catalog Flatpak apps now support manual and opt-in daily updates; the default is Off. Export data before maintenance. Ubuntu
repositories being configured does not itself mean all packages auto-update.

## Desktop power and Wi-Fi controls

Quick Settings uses the unprivileged session-owned `nova-desktop-controls.py`
bridge on loopback 8085, proxied at `/__desktop/`. It asks logind/NetworkManager
for normal active-local-session permissions; it does not use root, Terminal
sudo, forced power options, or custom polkit grants. Wi-Fi joins currently
support open / WPA/WPA2 Personal networks, with volatile, non-autoconnecting
profiles. Passwords are not saved for reboot. See [desktop-controls scope,
security and runtime checklist](../docs/desktop-controls.md). Session policy,
real Wi-Fi hardware and suspend/power transitions still need image validation.

## Installed login and administrator setup

The live demo still autologins. The installer now collects a daily `nova`
passphrase and separate sudo-admin credentials before the final erase
confirmation. Installed tty1 autologin is disabled; sign in as `nova` to start
X/Firefox. Administration uses a separate console and password-authenticated
sudo, never the restricted web Terminal. No default passwords or graphical
password-reset API are added. See [account/security details and unresolved
daily-use blockers](../docs/daily-use-readiness.md). Actual PAM/getty/X boot
validation is still pending; do not install over a primary OS yet.

## Interface Update Manager

Settings → Updates uses `nova-update.service` on loopback 8084 through
`/__update/`. It no longer attempts sudo from the NoNewPrivileges Terminal
agent or runs downloads inside a 15-second shell request. Only the interface
bundle is updated; Ubuntu packages/system services are separate. Protocol v2
requires pinned-key RSA signed manifests. Journalled recovery runs before nginx;
unknown state prevents serving a potentially inconsistent desktop. **No production
trust key has been provisioned yet**; see [key setup and recovery](../docs/signed-updates-recovery.md). See
[architecture, deployment requirements, and diagnostics](../docs/interface-updates.md).
Existing images need the new service/proxy/CLI provisioned before this UI works;
a frontend-only update cannot install them. ISO/VM runtime validation is pending.

## Real personal files

Files → **On this device** uses the new `nova-files.service`, available in Firefox
without Chromium directory APIs. Six personal folders are created at build time
and bound into the service's private Home namespace. The UI requires explicit
access and supports real file/folder creation, rename, uploads/downloads,
version-checked text saves, and separate per-root NOVA Disk Trash/Restore.
No root/sudo rule, browser profile access, USB mounting, or arbitrary filesystem
path is added. See [real Files architecture and limitations](../docs/real-files.md).
These files and Trash are **not** included in NOVA's browser-data JSON backup.

Image build/boot validation remains deferred, including systemd namespace,
Firefox downloads, permissions, and persistence. The new service is not installed
by a NOVA interface-only app-bundle update on an older image.

## Native Linux apps — first iteration

See [native Linux app architecture](../docs/native-linux-apps.md) for the curated
Flatpak catalog, confirmations, async jobs, opt-in daily app updates, session/portal setup, origin checks,
data retention, and test plan. The new path avoids the system agent's sudo and
`NoNewPrivileges` limitations by using a separate **unprivileged graphical-session
bridge**, not by weakening the existing system service. Native apps are independent
Openbox windows (Alt+Tab); NOVA's dock/Task Manager do not manage them yet.

Offline backend tests: `python3 -m unittest discover -s bootable/tests -p 'test_*.py' -v`.
ISO building/VM boots are deferred at the user's request; actual Flatpak downloads,
app updates/scheduling, portal dialogs, native window stacking, and persistence still need session tests.

## Acceptance checks before release

Offline: `bash bootable/tests/test-image-config.sh` validates config rendering,
unsupported inputs, shell/Python syntax, browser policies, and key boot/install
invariants. It does not execute APT, build a kernel, or emulate firmware.

For a fresh GitHub-runner install test, run **Actions → Build NOVA OS Live ISO**
on the branch containing the fixes and set `test_install_after_build=true`.
Leave `upload_release` empty: test mode refuses a release upload. BIOS and UEFI
run independently, each with a new temporary 24 GiB qcow2 guest disk and no
network adapter or host block-device passthrough. Each pass requires installer
completion, daily `nova` login and desktop, creating a file as `nova`, rebooting
with the separate admin's password-authenticated `sudo`, logging in again, and
finding the file after reboot. Evidence artifacts are named
`nova-install-bios-<run-id>` and `nova-install-uefi-<run-id>` and are retained
for 14 days. A failed/green VM run does not establish real-hardware or Secure
Boot compatibility.

After a successful full build, test both legacy BIOS and UEFI (Secure Boot off)
in VirtualBox/QEMU using a disposable disk. For VirtualBox choose **Ubuntu
(64-bit)**, VMSVGA, 128 MB video, 4 GB RAM, and a 1280×720+ display.

- Live and safe-graphics entries reach the desktop with no login/first-run prompt.
- `cat /etc/os-release` shows NOVA + Ubuntu Noble; `uname -r` ends in `-generic`.
- `apt-cache policy linux-generic firefox` shows Ubuntu/Mozilla origins, not Debian
  and not a Snap transition package.
- Firefox sandbox/AppArmor loads; `journalctl -b` has no blocking browser denials.
- Wired networking, DNS, Wi-Fi join, audio, local Terminal, and power controls work.
- Files/notes persist after persistent-session reboot, but not normal live reboot.
- Explicit disk installation boots without the ISO in both BIOS and UEFI modes.
- Notes/settings survive reboot on the installed disk; import/export works.
- Interface update/check and rollback work without replacing the OS base.
- nginx/agent listen on loopback only; no host build DNS, machine ID, or random
  seed was baked in. Release only after these checks pass.

Troubleshooting: X logs are in `/home/nova/xinit.log`, browser logs in
`/home/nova/firefox.log`, and service logs via `journalctl -u nginx` /
`journalctl -u nova-agent`. A signing-key mismatch must stop the build; verify a
legitimate Mozilla key rotation before updating the pinned fingerprint. Do not
work around it by disabling signature checks or the browser sandbox.
