#!/usr/bin/env bash
# Shared, side-effect-free Ubuntu image configuration (also used by tests).
nova_ubuntu_config() {
    UBUNTU_SUITE="${UBUNTU_SUITE:-noble}"
    UBUNTU_MIRROR="${UBUNTU_MIRROR:-https://archive.ubuntu.com/ubuntu}"
    UBUNTU_SECURITY_MIRROR="${UBUNTU_SECURITY_MIRROR:-https://security.ubuntu.com/ubuntu}"
    [[ "$UBUNTU_SUITE" == noble ]] || { echo 'Only Ubuntu 24.04 LTS (noble) is supported.' >&2; return 1; }
    local mirror
    for mirror in "$UBUNTU_MIRROR" "$UBUNTU_SECURITY_MIRROR"; do
        [[ "$mirror" =~ ^https?://[a-zA-Z0-9./:_-]+$ ]] || { echo "Invalid Ubuntu mirror URL: $mirror" >&2; return 1; }
    done
}

nova_ubuntu_sources() {
    cat <<EOF_SOURCES
# NOVA OS — Ubuntu 24.04 LTS base. Never mix Debian packages into this image.
deb ${UBUNTU_MIRROR} ${UBUNTU_SUITE} main restricted universe multiverse
deb ${UBUNTU_MIRROR} ${UBUNTU_SUITE}-updates main restricted universe multiverse
deb ${UBUNTU_SECURITY_MIRROR} ${UBUNTU_SUITE}-security main restricted universe multiverse
EOF_SOURCES
}

nova_os_release() {
    cat <<'EOF_RELEASE'
NAME="NOVA OS"
PRETTY_NAME="NOVA OS (Ubuntu 24.04 LTS)"
ID=nova
ID_LIKE="ubuntu debian"
VERSION="24.04 (Noble Numbat)"
VERSION_ID="24.04"
VERSION_CODENAME=noble
UBUNTU_CODENAME=noble
HOME_URL="https://github.com/sebro2011/Nova-Os"
SUPPORT_URL="https://github.com/sebro2011/Nova-Os/issues"
EOF_RELEASE
}
