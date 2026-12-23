# NOVA OS

NOVA OS is an experimental Ubuntu 24.04 LTS system for x86-64 PCs. It boots into KDE Plasma. Try the desktop from a live ISO before you decide whether to install it.

[සිංහලෙන් ආරම්භ කරන්න](docs/quick-start-si.md) · [Build instructions](bootable/README.md) · [VM checks](docs/iso-boot-testing.md)

## Desktop and included software

- Ubuntu-maintained `linux-generic` kernel and standard Ubuntu package tools (`apt`/`dpkg`)
- KDE Plasma with a floating NOVA Glass panel, Breeze Dark applications and the NOVA Horizon wallpaper
- NOVA Welcome with an English / සිංහල switch, a live installer shortcut and installed system updates
- Dolphin file manager, Konsole terminal, Kate editor, System Settings, and Discover software/update center
- Firefox, LibreOffice Writer/Calc/Impress, Okular PDF viewer, Ark archive manager, Spectacle screenshots, and KCalc
- NetworkManager, PipeWire, Bluetooth controls, printing, scanning and removable drive support
- Gwenview for photos, VLC for media playback and Discover for software updates
- A live USB environment and a guided disk installer with BIOS and UEFI bootloader support

The live session signs in automatically. On an installed system, sign in to KDE as `nova` with the passphrase you created. Use your separate administrator account for maintenance. **Installation erases the entire selected disk.** Back up important files, disconnect other drives and confirm the displayed disk model and size.

## NOVA Glass

Drag the background of **NOVA Welcome** or **NOVA Updates** to move it. Use Tab to move between controls and Space to activate a focused button. In the live session, select **Close** to try the desktop without starting the installer. Select **සිංහල** to switch languages.

NOVA Glass uses Qt and KDE’s KWin compositor on Linux. The launcher buttons refract the window’s artwork and reflect the pointer. KWin supplies backdrop blur where supported. The windows keep a solid background layer if compositing is unavailable. You can change the panel style in **System Settings → Appearance → Plasma Style**.

## Updating an installed PC

Open **NOVA Updates** from the application menu or select **Check for updates** in NOVA Welcome. The window shares the Welcome language setting. It refreshes the package lists and shows newer APT packages, with Ubuntu security updates first. If a previous update requires a restart, save your work and restart from KDE.

Choose **Review in Discover** to see the proposed changes and approve installation. Discover also handles Flatpak and supported firmware updates. Its totals can differ from the package list because it groups related packages and resolves dependencies. After installing, select **Check again** for a fresh list.

If a check fails, reconnect to the network, wait for any other package operation to finish and select **Try again**. The existing periodic Ubuntu security updates stay enabled. NOVA Updates never asks for a password or restarts the PC.

## Readiness

Daily-use and hardware certification are pending. A fresh KDE Plasma image must pass the automated build, BIOS/UEFI boot, and disposable-disk installation checks before a release. Those VM tests do not replace physical-hardware, graphics, Wi-Fi, suspend/resume, Secure Boot, or recovery testing.

See [the readiness checklist](docs/daily-use-readiness.md) and [ISO test scope](docs/iso-boot-testing.md).

## Get a test image

Open [NOVA PC candidate runs](https://github.com/sebro2011/Nova-Os/actions/workflows/pc-candidate.yml). Check the commit and the result of **each** VM job. The image job uploads `nova-pc-candidate` for testing before those jobs finish. Its presence alone does not indicate a passing build.

Sign in to GitHub to download the artifact. Extract it and run the following command in the extracted directory on Linux.

```bash
sha256sum -c nova-os-live.iso.sha256
```

A matching checksum checks for accidental corruption. Verify the source repository and commit separately. Artifacts expire after seven days. You can also build from the source code below.

## Build an ISO

The image builder requires an x86-64 Ubuntu 24.04 build host, root privileges, internet access to Ubuntu and Mozilla package repositories, and the image tools below:

```bash
sudo apt-get update
sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
  grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates
sudo bootable/build-iso.sh
```

The output is `out/nova-os-live.iso` with checksum and installed-package manifest. You can override `OUTPUT`, `WORK_DIR`, `UBUNTU_MIRROR`, or the supported Ubuntu suite/mirrors as documented in [bootable/README.md](bootable/README.md). The build script refuses a non-empty caller-supplied work directory and never touches host block devices.

## Try the live image

Boot the ISO in a disposable VM first. The regular GRUB menu offers **NOVA OS Live** and **NOVA OS — Install to disk**. You can also open **Install NOVA OS** from NOVA Welcome or the application launcher. The installer requires two disk-erasure confirmations and collects two passphrases before modifying the disk.

The installation copies the original system from the live medium. Save any documents created in the live session elsewhere. The installer does not migrate your files, passwords or network settings. Reconnect to your network after sign-in, then open **Check for updates**. To reopen the welcome window, search for **NOVA Welcome** in the application menu.

**Never select a disk containing data you need.** VM acceptance is not a guarantee that every real PC's graphics, Wi-Fi, audio, or firmware will work.

## Project layout

```text
bootable/                 Ubuntu rootfs and hybrid BIOS/UEFI ISO builder
  rootfs/                 KDE live-session setup and disk installer
  tests/                  Image configuration, account, boot, and install checks
docs/                     Readiness and ISO-validation notes
tools/                    Disposable-VM boot/install test harnesses
```
