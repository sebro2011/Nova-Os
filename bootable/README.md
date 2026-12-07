# NOVA OS Live — bootable ISO / USB image

NOVA is a web app; it is not a standalone kernel. The closest honest thing — and what this
directory builds — is a **live Linux system whose only job is to run NOVA fullscreen**.
Boot it from a USB stick or CD/DVD, get the NOVA desktop with zero setup, and remove the
USB to return to your normal machine untouched. Your internal disk is never mounted,
partitioned, or modified.

> Status: the ISO builds reproducibly in the GitHub Actions workflow — see
> [releases](https://github.com/sebro2011/Nova-Os/releases) for `nova-os-live.iso`.
> v2.0 adds an installer (install to an internal disk), a real local bash behind the NOVA
> Terminal, and a Windows-Update-style updater: **Settings → Updates** on the image checks
> GitHub Releases, verifies (SHA-256) and applies the new interface in place. The kiosk
> remains read-only and volatile by default.

## What the live image contains

| Layer | Component |
| --- | --- |
| Boot | GRUB (BIOS **and** UEFI via `grub-mkrescue`), `live-boot` + `live-config` |
| Base | Debian minimal (`debootstrap --variant=minbase`, `bookworm`) |
| Kernel | NOVA-branded build of the Debian `linux-source-6.1` tree (`uname -r` ends in `-nova-os`); `NOVA_CUSTOM_KERNEL=0` keeps the stock `linux-image-amd64` |
| Init | systemd, default target `multi-user.target` |
| Display | X.Org + Openbox; `getty@tty1` autologin of unprivileged user `nova` (no display manager, no password prompt) |
| Web engine | Chromium in `--kiosk` mode on `http://127.0.0.1:8080/?kiosk=1` |
| App assets | NOVA production build served by nginx on loopback (never exposed to the network) |
| Local shell | `nova-agent` (python3, loopback-only) + nginx `/__agent/` proxy — powers the NOVA Terminal's **local bash** mode |
| Hardware | NetworkManager (wired/Wi-Fi), PipeWire + WirePlumber audio |
| Installer | `nova-install` (whiptail TUI), GRUB entry "NOVA OS — Install to disk" |

Boot flow: `GRUB → vmlinuz + initrd (live-boot, NOVA-branded kernel) → filesystem.squashfs → systemd →
nginx → getty@tty1 autologin (nova) → .profile → xinit → Openbox → Chromium kiosk → NOVA desktop`.

If Chromium ever exits, the Openbox autostart relaunches it after two seconds; if X itself exits, `getty@tty1` logs in again and `.profile` restarts it. The image contains no password prompt anywhere.

`?kiosk=1` tells NOVA to skip the first-run welcome and go straight to the desktop.
The `nova` account has no password and no sudo rights.

## Build the ISO

### Option A — GitHub Actions (recommended)

The workflow `.github/workflows/build-live-iso.yml` builds and publishes the ISO on
GitHub's runners, which have full network access:

1. Push a tag such as `nova-os-v1.0.0`, **or** run the workflow manually
   (**Actions → Build NOVA OS Live ISO → Run workflow**).
2. The ISO and its SHA-256 checksum are uploaded as a workflow artifact and, for
   tags, attached to a GitHub Release named `NOVA OS Live <tag>`.

### Option B — Debian/Ubuntu host

```bash
sudo apt-get update
sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
    grub-pc-bin grub-efi-amd64-bin

# NOVA's dist/ is built automatically if missing (needs Node.js >= 22).
sudo bootable/build-iso.sh
```

Output: `out/nova-os-live.iso` and `out/nova-os-live.iso.sha256`.

Environment overrides: `WORK_DIR` (scratch dir, default `/tmp/nova-iso-build`),
`OUTPUT`, `DEBIAN_SUITE`, `DEBIAN_MIRROR`, `SKIP_NOVA_BUILD=1` (reuse an existing
`dist/`).

> A 32-bit or ARM image is not supported; x86_64 only for now.
> Building inside Docker requires `--privileged` for debootstrap's mounts — a normal
> Debian/Ubuntu VM is the well-trodden path.

## Flash it to a USB stick

**Verify the checksum first.**

```bash
sha256sum -c nova-os-live.iso.sha256
```

**Linux / macOS (`dd`)** — replace `/dev/sdX` with your stick (check `lsblk`):

```bash
sudo dd if=nova-os-live.iso of=/dev/sdX bs=4M status=progress oflag=sync
sync
```

**Windows** — use [Rufus](https://rufus.ie/) or [balenaEtcher](https://etcher.balena.io/).
In Rufus choose **DD image** mode when asked.

**Any OS** — balenaEtcher: select the ISO → select the USB → Flash.

## Boot it

1. Plug the USB stick into the target machine.
2. Enter the firmware boot menu (usually `F12`, `F11`, `F8`, `Esc`, or `F2` at power-on)
   and pick the USB device. UEFI and legacy BIOS both work.
3. **Secure Boot:** the image is not signed, so Secure Boot must be disabled in the
   firmware (or the machine must in "Setup Mode") to boot it.
4. Select **NOVA OS Live** in the GRUB menu. NOVA appears fullscreen in a few seconds.

Menu entries: default boot, *persistent session* (see below), and *safe graphics*
(`nomodeset`, for GPUs that struggle with kernel modesetting).

### VirtualBox

Create a VM (type Linux, version Debian 12 64-bit), attach the ISO as the optical
drive, and boot. Set **Graphics Controller = VMSVGA** with 128 MB of video memory, or
switch to **safe graphics** if the screen stays black. 1024×768 or larger is fine; a
1280×720+ virtual screen shows the full desktop.



## Custom NOVA kernel (since v1.0.10)

The image boots a **NOVA-branded kernel** built in CI from Debian's
`linux-source-6.1` — the exact same source and the exact same driver config the
stock `linux-image-6.1.0-*-amd64` package is built from, with one deliberate
change: `CONFIG_LOCALVERSION="-nova-os"` (and `LOCALVERSION_AUTO` off). Only
the version string changes, so hardware compatibility is identical to the
stock Debian kernel. `uname -r` reports `6.1.0-x-nova-os`.

- Build happens inside the image chroot (`bootable/kernel/build-nova-kernel.sh`):
  extract source → copy the stock `/boot/config-*-amd64` → `scripts/config` →
  `make bindeb-pkg` → install the NOVA `.deb` → purge the stock kernel and all
  build-only packages (initramfs-tools, kmod, rsync are explicitly kept).
- **Secure Boot must stay disabled** — the NOVA kernel is not signed (same as
  the rest of the appliance's unsigned boot chain).
- The build roughly doubles ISO build time (~30–60 min on GitHub-hosted runners).
- Fallback: build with `NOVA_CUSTOM_KERNEL=0 bootable/build-iso.sh` to get the
  stock Debian kernel instead (useful if the custom build breaks).
- Rolling back: the NOVA kernel replaces `/boot/vmlinuz-*-amd64`; if you need
  the stock image, rebuild from the previous tag or set the env var above.

## Install NOVA OS to a disk

The live ISO is an appliance, but it can also be **installed like a normal OS**:

1. Boot the ISO (USB or VM) and pick **NOVA OS — Install to disk (ERASES THE TARGET DISK)** in the GRUB menu.
2. A fullscreen terminal wizard (`whiptail`) opens: choose the target disk, confirm **twice** (the second check requires typing `ERASE`).
3. The wizard partitions the disk (UEFI: 512 MB FAT32 ESP + ext4; BIOS: MS-DOS + ext4, or GPT + 1 MiB BIOS-boot partition on disks > 2 TB), copies the live system with `rsync`, writes `/etc/fstab` and a GRUB config, runs `grub-install`, and offers to reboot.
4. On the installed disk, the escape hatch is removed: `/etc/sudoers.d/nova-install` is deleted, so the installed system has **no sudo for anyone**. It boots straight into NOVA (tty1 autologin → X → Chromium kiosk).

> **This destroys everything on the target disk.** The wizard double-confirms and asks you to type `ERASE`. Double-check which disk you pick in step 2.
>
> Prefer VirtualBox for a dry run before real hardware. In VirtualBox: enable **EFI** in the VM settings to exercise the UEFI path, or leave it off for the BIOS path.

After installation, updates are **not** automatic. To update an installed NOVA OS, rebuild or download the latest `nova-os-live.iso` and reinstall (your in-browser NOVA data lives in the browser profile; export a backup from **Settings → Data** before reinstalling).


## Update an installed NOVA OS (Windows-Update style)

Since v2.0, the image ships a system updater. No reinstall is needed for NOVA web app changes:

1. Tag a release (`nova-os-v*`). The workflow builds the ISO **and** publishes
   `nova-app-<tag>.tar.gz` (the NOVA web bundle) plus its `.sha256` alongside the ISO.
2. On the installed system, open **Settings → Updates** (or run `sudo nova-update --check` / `sudo nova-update --apply` in the Terminal).
3. The updater compares your baked version marker (`/etc/nova-os-version`) to the latest GitHub release, downloads over HTTPS, verifies the SHA-256, atomically swaps `/opt/nova`, keeps one rollback copy at `/opt/nova.previous`, reloads nginx, and refreshes the version marker. Your files, notes, and settings live in the browser profile and are never touched.
4. A live USB without a persistence partition loses the update on reboot; systems installed to a disk keep it forever.

Every release ships **both** assets: `nova-os-live.iso` (fresh installs) and `nova-app-<tag>.tar.gz` (in-place updates). Updates are verified by the SHA-256 published next to the bundle in the same release; the update script runs as root via a single NOPASSWD sudoers exception (`/etc/sudoers.d/nova-update`) that persists on installed systems — unlike the installer escape, which is deleted.

What updates do **not** touch: kernel, bootloader, Debian packages. For those, use `apt-get update && apt-get -y upgrade` as a root user (this may change the image's kiosk configuration — snapshot first), or reinstall from the newest ISO.

If a release predates the bundle assets (≤ v1.0.8), in-place update is not possible and the panel will tell you to reinstall.

## Optional: persistent NOVA data

By default everything is volatile — a reboot wipes notes, virtual files, and settings.
To keep them, add a second partition on the USB stick labeled `persistence`:

```bash
# USB at /dev/sdX, first partition is the ISO (do not touch it):
sudo parted /dev/sdX -- mkpart primary ext4 -1 -1s 2>/dev/null || true   # if there is free space
# or repartition manually in gparted/fdisk: create a new ext4 partition after the ISO one
sudo mkfs.ext4 -L persistence /dev/sdX2
sudo mount /dev/sdX2 /mnt
sudo cp bootable/persistence/persistence.conf /mnt/persistence.conf   # contains: /home union
sudo umount /mnt
```

Then boot the **NOVA OS Live (persistent session)** GRUB entry. Your Chromium profile
and NOVA IndexedDB/localStorage live under `/home`, which is union-mounted on top of
the live filesystem. Everything else stays pristine and read-only.

Persistence is **not encrypted**. Use a LUKS-encrypted partition only if you know what
you are doing; treat the stick like any unencrypted personal drive — NOVA backups
(`Settings → Data → Export backup`) are still the recommended way to preserve data.

## Security notes

- The only user is the locked, sudo-less `nova`; tty1 autologin is the only login path and it goes straight into X.
- The NOVA Terminal offers a **local bash** mode on this image only, via `nova-agent` (python3, `127.0.0.1:8081`, proxied same-origin under `/__agent/`). It executes commands as the unprivileged `nova` user and is absent from public web deployments — there the Terminal stays a sandboxed interpreter.
- The installed system keeps exactly one NOPASSWD sudo path: `nova ALL=(root) NOPASSWD: /usr/local/sbin/nova-update` (Windows-Update-style root-owned updater, SHA-256 verified). The disk installer's escape (`/etc/sudoers.d/nova-install`) is deleted on install. Temporary passwordless sudo elsewhere does not exist.
- nginx listens on `127.0.0.1:8080` only; nothing is reachable from the network.
- Chromium runs with default sandboxing (`chromium-sandbox` is installed) as an
  unprivileged user.
- NOVA inside the image has the same security model as on the web: no `eval`,
  whitelisted Terminal commands, validated imports, no access to the host disk.
- The image does not write to the internal disk and contains no code that could.
- Live sessions are inherently unaudited runtime state; for sensitive work, export a
  NOVA backup and use the normal web build.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Black screen / garbled graphics | Boot the **safe graphics** GRUB entry (`nomodeset`). |
| "Secure Boot violation" | Disable Secure Boot in firmware; the ISO is unsigned. |
| Password prompt at boot | You are booting an old image (≤ v1.0.4 used LightDM). Download v1.0.5+ from the releases page. |
| Black screen / X fails | Boot the **safe graphics** GRUB entry (`nomodeset`); xinit output is in `/home/nova/xinit.log`. |
| NOVA page not loading | Wait 10–20 s — nginx may still be starting; Chromium reopens automatically. nginx error text, if any, is in the journal (`journalctl -u nginx`). |
| Changes lost after reboot | You used the default entry. Use the persistent entry and a `persistence` partition. |
| Wi-Fi does not connect | Wired Ethernet works out of the box via NetworkManager. Wi-Fi needs a connection profile; create one on an installed system with `nmtui` (was excluded from the kiosk UI by design). |
| Installer stopped mid-copy | The disk is left unbootable; rerun the installer and pick the disk again, or restore your previous OS from your backup. |
| Installed system asks for a disk/partition | Should never happen with default GRUB entries; pick "NOVA OS". "NOVA OS (safe graphics)" adds `nomodeset`. |
| Update fails with checksum mismatch | Nothing was changed. Check the network, then retry; if it persists, reinstall from the newest ISO. |
| I want to roll back an update | Boot is unaffected (kernel unchanged). As root: `mv /opt/nova /opt/nova.bad && mv /opt/nova.previous /opt/nova && systemctl restart nginx`. |

## Honest limitations

- This is a focused appliance: NOVA + NOVA Office only. There is no user-facing
  package manager on an installed system, and no automatic update mechanism.
- x86_64 only. GPU acceleration depends on the live X.Org stack.
- External websites in NOVA Browser still require a reachable network; the live image
  does not bundle one.
- The squashfs is signed by nobody; always verify the SHA-256 you downloaded.
