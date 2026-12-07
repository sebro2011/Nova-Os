# NOVA OS Live — bootable ISO / USB image

NOVA is a web app; it is not a standalone kernel. The closest honest thing — and what this
directory builds — is a **live Linux system whose only job is to run NOVA fullscreen**.
Boot it from a USB stick or CD/DVD, get the NOVA desktop with zero setup, and remove the
USB to return to your normal machine untouched. Your internal disk is never mounted,
partitioned, or modified.

> Status: the image build pipeline is complete in this repository, but building the ISO
> requires a machine with network access to the Debian archive and root privileges
> (this sandbox has neither, so the ISO is built by the GitHub Actions workflow or by
> running `build-iso.sh` yourself — see below).

## What the live image contains

| Layer | Component |
| --- | --- |
| Boot | GRUB (BIOS **and** UEFI via `grub-mkrescue`), `live-boot` + `live-config` |
| Base | Debian minimal (`debootstrap --variant=minbase`, `bookworm`) |
| Init | systemd, default target `multi-user.target` |
| Display | X.Org + Openbox; `getty@tty1` autologin of unprivileged user `nova` (no display manager, no password prompt) |
| Web engine | Chromium in `--kiosk` mode on `http://127.0.0.1:8080/?kiosk=1` |
| App assets | NOVA production build served by nginx on loopback (never exposed to the network) |

Boot flow: `GRUB → vmlinuz + initrd (live-boot) → filesystem.squashfs → systemd →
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
| Wi-Fi / internet needed | The live image targets offline kiosk use; attach Ethernet/Wi-Fi later via `nmtui` if you install NetworkManager. NOVA works fully offline regardless. |

## Honest limitations

- This is **not** a general-purpose operating system: no app installs, no package
  manager for the user, no update mechanism beyond rebuilding the ISO.
- x86_64 only. GPU acceleration depends on the live X.Org stack.
- External websites in NOVA Browser still require a reachable network; the live image
  does not bundle one.
- The squashfs is signed by nobody; always verify the SHA-256 you downloaded.
