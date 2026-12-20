# ISO boot and installation testing

NOVA OS is a KDE Plasma PC image. The installer-acceptance workflow uses a fresh ISO and a disposable 24 GiB qcow2 disk for each firmware run. BIOS and UEFI are tested separately; the VM receives no host block devices and no network.

## Running a candidate check

The **NOVA PC candidate** pull request workflow builds one ordinary ISO. The image job checks the checksum and the BIOS and UEFI entries in the El Torito boot catalog. Its unverified artifact contains the ISO, SHA-256 file, package list, catalog and source metadata. Four independent VM jobs consume that same ISO. The workflow has read-only repository access and does not create a release. A test-only follow-up on the same repository may reuse the previous commit’s image when the builder, configuration and root filesystem inputs match. The original build metadata stays with the image. Manual runs always build a fresh image. A failed job leaves evidence for diagnosis. A missing or skipped job is not a passing test.

For local testing, install QEMU, OVMF, Tesseract and Pillow. Run these commands from the project root after building the ISO.

```bash
set -e
(cd out && sha256sum -c nova-os-live.iso.sha256)
digest=$(cut -d ' ' -f1 out/nova-os-live.iso.sha256)
for firmware in bios uefi; do
    python3 tools/boot-test-iso.py --iso out/nova-os-live.iso --sha256 "$digest" \
        --firmware "$firmware" --output "evidence/boot-$firmware"
    python3 tools/install-test-iso.py --iso out/nova-os-live.iso --sha256 "$digest" \
        --firmware "$firmware" --serial-dialogs --output "evidence/install-$firmware"
done
```

## Optical boot checks

A boot test checks that the built ISO reaches its live desktop in BIOS and UEFI. It requires two separate screen captures with Plasma and desktop labels. NOVA Welcome displays the Plasma status after the desktop shell registers on the user session bus. OCR can miss small or obscured labels. Inspect the screenshots and logs if a check times out. It does not install the system or certify physical hardware.

## Disposable installation checks

The install harness verifies the exact ISO digest/provenance, confirms installer selection of the one disposable target disk, and requires the installer to complete. It then checks installed account login, KDE session visibility, an unprivileged file create, password-authenticated administrator reboot, second login, and file persistence.

The regular installer test selects the fourth GRUB entry. With `--serial-dialogs`, the disposable VM identifies itself as `NOVA-Installer-QA` through SMBIOS. The live installer emits fixed progress messages over the serial port. This only changes diagnostics. The harness must still operate the dialogs, verify the target and size, supply test passwords and explicitly type ERASE. User input and terminal contents are excluded from the progress messages. The separate manual workflow still supports a dedicated installer-test image. Test mode is opt-in and is never a release image. The test image boots directly to the installer and emits test-only serial milestones; it must not be uploaded to a public release. Production images use the ordinary live desktop and installer GRUB menu.

## Limits

These checks cannot prove Secure Boot, real-hardware drivers, GPU acceleration, Wi-Fi/Bluetooth behavior, suspend/resume, disk encryption, dual boot, or recovery. The image should remain experimental until representative physical PCs are tested.
