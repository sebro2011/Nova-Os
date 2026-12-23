#!/usr/bin/env bash
# Static, offline image checks. A successful run does NOT replace ISO/VM boots.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/bootable/lib/ubuntu-config.sh"
unset UBUNTU_SUITE UBUNTU_MIRROR UBUNTU_SECURITY_MIRROR
nova_ubuntu_config
[[ "$UBUNTU_SUITE" == noble ]]
SOURCES="$(nova_ubuntu_sources)"
grep -q 'https://archive.ubuntu.com/ubuntu noble main restricted universe multiverse' <<< "$SOURCES"
grep -q 'noble-updates' <<< "$SOURCES"
grep -q 'https://security.ubuntu.com/ubuntu noble-security' <<< "$SOURCES"
! grep -q 'deb.debian.org' <<< "$SOURCES"
if (UBUNTU_SUITE=bookworm nova_ubuntu_config 2>/dev/null); then
    echo 'FAIL: accepted an unsupported suite' >&2; exit 1
fi
if (UBUNTU_MIRROR=$'https://example.org/ubuntu\ndeb injected' nova_ubuntu_config 2>/dev/null); then
    echo 'FAIL: accepted a malformed mirror' >&2; exit 1
fi
CUSTOM="$(UBUNTU_MIRROR=https://mirror.example.org/ubuntu; nova_ubuntu_config; nova_ubuntu_sources)"
grep -q 'https://mirror.example.org/ubuntu noble-updates' <<< "$CUSTOM"
(nova_os_release | bash -n)
(eval "$(nova_os_release)"; [[ "$ID" == nova && "$ID_LIKE" == 'ubuntu debian' && "$UBUNTU_CODENAME" == noble ]])
for script in "$ROOT/bootable/build-iso.sh" "$ROOT/bootable/lib/ubuntu-config.sh" \
  "$ROOT/bootable/rootfs/usr/local/sbin/nova-install" \
  "$ROOT/bootable/rootfs/usr/local/sbin/nova-live-installer-launcher"; do
    bash -n "$script"
done
sh -n "$ROOT/bootable/rootfs/usr/local/sbin/nova-live-installer-launcher"
python3 - "$ROOT" <<'PY'
from pathlib import Path
import json, subprocess, sys
from xml.etree import ElementTree
from configparser import ConfigParser
root = Path(sys.argv[1])
builder = (root / 'bootable/build-iso.sh').read_text()
workflow = (root / '.github/workflows/build-live-iso.yml').read_text()
chroot = builder.split("<<'CHROOT'\n", 1)[1].split('\nCHROOT', 1)[0]
subprocess.run(['bash', '-n'], input=chroot, text=True, check=True)
assert '!inputs.test_install_after_build' in workflow, 'installer-only test ISOs must skip desktop boot smoke tests'
assert "needs.boot-built-iso.result == 'success'" in workflow, 'release upload requires a passing optical boot test'
for package in ('linux-generic', 'plasma-desktop', 'plasma-workspace', 'sddm',
                'dolphin', 'konsole', 'kate', 'systemsettings', 'plasma-discover',
                'libreoffice-writer', 'okular', 'firefox', 'network-manager', 'dbus-user-session',
                'plasma-discover-notifier', 'plasma-discover-backend-fwupd',
                'packagekit-tools', 'python3-apt', 'update-notifier-common',
                'wireplumber', 'wpasupplicant', 'polkit-kde-agent-1', 'python3-pyqt5', 'udisks2',
                'libqt5svg5', 'x11-utils'):
    assert package in chroot, f'missing PC package: {package}'
for legacy in ('nginx-light', 'openbox', 'xinit', 'SKIP_NOVA_BUILD', '/opt/nova', 'dist/index.html'):
    assert legacy not in builder, f'legacy web-shell build reference remains: {legacy}'
welcome = root / 'bootable/rootfs/usr/local/bin/nova-welcome'
compile(welcome.read_text(), str(welcome), 'exec')
assert '/usr/local/bin/nova-welcome --self-test' in chroot
assert 'python3 /usr/local/lib/nova/update_catalog.py' in chroot
assert 'test -x /usr/bin/pkcon' in chroot
assert not (root / 'bootable/rootfs/usr/share/applications/nova-updates.desktop').exists()
assert '"$TARGET/usr/share/applications/nova-updates.desktop"' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
share = root / 'bootable/rootfs/usr/share'
theme = share / 'plasma/desktoptheme/nova-glass'
look = share / 'plasma/look-and-feel/org.nova.glass.desktop'
for package in (theme, look):
    assert json.loads((package / 'metadata.json').read_text())['KPlugin']['Id'] == package.name
assert 'name=nova-glass' in (look / 'contents/defaults').read_text()
assert 'LookAndFeelPackage=org.nova.glass.desktop' in chroot
assert 'name=nova-glass' in chroot and 'blurEnabled=true' in chroot
assert chroot.index('LookAndFeelPackage=') < chroot.index('useradd --create-home')
layout = (look / 'contents/layouts/org.kde.plasma.desktop-layout.js').read_text()
assert 'org.kde.plasma.desktop.defaultPanel' in layout
assert 'NovaHorizon/contents/images/3840x2160.png' in layout
panel = ElementTree.parse(theme / 'widgets/panel-background.svg')
assert {'top', 'left', 'bottom', 'right', 'center', 'topleft', 'topright',
        'bottomleft', 'bottomright'} <= {node.get('id') for node in panel.iter()}
for asset in ('nova/horizon.svg', 'icons/hicolor/scalable/apps/nova-welcome.svg'):
    ElementTree.parse(share / asset)
for icon in ('files', 'web', 'store', 'wifi', 'audio', 'settings'):
    ElementTree.parse(share / 'nova/icons' / (icon + '.svg'))
for entry in ('usr/share/applications/nova-welcome.desktop', 'etc/xdg/autostart/nova-welcome.desktop',
              'usr/share/applications/nova-install.desktop', 'usr/share/nova/nova-updates.desktop'):
    config = ConfigParser(interpolation=None)
    config.read(root / 'bootable/rootfs' / entry)
    assert config['Desktop Entry']['Type'] == 'Application'
    assert config['Desktop Entry']['Exec']
    if entry.endswith('nova-updates.desktop'):
        assert config['Desktop Entry']['Exec'] == '/usr/local/bin/nova-welcome --updates'
        assert config['Desktop Entry']['Name[si]']
assert 'systemctl set-default graphical.target' in chroot
assert 'systemctl enable sddm.service NetworkManager.service' in chroot
assert 'Session=plasma.desktop' in chroot
assert '/usr/share/xsessions/plasma.desktop' in chroot
assert 'nova.install=1' in (root / 'bootable/rootfs/usr/local/sbin/nova-live-installer-launcher').read_text()
launcher = (root / 'bootable/rootfs/usr/local/sbin/nova-live-installer-launcher').read_text()
assert 'konsole --separate --fullscreen -e sudo /usr/local/sbin/nova-install' in launcher
assert 'xdotool search --onlyvisible --class konsole' in launcher
assert 'xdotool windowactivate --sync' in launcher
builder = (root / 'bootable/build-iso.sh').read_text()
assert 'xdotool' in builder
assert '[Daemon]\nAutolock=false\nLockOnResume=false\nTimeout=0' in builder
assert 'set timeout=0' in builder and 'set default=0' in builder
assert 'nova.install.test=1' in builder
assert 'tar --no-same-owner -xf -' in builder
assert 'grub-install --target=x86_64-efi' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'grub-install --target=i386-pc' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'disk selected: ${DISK:-empty}' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'selected disk erase confirmed' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'final erase confirmation accepted' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'nova.install.test=1' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert 'rm -f "$TARGET/etc/sudoers.d/nova-install"' in (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert "10-nova-live-autologin.conf').unlink" in (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert "99-nova-installed-login.conf" in (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert "nova-live-installer.desktop').unlink" in (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert "kscreenlockerrc').unlink" in (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert 'xinit' not in (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert 'nova-install' in (root / 'bootable/rootfs/etc/sudoers.d/nova-install').read_text()
install_script = (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
account_setup = (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert "grep -qw 'nova.install.test=1' /proc/cmdline" in install_script
assert 'disk selected: ${DISK:-empty}' in install_script
assert 'selected disk erase confirmed' in install_script and 'final erase confirmation accepted' in install_script
assert 'tee "$LOG" >/dev/tty' in install_script
assert 'tee "$LOG" /dev/tty /dev/ttyS0' not in install_script
assert 'NOVA-Installer-QA' in install_script and 'NOVA-Installer-QA' in account_setup
assert 'serial_note "installer completion dialog displayed"' in install_script
assert 'serial_note "installer completion dialog dismissed"' in install_script
assert 'serial_note "installer reboot prompt displayed"' in install_script
assert 'swapoff -a' not in install_script
assert 'umount -R "${DISK}"*' not in install_script
assert install_script.index('final erase confirmation accepted') < install_script.rindex('\ncheck_disk\n') < install_script.index('parted -s "$DISK" mklabel')
assert install_script.index('partprobe "$DISK"') < install_script.index('mkfs.ext4 -F')
assert 'nova-account-setup --collect' in install_script
assert install_script.index('nova-account-setup --collect') < install_script.index('parted -s "$DISK" mklabel')
assert 'nova-account-setup --apply "$TARGET"' in install_script
assert 'rm -f "$TARGET/etc/sudoers.d/nova-install"' in install_script
assert "10-nova-live-autologin.conf').unlink" in account_setup
assert "nova-live-installer.desktop').unlink" in account_setup
assert 'xinit' not in account_setup
assert 'def test_serial_note(' in account_setup
assert 'tar --no-same-owner -xf -' in builder
assert 'chown root:root "${ROOTFS}/etc/sudoers.d"' in builder
assert 'chmod 0440 "${ROOTFS}/etc/sudoers.d/nova-install"' in builder
assert 'chmod 0755 "${ROOTFS}/usr/local/sbin/nova-live-installer-launcher"' in builder
assert 'rm -rf "${WORK_DIR}"' not in builder
assert 'nova_os_release > "${ROOTFS}/etc/os-release"' in builder
assert 'ln -s /run/systemd/resolve/stub-resolv.conf' in builder
assert 'truncate -s 0 "${ROOTFS}/etc/machine-id"' in builder
assert 'grub2-common grub-efi-amd64-bin grub-pc-bin efibootmgr' in chroot
assert 'command -v grub-install >/dev/null 2>&1' in chroot
assert 'systemd-resolved.service' in chroot
assert 'network-manager bluez' in chroot
assert 'NOVA_INSTALLER_TEST_DEFAULT' in builder and 'installer test GRUB must contain only the installer entry' in builder
assert "grep -Fxq 'set default=0'" in builder and "grep -Fxq 'set timeout=0'" in builder
assert 'set default=0' in builder and 'set default=nova-live' in builder
assert 'grub-install --target=x86_64-efi' in install_script
assert 'grub-install --target=i386-pc' in install_script
assert '--exclude=/etc/resolv.conf' not in install_script
assert 'findmnt -rn -M "$candidate" -t squashfs' in install_script
assert '"$SOURCE/" "$TARGET/"' in install_script
assert 'chroot "$TARGET" update-grub' in install_script
assert 'chroot "$TARGET" grub-script-check' in install_script
assert 'zz-nova-grub' in install_script
assert 'trap cleanup EXIT' in install_script
policies = json.loads((root / 'bootable/rootfs/usr/lib/firefox/distribution/policies.json').read_text())
assert policies['policies']['DisableAppUpdate'] is True
assert policies['policies']['SkipTermsOfUse'] is True
assert policies['policies']['UserMessaging']['SkipOnboarding'] is True
assert policies['policies']['OverrideFirstRunPage'] == ''
assert policies['policies']['DisableTelemetry'] is True
assert 'security.sandbox.content.level' not in policies['policies']['Preferences']
# The old browser-shell app and its build/deploy stack are intentionally gone.
for legacy_path in ('src', 'public', 'package.json', 'vite.config.ts', 'vercel.json',
                    'bootable/rootfs/etc/nginx', 'bootable/rootfs/etc/xdg/openbox',
                    'bootable/rootfs/usr/local/sbin/nova-agent.py',
                    'bootable/rootfs/usr/local/sbin/nova-update'):
    assert not (root / legacy_path).exists(), f'legacy browser-desktop component remains: {legacy_path}'
workflow = (root / '.github/workflows/build-live-iso.yml').read_text()
assert 'NOVA_INSTALLER_TEST_DEFAULT: ${{ inputs.test_install_after_build' in workflow
assert 'Verify installer-test GRUB entry was included in ISO' in workflow
assert 'publish_tested_release' in workflow and 'test_install_after_build' in workflow
assert 'installer_test_image_run' in workflow and 'firmware: [bios, uefi]' in workflow
assert 'Test mode cannot upload a release' in workflow
assert 'Install into disposable disk and verify login, reboot, persistence' in workflow
assert 'npm ci' not in workflow and 'npm run build' not in workflow
assert 'npm ci' not in workflow and 'npm run build' not in workflow
assert 'Validate KDE PC image configuration' in workflow
assert 'firmware: [bios, uefi]' in workflow
assert 'test_install_after_build' in workflow and 'installer_test_image_run' in workflow
print('NOVA KDE PC image configuration checks passed (ISO boot not tested).')
PY
