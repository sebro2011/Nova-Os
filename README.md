# NOVA OS

NOVA OS is an experimental, Ubuntu 24.04 LTS-based PC operating system for x86-64 computers. It boots into a conventional **KDE Plasma desktop**, not a browser-based desktop or kiosk.

## Desktop and included software

- Ubuntu-maintained `linux-generic` kernel and standard Ubuntu package tools (`apt`/`dpkg`)
- KDE Plasma desktop with SDDM graphical sign-in
- Dolphin file manager, Konsole terminal, Kate editor, System Settings, and Discover software/update center
- Firefox, LibreOffice Writer/Calc/Impress, Okular PDF viewer, Ark archive manager, Spectacle screenshots, and KCalc
- NetworkManager for wired and wireless networking; PipeWire audio
- A live USB environment and a guided disk installer with BIOS and UEFI bootloader support

The live session signs in automatically as a temporary user. The installed system requires a password at the KDE login screen. Installation **erases the selected disk** after explicit confirmations; back up important files first.

## Readiness

This is an experimental PC OS, not yet certified for daily use or for every hardware model. A fresh KDE Plasma image must pass the automated build, BIOS/UEFI boot, and disposable-disk installation checks before a release. Those VM tests do not replace physical-hardware, graphics, Wi-Fi, suspend/resume, Secure Boot, or recovery testing.

See [the readiness checklist](docs/daily-use-readiness.md) and [ISO test scope](docs/iso-boot-testing.md).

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

Boot the ISO in a disposable VM first. The regular GRUB menu offers **NOVA OS Live** and **NOVA OS — Install to disk**. The installer requires two disk-erasure confirmations and collects a daily login passphrase plus a separate administrator account before modifying the disk.

**Never select a disk containing data you need.** VM acceptance is not a guarantee that every real PC's graphics, Wi-Fi, audio, or firmware will work.

## Project layout

```text
bootable/                 Ubuntu rootfs and hybrid BIOS/UEFI ISO builder
  rootfs/                 KDE live-session setup and disk installer
  tests/                  Image configuration, account, boot, and install checks
docs/                     Readiness and ISO-validation notes
tools/                    Disposable-VM boot/install test harnesses
```
