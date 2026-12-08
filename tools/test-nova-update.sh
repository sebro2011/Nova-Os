#!/bin/bash
# Updater security tests for bootable/rootfs/usr/local/sbin/nova-update.
# Runs fully in a scratch directory — never touches /opt/nova or the network.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPDATER="${REPO_ROOT}/bootable/rootfs/usr/local/sbin/nova-update"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PORT=$(( (RANDOM % 20000) + 20000 ))
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL  $1"; }

# --- Fixture: a signed release bundle -------------------------------------
KEY="${WORK}/test-key.pem"
PUBKEY="${WORK}/test-key.pub"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$KEY" 2>/dev/null
openssl pkey -in "$KEY" -pubout -out "$PUBKEY" 2>/dev/null

mkdir -p "${WORK}/bundle/assets"
echo '<h1>NOVA</h1>' > "${WORK}/bundle/index.html"
echo 'body{}' > "${WORK}/bundle/app.css"
( cd "${WORK}/bundle" && tar -czf "${WORK}/nova-app-nova-os-v9.9.9.tar.gz" . )
( cd "${WORK}" && sha256sum nova-app-nova-os-v9.9.9.tar.gz > nova-app-nova-os-v9.9.9.tar.gz.sha256 )
openssl dgst -sha256 -sign "$KEY" -out "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sig" "${WORK}/nova-app-nova-os-v9.9.9.tar.gz"

run_updater() {
  NOVA_UPDATE_PUBKEY="$PUBKEY" NOVA_OPT_DIR="${WORK}/opt" NOVA_VERSION_FILE="${WORK}/version" \
    python3 "$UPDATER" "$@"
}

# --- Test 1: signature verify helper is wired before extraction -----------
if grep -q 'verify_signature(archive, sig_file)' "$UPDATER"; then ok "updater calls verify_signature before extraction"; else bad "verify_signature call missing"; fi
if grep -q 'isfifo' "$UPDATER" && grep -q 'isdev' "$UPDATER"; then ok "updater rejects device/FIFO archive members"; else bad "device/FIFO member rejection missing"; fi
if grep -q 'escapes staging directory' "$UPDATER"; then ok "updater enforces realpath containment of members"; else bad "staging containment check missing"; fi

# --- Test 2: valid signature verifies, tampered does not -------------------
SIG_OUT="$(openssl dgst -sha256 -verify "$PUBKEY" -signature "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sig" "${WORK}/nova-app-nova-os-v9.9.9.tar.gz" 2>&1)"
[[ "$SIG_OUT" == *"Verified OK"* ]] && ok "valid signature verifies against pinned key" || bad "valid signature did not verify: $SIG_OUT"
cp "${WORK}/nova-app-nova-os-v9.9.9.tar.gz" "${WORK}/tampered.tar.gz"
printf 'x' >> "${WORK}/tampered.tar.gz"
if openssl dgst -sha256 -verify "$PUBKEY" -signature "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sig" "${WORK}/tampered.tar.gz" >/dev/null 2>&1; then
  bad "tampered archive verified (signature check broken)"
else
  ok "tampered archive rejected by signature check"
fi

# --- Test 3: full --apply against a local fake release server --------------
FAKE_REPO="${WORK}/fake-release"
mkdir -p "${FAKE_REPO}/download"
cp "${WORK}/nova-app-nova-os-v9.9.9.tar.gz" "${FAKE_REPO}/download/"
cp "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sha256" "${FAKE_REPO}/download/"
cp "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sig" "${FAKE_REPO}/download/"
cat > "${FAKE_REPO}/api.json" <<JSON
{"tag_name": "nova-os-v9.9.9",
 "assets": [
  {"name": "nova-app-nova-os-v9.9.9.tar.gz", "browser_download_url": "http://127.0.0.1:${PORT}/download/nova-app-nova-os-v9.9.9.tar.gz"},
  {"name": "nova-app-nova-os-v9.9.9.tar.gz.sha256", "browser_download_url": "http://127.0.0.1:${PORT}/download/nova-app-nova-os-v9.9.9.tar.gz.sha256"},
  {"name": "nova-app-nova-os-v9.9.9.tar.gz.sig", "browser_download_url": "http://127.0.0.1:${PORT}/download/nova-app-nova-os-v9.9.9.tar.gz.sig"}
 ]}
JSON
( cd "${FAKE_REPO}" && python3 -m http.server ${PORT} >/dev/null 2>&1 ) &
HTTP_PID=$!
sleep 0.5
OUT="$(NOVA_UPDATE_API=http://127.0.0.1:${PORT}/api.json NOVA_UPDATE_PUBKEY="$PUBKEY" NOVA_OPT_DIR="${WORK}/opt" NOVA_VERSION_FILE="${WORK}/version" python3 "$UPDATER" --apply 2>&1)"
echo "  apply output: ${OUT}"
if [[ "$OUT" == *'"ok": true'* ]] && [[ -f "${WORK}/opt/index.html" ]]; then
  ok "full --apply installs the signed bundle via fake release server"
else
  bad "--apply failed: $OUT"
fi

# --- Test 4: apply refuses when the .sig asset is missing ------------------
cat > "${FAKE_REPO}/api-nosig.json" <<JSON
{"tag_name": "nova-os-v9.9.9",
 "assets": [
  {"name": "nova-app-nova-os-v9.9.9.tar.gz", "browser_download_url": "http://127.0.0.1:${PORT}/download/nova-app-nova-os-v9.9.9.tar.gz"},
  {"name": "nova-app-nova-os-v9.9.9.tar.gz.sha256", "browser_download_url": "http://127.0.0.1:${PORT}/download/nova-app-nova-os-v9.9.9.tar.gz.sha256"}
 ]}
JSON
rm -rf "${WORK}/opt" "${WORK}/opt2" "${WORK}/opt3"
OUT="$(NOVA_UPDATE_API=http://127.0.0.1:${PORT}/api-nosig.json NOVA_UPDATE_PUBKEY="$PUBKEY" NOVA_OPT_DIR="${WORK}/opt2" NOVA_VERSION_FILE="${WORK}/version2" python3 "$UPDATER" --apply 2>&1)"
echo "  no-sig output: ${OUT}"
[[ "$OUT" == *"not signed"* ]] && ok "apply refuses a release without .sig" || bad "unsigned release not refused: $OUT"

# --- Test 5: apply refuses a bad signature before touching the web root ---
printf 'garbage-signature-bytes' > "${WORK}/bad.sig"
mkdir -p "${FAKE_REPO}/download"
cp "${WORK}/bad.sig" "${FAKE_REPO}/download/nova-app-nova-os-v9.9.9.tar.gz.sig"
OUT="$(NOVA_UPDATE_API=http://127.0.0.1:${PORT}/api.json NOVA_UPDATE_PUBKEY="$PUBKEY" NOVA_OPT_DIR="${WORK}/opt3" NOVA_VERSION_FILE="${WORK}/version3" python3 "$UPDATER" --apply 2>&1)"
echo "  bad-sig output: ${OUT}"
if [[ "$OUT" == *"signature verification FAILED"* ]] && [[ ! -e "${WORK}/opt3" ]]; then
  ok "bad signature rejected; web root untouched"
else
  bad "bad signature not handled safely: $OUT (opt3 exists: $(test -e "${WORK}/opt3" && echo yes || echo no))"
fi
# restore the good signature for hygiene
cp "${WORK}/nova-app-nova-os-v9.9.9.tar.gz.sig" "${FAKE_REPO}/download/nova-app-nova-os-v9.9.9.tar.gz.sig"
kill $HTTP_PID 2>/dev/null; wait $HTTP_PID 2>/dev/null

echo
echo "RESULT: ${PASS} passed, ${FAIL} failed"
exit $((FAIL > 0))
