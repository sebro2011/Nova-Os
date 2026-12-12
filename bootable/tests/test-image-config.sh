#!/usr/bin/env bash
# Unprivileged, offline regression checks. These do NOT substitute for VM boots.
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
# Check that os-release is valid shell syntax and retains upstream compatibility.
(nova_os_release | bash -n)
(eval "$(nova_os_release)"; [[ "$ID" == nova && "$ID_LIKE" == 'ubuntu debian' && "$UBUNTU_CODENAME" == noble ]])
bash -n "$ROOT/bootable/build-iso.sh" "$ROOT/bootable/lib/ubuntu-config.sh" "$ROOT/bootable/rootfs/usr/local/sbin/nova-install"
sh -n "$ROOT/bootable/rootfs/etc/xdg/openbox/autostart"
python3 - "$ROOT" <<'PY'
import ast
import json
from pathlib import Path
import subprocess
import sys
root = Path(sys.argv[1])
builder = (root / 'bootable/build-iso.sh').read_text()
# The generated chroot script is quoted, so validate it independently as well.
chroot = builder.split("<<'CHROOT'\n", 1)[1].split('\nCHROOT', 1)[0]
subprocess.run(['bash', '-n'], input=chroot, text=True, check=True)
assert 'linux-generic linux-firmware live-boot live-config' in chroot
assert 'linux-image-amd64' not in chroot
assert 'chromium chromium-sandbox' not in chroot
assert '35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3' in chroot
assert 'signed-by=/etc/apt/keyrings/packages.mozilla.org.gpg' in chroot
assert 'Pin-Priority: 1000' in chroot
assert 'systemd-resolved.service' in chroot
assert 'flatpak xdg-utils xdg-desktop-portal xdg-desktop-portal-gtk' in chroot
assert 'grub2-common grub-efi-amd64-bin grub-pc-bin efibootmgr' in chroot
assert 'NOVA_INSTALLER_TEST_DEFAULT' in builder and 'set default=0' in builder
assert 'nova.install.test=1' in builder
install_script = (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert "grep -qw 'nova.install.test=1' /proc/cmdline" in install_script
assert 'serial_note "disk selected: ${DISK:-empty}"' in install_script
assert 'selected disk erase confirmed' in install_script and 'final erase confirmation accepted' in install_script
account_setup = (root / 'bootable/rootfs/usr/local/sbin/nova-account-setup').read_text()
assert 'def test_serial_note(' in account_setup and 'repeat passphrase prompt' in account_setup
assert "set timeout=0" in builder and 'installer test GRUB must contain only the installer entry' in builder
assert "grep -Fxq 'set default=0'" in builder
assert "grep -Fxq 'set timeout=0'" in builder
assert 'set default=0' in builder and 'set default=nova-live' in builder
assert "command -v grub-install >/dev/null 2>&1 || { echo 'ERROR: grub-install missing" in chroot
assert 'tar --no-same-owner -xf -' in builder
assert 'chown root:root "${ROOTFS}/etc/sudoers.d"' in builder
assert 'chmod 0440 "${ROOTFS}/etc/sudoers.d/${rule}"' in builder
assert "stat -c '%U:%G:%a' /etc/sudoers.d)\" = root:root:755" in chroot
assert "stat -c '%U:%G:%a' \"/etc/sudoers.d/${rule}\")\" = root:root:440" in chroot
assert 'exec dbus-run-session -- openbox-session' in chroot
assert 'test -x /usr/local/sbin/nova-native-apps.py' in chroot
# Disk installation needs a copy of /boot INSIDE the squashfs, not only on the ISO.
squashfs = next(line for line in builder.splitlines() if line.startswith('mksquashfs '))
assert '-e boot' not in squashfs
assert 'rm -rf "${WORK_DIR}"' not in builder
assert 'nova_os_release > "${ROOTFS}/etc/os-release"' in builder
installer = (root / 'bootable/rootfs/usr/local/sbin/nova-install').read_text()
assert '--exclude=/etc/resolv.conf' not in installer  # retain the runtime resolver symlink
assert 'ln -s /run/systemd/resolve/stub-resolv.conf' in builder
assert 'truncate -s 0 "${ROOTFS}/etc/machine-id"' in builder
policies = json.loads((root / 'bootable/rootfs/usr/lib/firefox/distribution/policies.json').read_text())
assert policies['policies']['DisableAppUpdate'] is True
# OverrideFirstRunPage alone does not suppress modern Firefox Terms of Use.
assert policies['policies']['SkipTermsOfUse'] is True
assert policies['policies']['UserMessaging']['SkipOnboarding'] is True
assert policies['policies']['OverrideFirstRunPage'] == ''
assert policies['policies']['DisableTelemetry'] is True
# Do not fix kiosk onboarding by disabling the browser sandbox.
assert 'security.sandbox.content.level' not in policies['policies']['Preferences']
startup = (root / 'bootable/rootfs/etc/xdg/openbox/autostart').read_text()
assert 'firefox --kiosk --no-remote --profile /home/nova/.mozilla/nova' in startup
assert 'mkdir -p /home/nova/.mozilla/nova' in startup
assert '--no-sandbox' not in startup
assert '/usr/local/sbin/nova-native-apps.py' in startup
catalog = json.loads((root / 'bootable/rootfs/usr/share/nova/native-apps.json').read_text())
assert len(catalog) == 4 and len({app['id'] for app in catalog}) == 4
assert all(app['id'].startswith('org.') for app in catalog)
nginx = (root / 'bootable/rootfs/etc/nginx/sites-available/nova').read_text()
assert 'location /__native/' in nginx and 'proxy_pass http://127.0.0.1:8082/' in nginx
assert 'proxy_set_header Host $http_host;' in nginx
assert 'NoNewPrivileges=true' in (root / 'bootable/rootfs/etc/systemd/system/nova-agent.service').read_text()
# The native path adds no root/sudo permission and never invokes the shell agent.
assert not any('flatpak' in path.read_text() for path in (root / 'bootable/rootfs/etc/sudoers.d').iterdir())
assert 'execOnAgent' not in (root / 'src/lib/nativeApps.ts').read_text()
bridge = (root / 'bootable/rootfs/usr/local/sbin/nova-native-apps.py').read_text()
assert "self.settings = {'mode': 'off', 'lastAttemptAt': None}" in bridge
assert 'AUTO_INTERVAL = 24 * 60 * 60' in bridge
assert 'threading.Thread(target=server.manager.scheduler' in bridge
assert "['update', '--user', '--app', '--noninteractive', '--assumeyes', item['ref']]" in bridge
assert '--no-gpg-verify' not in bridge
assert 'nova-files.service' in chroot and 'python3 -m py_compile /usr/local/sbin/nova-files.py' in chroot
assert 'install -d -m 700 -o nova -g nova /home/nova/{Documents,Downloads,Desktop,Pictures,Music,Videos}' in chroot
unit = (root / 'bootable/rootfs/etc/systemd/system/nova-files.service').read_text()
assert 'User=nova' in unit and 'NoNewPrivileges=true' in unit and 'ProtectHome=tmpfs' in unit
assert 'BindPaths=/home/nova/Documents' in unit and 'ProtectSystem=strict' in unit
assert 'location /__files/' in nginx and 'proxy_pass http://127.0.0.1:8083/' in nginx
assert 'client_max_body_size 26m' in nginx
assert 'execOnAgent' not in (root / 'src/lib/diskFiles.ts').read_text()
assert 'nova-update.service' in chroot
assert 'python3 -m py_compile /usr/local/sbin/nova-update-service.py' in chroot
assert 'location /__update/' in nginx and 'proxy_pass http://127.0.0.1:8084/' in nginx
update_unit = (root / 'bootable/rootfs/etc/systemd/system/nova-update.service').read_text()
assert 'NoNewPrivileges=true' in update_unit and 'User=root' in update_unit
assert 'ReadWritePaths=/opt /etc/nova' in update_unit
assert 'execOnAgent' not in (root / 'src/apps/UpdatesPanel.tsx').read_text()
assert 'NOPASSWD:' not in (root / 'bootable/rootfs/etc/sudoers.d/nova-update').read_text()
assert not any('nova-files' in path.read_text() for path in (root / 'bootable/rootfs/etc/sudoers.d').iterdir())
# Daily-use hardening must not quietly restore web-shell sudo or autologin.
agent = (root / 'bootable/rootfs/usr/local/sbin/nova-agent.py').read_text()
assert 'X-Nova-Agent' in agent and 'Authorization' in agent and 'Origin' in agent
assert 'capture_output=True' not in agent  # bounded incremental pipe capture
assert 'proxy_set_header Host $host;' not in nginx
assert "frame-ancestors 'none'" in nginx
web_headers = json.loads((root / 'vercel.json').read_text())['headers'][-1]['headers']
assert next(item['value'] for item in web_headers if item['key'] == 'X-Frame-Options') == 'DENY'
assert 'nova-account-setup --collect' in installer
assert installer.index('nova-account-setup --collect') < installer.index('parted -s "$DISK" mklabel')
assert 'nova-account-setup --apply "$TARGET"' in installer
assert 'python3 -m py_compile /usr/local/sbin/nova-account-setup' in chroot
# Power/Wi-Fi must stay out of both root services and the shell-agent path.
assert 'python3-dbus policykit-1' in chroot
assert '/usr/local/sbin/nova-desktop-controls.py' in startup
assert 'python3 -m py_compile /usr/local/sbin/nova-desktop-controls.py' in chroot
assert 'location /__desktop/' in nginx and 'proxy_pass http://127.0.0.1:8085/' in nginx
assert 'NOPASSWD:' not in (root / 'bootable/rootfs/etc/sudoers.d/nova-system').read_text()
quick = (root / 'src/components/QuickSettings.tsx').read_text()
assert 'execOnAgent' not in quick and 'sudo -n' not in quick
controls = (root / 'bootable/rootfs/usr/local/sbin/nova-desktop-controls.py').read_text()
assert 'subprocess' not in controls and 'AddAndActivateConnection2' in controls
assert 'persist' in controls and "'volatile'" in controls
assert 'NoNewPrivileges=true' in (root / 'bootable/rootfs/etc/systemd/system/nova-agent.service').read_text()
assert 'nova-update-recovery.service' in chroot
recovery = (root / 'bootable/rootfs/etc/systemd/system/nova-update-recovery.service').read_text()
assert 'nova-update --recover' in recovery and 'Before=nginx.service' in recovery
assert 'Requires=nova-update-recovery.service' in (root / 'bootable/rootfs/etc/systemd/system/nginx.service.d/nova-recovery.conf').read_text()
assert 'ln -sfn /etc/nova/interface-version' in builder
assert '--validate-keys' in builder
assert builder.index('--validate-keys') < builder.index('overlay_copy\n')
workflow = (root / '.github/workflows/build-live-iso.yml').read_text()
assert 'NOVA_INSTALLER_TEST_DEFAULT: ${{ inputs.test_install_after_build' in workflow
assert 'Verify installer-test GRUB entry was included in ISO' in workflow
assert "grep -Fx 'set default=0' /tmp/nova-test-grub.cfg" in workflow
assert "test \"$(grep -c '^menuentry ' /tmp/nova-test-grub.cfg)\" == 1" in workflow
assert "grep -Fx 'set timeout=0' /tmp/nova-test-grub.cfg" in workflow
assert "grep -F 'nova.install=1 nova.install.test=1' /tmp/nova-test-grub.cfg" in workflow
assert "'installer_test_default'" in workflow and "--installer-default" in workflow
assert 'secrets.NOVA_UPDATE_SIGNING_KEY' in workflow and 'tools/sign-nova-update.py' in workflow
assert '.manifest.json.sig' in workflow
assert "if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/')" in workflow
assert 'ref: ${{ inputs.source_ref || github.ref }}' in workflow
assert 'Release/source commit mismatch; refusing upload' in workflow
assert 'gh release upload "$RELEASE_TAG"' in workflow
assert 'needs: build' in workflow and 'inputs.test_after_build' in workflow
assert 'needs: [build, boot-built-iso]' in workflow
assert "release['isDraft'] is True" in workflow
assert "release['targetCommitish'] == source['source_commit']" in workflow
assert "digest == source['iso_sha256'] == os.environ['EXPECTED_DIGEST']" in workflow
assert "source['run_id'] == os.environ['GITHUB_RUN_ID']" in workflow
assert 'Test mode cannot upload a release' in workflow
assert 'Installer test mode cannot publish a tested ISO' in workflow
assert 'iso_sha256: ${{ needs.build.outputs.iso_sha256 }}' in workflow
assert 'test_install_after_build' in workflow and 'install-built-iso:' in workflow
assert 'installer_test_image_run' in workflow and 'Verify ISO artifact provenance and digest' in workflow
assert 'firmware: [bios, uefi]' in workflow and 'timeout-minutes: 60' in workflow
assert 'qemu-system-x86 qemu-utils ovmf' in workflow
assert 'Prevent publishing in fresh test mode' in workflow
assert 'installer-diagnostics:' in workflow and 'inputs.installer_diagnostics_run' in workflow
assert "glob('**/result.json')" in workflow and 'Final OCR frames' in workflow
assert "serial = result.parent / 'serial.log'" in workflow and 'Installer serial text' in workflow
installer_test = (root / 'tools/install-test-iso.py').read_text()
assert "TemporaryDirectory(prefix='nova-install-qemu-')" in installer_test
assert "'-drive', f'file={disk},if=virtio,format=qcow2'" in installer_test
assert "'-cdrom', str(iso), '-nic', 'none'" in installer_test
assert "'-boot', 'once=d,order=c'" in installer_test
assert 'single installer entry' in installer_test and 'if installer_default:' in installer_test
assert 'def wait_for_serial(' in installer_test and "disk selected: /dev/vda" in installer_test
assert 'def sudo_password_prompt(' in installer_test and 'sum(event.get(' not in installer_test
assert 'Welcome to the NOVA OS installer.' in installer_test
assert 'nova-account-test] administrator username prompt' in installer_test
assert 'specific destructive confirmation dialog' in installer_test
assert "qmp.key('home')" in installer_test and "range(3)" in installer_test
assert 'login, reboot and file persistence' in workflow
assert 'PERSISTENCE_FILE' in installer_test and "'test -f Documents/" in installer_test
assert 'desktop_visible' in installer_test and "run.login('nova', TEST_NOVA_PASSWORD)" in installer_test
assert "qmp.key('y')" in installer_test and 'Whiptail defaults to No' in installer_test
assert "contains_phrases(text, 'welcome to the nova', 'installer')" in installer_test
assert 'out/image-source.json' in workflow
image_step = workflow.split('      - name: Build the live ISO\n', 1)[1].split('      - name:', 1)[0]
assert image_step.index('mkdir -p out') < image_step.index('sudo UBUNTU_SUITE=')
assert "if: always() && steps.iso_build.outcome == 'success'" in workflow
boot_workflow = (root / '.github/workflows/boot-test-iso.yml').read_text()
assert 'name: ${{ inputs.artifact_name }}' in boot_workflow
assert 'sha256sum --check' in boot_workflow
assert 'matrix:' in boot_workflow and 'firmware: [bios, uefi]' in boot_workflow
assert 'SkipTermsOfUse' in chroot and 'SkipOnboarding' in chroot
updater = (root / 'bootable/rootfs/usr/local/sbin/nova-update').read_text()
assert 'verify_signature(manifest_path, signature_path)' in updater
assert "'apiVersion': 2" in (root / 'bootable/rootfs/usr/local/sbin/nova-update-service.py').read_text()
for path in (root / 'bootable/rootfs/usr/local/sbin').iterdir():
    if not path.is_file():
        continue
    if path.read_text().startswith('#!/usr/bin/env python') or path.name in ('nova-agent.py', 'nova-update', 'nova-power', 'nova-wifi', 'nova-account-setup'):
        ast.parse(path.read_text(), filename=str(path))
print('Ubuntu image configuration checks passed (ISO boot not tested).')
PY
