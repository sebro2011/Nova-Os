# NOVA OS PC edition: readiness checklist

**Status: experimental.** NOVA OS is now being built as a conventional Ubuntu-based PC system with KDE Plasma. The previous browser-desktop implementation and its readiness evidence do not validate the new KDE image.

## Required release checks

| Area | Current acceptance target | Notes |
| --- | --- | --- |
| Image build | Fresh ISO builds from source on Ubuntu 24.04 | Includes the `linux-generic` kernel and Plasma packages. |
| Boot | Optical boot in BIOS and UEFI | Disposable QEMU coverage only. |
| Installer | Erase-confirmed install to a fresh qcow2 disk | Never expose host block devices to test VMs. |
| Accounts | Password-protected KDE sign-in; separate administrator | Live-only autologin and installer sudo grant must not survive installation. |
| Desktop | Plasma session, network settings, audio, core apps | Verify actual packaged image, not source configuration alone. |
| Updates | Discover/PackageKit and Ubuntu package sources | Validate package operations and restart behavior on the installed image. |
| Hardware | Graphics, Wi-Fi, Bluetooth, audio, suspend/resume, storage | Physical hardware coverage remains outstanding. |
| Security/recovery | Disk encryption, Secure Boot, dual boot, restore procedure | Out of scope for the current installer; document before recommending for daily use. |

## Current release boundary

Do not describe NOVA OS as a daily-use-certified replacement for Windows or macOS until the required build and VM checks pass and representative physical hardware is tested. VM success cannot predict firmware, GPU, Wi-Fi, audio, suspend, or peripheral compatibility on every PC.

Installation destroys the selected disk. Users must back up their data and understand the installer prompts before proceeding.
