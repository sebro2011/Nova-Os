#!/usr/bin/env bash
#
# Build nova-os-live.iso — a bootable Ubuntu-based PC operating system with KDE Plasma.
#
# Requirements (Ubuntu 24.04 host recommended):
#   sudo apt-get update
#   sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
#       grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates
# Run as root:
#   sudo bootable/build-iso.sh
#
# Environment overrides:
#   REPO_ROOT       repository root (default: parent of this script)
#   WORK_DIR        empty build scratch directory (default: a fresh /tmp/nova-iso-build.XXXXXX)
#   OUTPUT          ISO output path (default: <repo>/out/nova-os-live.iso)
#   UBUNTU_SUITE    Ubuntu suite (supported: noble / 24.04 LTS)
#   UBUNTU_MIRROR   Ubuntu archive mirror (default: https://archive.ubuntu.com/ubuntu)
#   UBUNTU_SECURITY_MIRROR security pocket mirror
#   UBUNTU_KEYRING  host Ubuntu archive keyring path

set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
WORK_DIR="${WORK_DIR:-$(mktemp -d /tmp/nova-iso-build.XXXXXX)}"
OUTPUT="${OUTPUT:-${REPO_ROOT}/out/nova-os-live.iso}"
source "${REPO_ROOT}/bootable/lib/ubuntu-config.sh"
nova_ubuntu_config
UBUNTU_KEYRING="${UBUNTU_KEYRING:-/usr/share/keyrings/ubuntu-archive-keyring.gpg}"
ARCH=amd64

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "run this script as root (e.g. sudo $0)"
[[ $(uname -m) == "x86_64" ]] || die "this image is amd64-only for now"
[[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 0 || "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]] || die "NOVA_INSTALLER_TEST_DEFAULT must be 0 or 1"

[[ -z "${DEBIAN_SUITE:-}${DEBIAN_MIRROR:-}" ]] || die "DEBIAN_* overrides are no longer supported; use UBUNTU_*"
[[ "${NOVA_CUSTOM_KERNEL:-0}" == 0 ]] || die "NOVA now uses Ubuntu's maintained linux-generic kernel; remove NOVA_CUSTOM_KERNEL"
[[ -r "$UBUNTU_KEYRING" ]] || die "Ubuntu archive keyring missing; install ubuntu-keyring"

for tool in debootstrap mksquashfs xorriso grub-mkrescue mountpoint; do
	command -v "$tool" >/dev/null 2>&1 || die "missing '$tool' — install debootstrap squashfs-tools xorriso mtools grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates"
done

# ------------------------------------------------------------------- layout
ROOTFS="${WORK_DIR}/rootfs"
ISO_ROOT="${WORK_DIR}/iso"
LIVE_DIR="${ISO_ROOT}/live"

log "Preparing scratch directory ${WORK_DIR}"
# Never delete a caller-supplied path. Refuse nonempty scratch directories.
mkdir -p "${WORK_DIR}"
[[ -z "$(find "${WORK_DIR}" -mindepth 1 -maxdepth 1 -print -quit)" ]] || die "WORK_DIR must be empty: ${WORK_DIR}"
mkdir -p "${ROOTFS}" "${LIVE_DIR}" "$(dirname "${OUTPUT}")"

# ------------------------------------------------------------- bootstrap
echo "STAGE: debootstrap"
log "debootstrap ${UBUNTU_SUITE} (${ARCH}) from ${UBUNTU_MIRROR} — this downloads ~200 MB"
debootstrap --arch="${ARCH}" --variant=minbase --components=main,restricted,universe,multiverse \
    --keyring="${UBUNTU_KEYRING}" --include=ca-certificates,ubuntu-keyring "${UBUNTU_SUITE}" "${ROOTFS}" "${UBUNTU_MIRROR}"

# Enable Ubuntu updates and security explicitly. Debootstrap only configures the base pocket.
rm -f "${ROOTFS}/etc/apt/sources.list.d/ubuntu.sources"
nova_ubuntu_sources > "${ROOTFS}/etc/apt/sources.list"

# chroot shares the host network namespace, but DNS only works inside it if
# resolv.conf is present in the new system. Copy the host resolver (dereferencing
# any systemd-resolved symlink) and drop it again before the image is assembled.
cp -L --remove-destination /etc/resolv.conf "${ROOTFS}/etc/resolv.conf"
# Fall back to public resolvers if the host file was empty or missing.
if ! [[ -s "${ROOTFS}/etc/resolv.conf" ]]; then
	printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' > "${ROOTFS}/etc/resolv.conf"
fi

# Bind mounts, always released (even on failure).
mount_fs() { mount --bind "$1" "$2"; }
cleanup() {
	for m in "${ROOTFS}/dev/pts" "${ROOTFS}/dev" "${ROOTFS}/proc" "${ROOTFS}/sys"; do
		mountpoint -q "$m" && umount -lf "$m" || true
	done
}
trap cleanup EXIT

mount_fs /dev "${ROOTFS}/dev"
mount_fs /dev/pts "${ROOTFS}/dev/pts"
mount -t proc /proc "${ROOTFS}/proc"
mount -t sysfs /sys "${ROOTFS}/sys"

# --------------------------------------------------------------- configure
echo "STAGE: configure rootfs"
log "Configuring the live rootfs"
cat > "${ROOTFS}/etc/hostname" <<< 'nova-os'
cat > "${ROOTFS}/etc/hosts" <<'EOF'
127.0.0.1	localhost nova-os
::1		localhost nova-os ip6-localhost ip6-loopback
EOF

overlay_copy() {
	# Copy bootable/rootfs/* over the freshly bootstrapped system. Never import
	# checkout ownership: all files in a GitHub workspace may belong to the
	# runner UID, which is not a meaningful owner inside the installed OS.
	(cd "${REPO_ROOT}/bootable/rootfs" && tar -cf - .) | (cd "${ROOTFS}" && tar --no-same-owner -xf -)
}
overlay_copy
# Preserve the only live-image privilege: launching the disk installer.
# sudo rejects included policy files unless the directory/rules are root-owned.
chown root:root "${ROOTFS}/etc/sudoers.d"
chmod 0755 "${ROOTFS}/etc/sudoers.d"
test -f "${ROOTFS}/etc/sudoers.d/nova-install"
chown root:root "${ROOTFS}/etc/sudoers.d/nova-install"
chmod 0440 "${ROOTFS}/etc/sudoers.d/nova-install"
chmod 0755 "${ROOTFS}/usr/local/sbin/nova-live-installer-launcher"
chmod 0755 "${ROOTFS}"/usr/local/sbin/{nova-install,nova-account-setup,nova-disks}
chmod 0755 "${ROOTFS}/usr/local/bin/nova-welcome"
chmod 0755 "${ROOTFS}/usr/local/lib/nova"
chmod 0644 "${ROOTFS}"/usr/local/lib/nova/{update_catalog,glass}.py
# Prevent package postinsts starting host-visible services during chroot builds.
printf '#!/bin/sh\nexit 101\n' > "${ROOTFS}/usr/sbin/policy-rc.d"
chmod 755 "${ROOTFS}/usr/sbin/policy-rc.d"

cat > "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh" <<'CHROOT'
#!/bin/bash
set -euo pipefail
trap 'echo "NOVA rootfs setup failed at line $LINENO: $BASH_COMMAND" >&2' ERR
export DEBIAN_FRONTEND=noninteractive
# DEBIAN_FRONTEND does not suppress dpkg conffile prompts. These options
# keep package installation noninteractive in the image-building chroot.
APT_OPTS="-o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"
cp -L /etc/resolv.conf /tmp/nova-build-resolv.conf
apt-get $APT_OPTS update --error-on=any
# Full PC desktop: KDE Plasma, a normal display-manager login, Discover,
# Dolphin, Konsole, Kate, office/PDF tools, and Ubuntu's maintained kernel.
apt-get $APT_OPTS install -y --no-install-recommends \
	linux-generic linux-firmware live-boot live-boot-initramfs-tools initramfs-tools \
	systemd-sysv systemd-resolved systemd-timesyncd apparmor dbus dbus-user-session dbus-x11 libpam-systemd policykit-1 \
	xserver-xorg xserver-xorg-video-all xserver-xorg-input-libinput sddm sddm-theme-breeze plasma-desktop plasma-workspace kwin-x11 \
	breeze plasma-integration polkit-kde-agent-1 powerdevil kscreen bluedevil \
	kde-cli-tools kio-extras libpam-kwallet5 kwalletmanager xdg-user-dirs \
	udisks2 upower ntfs-3g exfatprogs usbutils pciutils \
	libgl1-mesa-dri mesa-vulkan-drivers mesa-utils \
	plasma-nm plasma-pa plasma-discover plasma-discover-notifier plasma-discover-backend-fwupd \
	packagekit packagekit-tools python3-apt update-notifier-common unattended-upgrades fwupd \
	plasma-discover-backend-flatpak gwenview vlc unzip zip p7zip-full \
	cups cups-filters system-config-printer simple-scan \
	locales tzdata python3-pyqt5 libqt5svg5 x11-utils librsvg2-bin procps zstd nano less bash-completion \
	dolphin konsole kate systemsettings kde-spectacle okular ark kcalc \
	libreoffice-writer libreoffice-calc libreoffice-impress \
	flatpak xdg-utils xdg-desktop-portal xdg-desktop-portal-kde \
	fonts-dejavu-core fonts-liberation fonts-noto-core fonts-noto-color-emoji \
	curl ca-certificates gnupg \
	network-manager bluez pipewire-audio wireplumber libspa-0.2-bluetooth \
	alsa-utils pulseaudio-utils wpasupplicant wireless-regdb rfkill \
	sudo rsync parted dosfstools e2fsprogs util-linux udev whiptail xdotool python3 openssl \
	grub2-common grub-efi-amd64-bin grub-pc-bin efibootmgr

# systemd-resolved's postinst may replace resolv.conf with a /run symlink.
# Services cannot start in this chroot, so restore working build-time DNS.
cp -L --remove-destination /tmp/nova-build-resolv.conf /etc/resolv.conf
rm /tmp/nova-build-resolv.conf

# Ubuntu Chromium/Firefox packages redirect to Snap. Use Mozilla's signed
# native Firefox .deb instead: no Snap daemon, PPA, or Debian mixing required.
install -d -m 755 /etc/apt/keyrings
curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
    https://packages.mozilla.org/apt/repo-signing-key.gpg -o /tmp/mozilla-key.asc
MOZILLA_FINGERPRINT="$(gpg --batch --show-keys --with-colons /tmp/mozilla-key.asc | awk -F: '$1 == "fpr" {print $10; exit}')"
[[ "$MOZILLA_FINGERPRINT" == 35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3 ]] || { echo 'Mozilla signing key fingerprint mismatch' >&2; exit 1; }
gpg --batch --dearmor -o /etc/apt/keyrings/packages.mozilla.org.gpg /tmp/mozilla-key.asc
chmod 644 /etc/apt/keyrings/packages.mozilla.org.gpg
rm /tmp/mozilla-key.asc
printf 'deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.gpg] https://packages.mozilla.org/apt mozilla main\n' > /etc/apt/sources.list.d/mozilla.list
cat > /etc/apt/preferences.d/mozilla <<'PIN'
Package: firefox*
Pin: origin packages.mozilla.org
Pin-Priority: 1000
PIN
apt-get $APT_OPTS update --error-on=any
apt-get $APT_OPTS install -y --no-install-recommends firefox
# Ensure this is the native package, not Ubuntu's Snap transition package.
dpkg-query -W -f='${Version}\n' firefox | grep -qv snap

# A UTF-8 session and a usable keyboard are also needed in the installer.
locale-gen en_US.UTF-8 si_LK.UTF-8
update-locale LANG=en_US.UTF-8
# Use the desktop's NetworkManager for Ethernet and Wi-Fi. Do not inherit
# the build host's network configuration or run a second DHCP client.
install -d /etc/NetworkManager/conf.d /etc/netplan
cat > /etc/netplan/01-nova.yaml <<'NETPLAN'
network:
  version: 2
  renderer: NetworkManager
NETPLAN
chmod 0600 /etc/netplan/01-nova.yaml
cat > /etc/NetworkManager/conf.d/20-nova.conf <<'NM'
[main]
dns=systemd-resolved
[ifupdown]
managed=true
NM
# Generate the Plasma and SDDM background from the same scalable artwork.
wallpaper=/usr/share/wallpapers/NovaHorizon/contents/images/3840x2160.png
install -d "$(dirname "$wallpaper")"
rsvg-convert -o "$wallpaper" /usr/share/nova/horizon.svg
test -s "$wallpaper"
# Seed a new account once. Plasma owns the layout and settings from then on.
theme=/usr/share/plasma/desktoptheme/nova-glass
look=/usr/share/plasma/look-and-feel/org.nova.glass.desktop
test -s "$look/contents/layouts/org.kde.plasma.desktop-layout.js"
test -s "$theme/widgets/panel-background.svg"
test -x /usr/bin/xprop
install -m 0644 /usr/share/plasma/desktoptheme/breeze-dark/colors "$theme/colors"
install -d -m 0755 /etc/skel/.config
# Use the installed Breeze palette, including inactive and disabled colours.
sed -e '/^Name/d' -e '/^\[KDE\]$/a LookAndFeelPackage=org.nova.glass.desktop' \
    /usr/share/color-schemes/BreezeDark.colors > /etc/skel/.config/kdeglobals
printf '\n[Icons]\nTheme=breeze-dark\n' >> /etc/skel/.config/kdeglobals
printf '[Theme]\nname=nova-glass\n' > /etc/skel/.config/plasmarc
printf '[Plugins]\nblurEnabled=true\n' > /etc/skel/.config/kwinrc
# Check the same read-only query used on the PC while the Ubuntu lists still exist.
test -x /usr/bin/pkcon
test -r /usr/share/nova/nova-updates.desktop
python3 /usr/local/lib/nova/update_catalog.py | python3 -c 'import json, sys; assert isinstance(json.load(sys.stdin), list)'
# Render the live and installed welcome windows in both languages offline.
config=$(mktemp -d)
QT_QPA_PLATFORM=offscreen XDG_CONFIG_HOME="$config" XDG_CACHE_HOME="$config" \
    /usr/local/bin/nova-welcome --self-test
rm -rf -- "$config"
# Live media uses an unprivileged temporary desktop account with SDDM
# autologin. The installer sets its password and removes this live-only
# autologin configuration from the installed system.
if ! id nova >/dev/null 2>&1; then
	useradd --create-home --shell /bin/bash nova
fi
passwd -d nova
install -d -m 700 -o nova -g nova /home/nova/{Documents,Downloads,Desktop,Pictures,Music,Videos}
install -d -m 700 -o nova -g nova /home/nova/.config
cat > /home/nova/.config/kscreenlockerrc <<'LOCK'
[Daemon]
Autolock=false
LockOnResume=false
Timeout=0
LOCK
chown nova:nova /home/nova/.config/kscreenlockerrc
# logind grants device access to the active session. No permanent input group.
install -d -m 755 /etc/X11
printf '/usr/bin/sddm\n' > /etc/X11/default-display-manager
install -d -m 755 /etc/sddm.conf.d
cat > /etc/sddm.conf.d/10-nova-live-autologin.conf <<'SDDM'
[Autologin]
User=nova
Session=plasma.desktop
Relogin=false
SDDM

cat > /etc/sddm.conf.d/20-nova.conf <<'THEME'
[Theme]
Current=breeze
[Users]
RememberLastUser=true
THEME
install -d -m 0755 /var/lib/sddm
printf '[Last]\nUser=nova\nSession=/usr/share/xsessions/plasma.desktop\n' > /var/lib/sddm/state.conf
chown sddm:sddm /var/lib/sddm/state.conf
systemctl set-default graphical.target
systemctl enable sddm.service NetworkManager.service systemd-resolved.service systemd-timesyncd.service bluetooth.service cups.socket
# Ubuntu's sddm unit can be static. Set the display manager explicitly.
test -f /lib/systemd/system/sddm.service
ln -sfn /lib/systemd/system/sddm.service /etc/systemd/system/display-manager.service
test -d /usr/share/sddm/themes/breeze
printf '[General]\nbackground=%s\n' "$wallpaper" > /usr/share/sddm/themes/breeze/theme.conf.user
test -x /usr/bin/plasma-discover
test -x /usr/bin/nmcli
test -x /usr/bin/wpctl
test -f /usr/lib/systemd/user/dbus.socket
test -x /usr/bin/udisksctl

# Fail the image build if a real Plasma desktop/login or its core PC apps are
# missing. The browser is an ordinary application, never the desktop shell.
id nova
test -x /usr/bin/sddm
test -x /usr/bin/startplasma-x11
test -x /usr/bin/dolphin
test -x /usr/bin/konsole
test -x /usr/bin/kate
test -x /usr/bin/firefox
test -f /usr/share/xsessions/plasma.desktop
test -f /etc/sddm.conf.d/10-nova-live-autologin.conf
grep -q 'Session=plasma.desktop' /etc/sddm.conf.d/10-nova-live-autologin.conf
test -x /usr/local/sbin/nova-install
test -x /usr/local/sbin/nova-live-installer-launcher
command -v grub-install >/dev/null 2>&1 || { echo 'ERROR: grub-install missing (expected from grub2-common)' >&2; exit 1; }
test -x /usr/local/sbin/nova-account-setup
python3 -m py_compile /usr/local/sbin/nova-account-setup /usr/local/sbin/nova-disks
bash -n /usr/local/sbin/nova-install
sh -n /usr/local/sbin/nova-live-installer-launcher
# Assert the Ubuntu generic kernel and native Firefox package are present.
compgen -G "/boot/vmlinuz-*-generic" >/dev/null || { echo 'ERROR: Ubuntu generic kernel missing' >&2; exit 1; }
firefox --version
test -f /usr/lib/firefox/distribution/policies.json
python3 -c 'import json; p=json.load(open("/usr/lib/firefox/distribution/policies.json"))["policies"]; assert p["DisableTelemetry"] is True'
rm -rf /usr/local/sbin/__pycache__
visudo -cf /etc/sudoers

# Live systems must not require fsck or passwords on first boot.
# Ensure the live-boot hooks made it into the initramfs.
update-initramfs -u -k all
for initrd in /boot/initrd.img-*-generic; do
	lsinitramfs "$initrd" | grep -E '(^|/)scripts/live$' >/dev/null || {
		echo "Missing live-boot initramfs script in $initrd" >&2
		exit 1
	}
done

apt-get clean
rm -rf /var/lib/apt/lists/* /var/cache/apt
CHROOT
chmod 755 "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh"

echo "STAGE: chroot package install"
chroot "${ROOTFS}" /usr/local/sbin/nova-chroot-setup.sh
rm -f "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh"
rm -f "${ROOTFS}/usr/sbin/policy-rc.d"
rm -f "${ROOTFS}/etc/resolv.conf"
ln -s /run/systemd/resolve/stub-resolv.conf "${ROOTFS}/etc/resolv.conf"
# Keep Ubuntu's upstream /usr/lib/os-release; override only the derivative identity.
rm -f "${ROOTFS}/etc/os-release"
nova_os_release > "${ROOTFS}/etc/os-release"
printf 'NOVA OS (Ubuntu 24.04 LTS) \\n \\l\n' > "${ROOTFS}/etc/issue"
# Each booted machine must acquire its own identity and entropy.
truncate -s 0 "${ROOTFS}/etc/machine-id"
rm -f "${ROOTFS}/var/lib/dbus/machine-id" "${ROOTFS}/var/lib/systemd/random-seed"
chroot "${ROOTFS}" dpkg-query -W -f='${Package} ${Version}\n' > "${OUTPUT}.manifest"

cleanup
trap - EXIT

# ---------------------------------------------------------- assemble ISO
echo "STAGE: mksquashfs"
log "Assembling the live filesystem (squashfs)"
# Keep /boot in the rootfs too: the disk installer copies its kernel/initrd from there.
mksquashfs "${ROOTFS}" "${LIVE_DIR}/filesystem.squashfs" -comp zstd -Xcompression-level 7 -b 1M -noappend -no-progress

KERNEL=$(basename "$(ls "${ROOTFS}"/boot/vmlinuz-* | sort -V | tail -n 1)")
INITRD=$(basename "$(ls "${ROOTFS}"/boot/initrd.img-* | sort -V | tail -n 1)")
cp "${ROOTFS}/boot/${KERNEL}" "${LIVE_DIR}/vmlinuz"
cp "${ROOTFS}/boot/${INITRD}" "${LIVE_DIR}/initrd.img"

mkdir -p "${ISO_ROOT}/boot/grub"
# Disposable installer-test ISOs boot straight to the installer entry. This is
# opt-in, used only by the unpublished runner test image; release/live defaults
# remain the regular NOVA desktop and the installer still requires confirmations.
if [[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]]; then
	# The disposable test image has exactly one GRUB entry; it boots straight to
	# the installer without firmware-dependent menu selection or timeout logic.
	cat > "${ISO_ROOT}/boot/grub/grub.cfg" <<'EOF'
set default=0
set timeout=0
menuentry "NOVA OS — Install to disk (ERASES THE TARGET DISK)" --id=nova-installer {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash nova.install=1 nova.install.test=1
	initrd /live/initrd.img
}
EOF
	grep -Fxq 'set default=0' "${ISO_ROOT}/boot/grub/grub.cfg" || die "installer test GRUB default was not configured"
	grep -Fxq 'set timeout=0' "${ISO_ROOT}/boot/grub/grub.cfg" || die "installer test GRUB timeout was not disabled"
	[[ "$(grep -c '^menuentry ' "${ISO_ROOT}/boot/grub/grub.cfg")" == 1 ]] || die "installer test GRUB must contain only the installer entry"
else
	cat > "${ISO_ROOT}/boot/grub/grub.cfg" <<'EOF'
set default=nova-live
set timeout=10
menuentry "NOVA OS Live" --id=nova-live {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (safe graphics)" --id=nova-safe {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet nomodeset xforcevesa
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (persistent session)" --id=nova-persistence {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash persistence
	initrd /live/initrd.img
}

menuentry "NOVA OS — Install to disk (ERASES THE TARGET DISK)" --id=nova-installer {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash nova.install=1
	initrd /live/initrd.img
}
EOF
fi

echo "STAGE: grub-mkrescue"
log "Creating hybrid BIOS/UEFI ISO"
grub-mkrescue -o "${OUTPUT}" -iso-level 3 "${ISO_ROOT}" >/dev/null

( cd "$(dirname "${OUTPUT}")" && sha256sum "$(basename "${OUTPUT}")" > "$(basename "${OUTPUT}").sha256" )

log "Done"
echo "ISO:     ${OUTPUT}"
echo "SHA256:  ${OUTPUT}.sha256"
