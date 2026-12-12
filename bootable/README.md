# NOVA OS PC image

The image is Ubuntu 24.04 LTS with Ubuntu's maintained `linux-generic` kernel and a conventional KDE Plasma desktop. Firefox is a normal user-launched application; the booted system does not start a NOVA browser shell, nginx kiosk, or web-app autostart.

## Build

Build on an x86-64 Ubuntu 24.04 host with root access and internet connectivity. Required host tools:

```bash
sudo apt-get update
sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
  grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates
sudo bootable/build-iso.sh
```

The script creates `out/nova-os-live.iso`, a checksum, and an installed-package manifest. It downloads Ubuntu packages and the signed native Firefox package from Mozilla. Do not run it inside a small container: the full KDE desktop needs substantial disk space, memory, and time.

Overrides: `OUTPUT`, `WORK_DIR`, `UBUNTU_SUITE` (only `noble`), `UBUNTU_MIRROR`, `UBUNTU_SECURITY_MIRROR`, and `UBUNTU_KEYRING`. The work directory must be empty; the script does not remove caller-provided build directories.

## Live PC session

The ISO boots to SDDM and KDE Plasma. The live-only SDDM configuration signs in the temporary `nova` user automatically. NetworkManager, Discover/PackageKit, Dolphin, Konsole, Kate, Firefox, LibreOffice, Okular, Ark, KCalc, and Spectacle are available as ordinary desktop applications.

The GRUB installer entry adds `nova.install=1`. KDE's live-session autostart then opens the disk installer in Konsole. Installer-only sudo permission and SDDM autologin are removed from the installed system; the installer collects the `nova` daily password and a separate administrator account before erasing the target. Installed systems use a regular password-protected SDDM login.

## Safety and validation

The installer supports BIOS and UEFI and always formats the selected target disk. It refuses disks smaller than 16 GiB and asks for explicit confirmation before erasure. VM tests use a fresh disposable qcow2 disk, no host block devices, and no network.

`bash bootable/tests/test-image-config.sh` and Python unit tests validate source configuration. CI must build the full ISO and boot it in BIOS and UEFI; disposable install tests additionally check installed login, desktop, reboot, and file persistence. These checks do not certify real hardware, Secure Boot, encrypted installation, dual boot, or data recovery.
