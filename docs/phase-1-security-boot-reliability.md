# NOVA OS — Phase 1: Security & Boot Reliability

Date: 2026-12-08 · Scope: stabilization/security phase only (no redesign, no new features)
Baseline: `main` @ `2580b54` · Session branch: `arena/f7d0275a-nova-os` @ `11c19ff` (PR #27 merge).
All changes are uncommitted working-tree modifications pending explicit approval — nothing was pushed, merged, released, or deployed.

## Threat model (appliance specific)

The kiosk serves the NOVA shell from `/opt/nova` on `127.0.0.1:8080`. A compromise in the renderer that reaches `/__agent/` (loopback proxy to `nova-agent.py`, i.e. unprivileged bash) is the pivot for persistence. Phase 1 closes three paths: network-origin script injection (CSP), trust of the update channel (signatures), and privilege surface (sudoers/agent sandbox) — plus firmware and boot observability.

## What changed, by area

### P0 — Appliance security headers (PASS — config; runtime test NOT TESTED locally)
- New `bootable/rootfs/etc/nginx/snippets/nova-security-headers.conf`:
  - `Content-Security-Policy`: `default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'` (React inline style attributes), `img-src 'self' data: blob:`, `font-src 'self' data:`, `connect-src 'self'`, `media-src 'self' blob:`, `frame-src http: https:` (NOVA Browser embeds arbitrary http(s) pages + YouTube), `worker-src 'self'` / `child-src 'self'` (pdfjs-dist module worker), `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`.
  - `Permissions-Policy`: all powerful features off; `autoplay=(self)` retained for media apps.
  - `X-Frame-Options: SAMEORIGIN`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- `bootable/rootfs/etc/nginx/sites-available/nova`: server-level include + re-include in every `location` that sets its own `add_header` (nginx add_header inheritance is all-or-nothing). `/__agent/` keeps `no-store`.
- Not copied from `vercel.json` blindly — `upgrade-insecure-requests` deliberately omitted (kiosk is plain http on loopback); YouTube/browser compatibility checked against the actual `frame-src` requirement.
- **Verification status:** nginx is not installable in the dev sandbox (apt mirrors unreachable). Syntax/inheritance is validated at image build time: `build-iso.sh` now runs `nginx -t` inside the chroot and fails the build on error. A real browser load behind these headers was NOT tested — see Known limitations.

### P1 — Secure updater (PASS — tests; CI signing PENDING secret)
- `bootable/rootfs/usr/local/sbin/nova-update`:
  - New `verify_signature()` runs `openssl dgst -sha256 -verify /etc/nova-update.pub` on the downloaded bundle **before extraction**; any failure (missing key, missing openssl, bad signature, timeout) aborts with a JSON error and a non-zero code; `/opt/nova` is never touched.
  - `/etc/nova-update.pub` is baked into the image (RSA-3072, generated 2026-12-08; private key **not** in repo, not in ISO).
  - `.sig` asset is required — unsigned releases are refused. SHA-256 vs the release sidecar is kept as an additional check (no longer the trust root).
  - `--check` output now also reports `signatureAvailable`; `updateAvailable` requires the signature to exist.
  - Archive hygiene extended: member paths must not be absolute, must not contain `..`, must not be symlinks/hardlinks/devices/FIFOs, and must resolve (realpath) inside the staging directory.
  - Atomic swap + one rollback copy (`/opt/nova.previous`) unchanged; failed updates leave the working install intact (verified by test below).
- `tools/test-nova-update.sh` (new): 8 updater security tests — all PASS (see table).
- Release workflow (`.github/workflows/build-live-iso.yml`): the packaging step signs the bundle with `openssl` using repo secret `NOVA_UPDATE_SIGNING_KEY` (warning, not failure, if absent); the release job attaches the `.sig` when present; a rootfs hygiene step (index.html, `.pub`, no `__pycache__`) was added.
- **Action required from the maintainer:** add `NOVA_UPDATE_SIGNING_KEY` (the RSA private key) as a GitHub repository secret, and keep an offline copy. Without it, releases ship unsigned bundles that Phase-1 images will refuse. **Private key was deliberately never committed.**
- Browser-triggered privileged update review: the existing flow is a two-click confirm ("Yes, install now") → `sudo -n nova-update --apply` via the loopback agent, with the actual gate now cryptographic, not dialog-based. This is proportionate for a single-user kiosk; no extra modal added (would not improve security against renderer compromise, would only add friction). Documented, not changed.
- `src/` UI copy (UpdatesPanel + HelpApp) now mentions signature verification; no logic changes. (An earlier draft of this document claimed `src/lib/updates.ts` parsed `signatureAvailable` — that was inaccurate and has been corrected.)

### P2 — sudoers & agent hardening (PASS local validations)
- **Root-ownership fix (latent bug found during Phase 1):** `overlay_copy()` in `build-iso.sh` copied `bootable/rootfs/*` without forcing ownership, so the image's sudoers.d files and sbin helpers would have been owned by the CI checkout uid — and sudo(8) ignores sudoers files not owned by root, silently breaking the updater and power helpers on the built image. Overlay tar now uses `--owner=0 --group=0`.
- `sudoers.d/nova-update`: pinned to `nova-update --check, nova-update --apply` only.
- `sudoers.d/nova-system`: pinned to exact helper verbs (`nova-power poweroff|reboot|suspend`, `nova-wifi status|list`, `nova-wifi connect *` — wildcard required for variable SSIDs; the helper execs `nmcli` argv-only, no shell).
- `sudoers.d/nova-install`: unchanged (live-image escape, deleted on install).
- All three files pass `visudo -cf` (executed 2026-12-08 — "parsed OK"); `build-iso.sh` now runs `visudo -cf` on every sudoers file inside the chroot and fails the build on error.
- `nova-wifi`: SSIDs beginning with `-` are rejected (nmcli option-injection guard).
- `nova-update` now appends one audit line per apply outcome to `/var/log/nova-update.log` (best-effort; never blocks an update). Wi-Fi PSK reaches nmcli as a single argv element (no shell); transient same-user `argv` exposure on a single-user kiosk is accepted and documented — secret-agent redesign deferred.
- `nova-agent.service`: added `ProtectSystem=full` (`/etc`, `/usr`, `/boot` read-only), `PrivateTmp=true`, `MemoryMax=512M`, `CPUQuota=100%`, `TasksMax=128`, `ProtectKernelTunables/Modules/ControlGroups`, `RestrictSUIDSGID`, `LockPersonality`, `RestrictRealtime`, `RestrictNamespaces`. `/home` stays writable (Terminal is a real shell). `NoNewPrivileges=true` kept. `systemd-analyze verify` on a host copy: exit 0, no warnings.

### P3 — Wi-Fi firmware (PARTIAL — present, unverified on silicon)
- `build-iso.sh`: chroot apt sources now `main non-free-firmware` (suite-aware, passed in from the outer build); install list gains `firmware-iwlwifi`, `firmware-realtek`, `firmware-atheros`, `firmware-linux-free`, `firmware-sof-signed` — targets common Intel (incl. 2012-era) and Realtek adapters. `--no-install-recommends` retained; expected size delta ~60–80 MB (well under the 4 GiB ISO9660 ceiling).
- Broadcom `b43` deliberately excluded (`firmware-b43-installer` fetches blobs at install time; not baked).
- **No Wi-Fi claim is made.** No real hardware has been booted. Wired Ethernet via NetworkManager remains the only supported/known-good path.

### P4 — Boot reliability (CI job ADDED — never executed)
- `build-live-iso.yml` now has a `boot-smoke` job (needs `build`, tags + manual dispatch only). It is a **direct-kernel live-boot smoke test, not a firmware/GRUB boot test** (re-scoped honestly after QA review):
  1. Verifies the shipped `/boot/grub/grub.cfg` inside the ISO — all menu entries (default, safe-graphics, persistent, install, **serial console**) and `set default=0`.
  2. Extracts `/live/vmlinuz` + `/live/initrd.img` via xorriso and boots the live filesystem in QEMU (`-nographic`, TCG — no KVM dependency) with `console=ttyS0 systemd.log_target=console systemd.log_level=info`.
  3. Asserts: `Linux version` appears, `Reached target Multi-User|Graphical` appears, and NO fatal markers (`kernel panic`, `emergency.target`, `emergency mode`, `Failed to start`) appear. The boot-log is uploaded as artifact `nova-boot-serial-log`.
- **GRUB itself is never executed in CI** — the ISO's hybrid BIOS/UEFI boot path remains NOT TESTED. It is covered only by the manual VirtualBox/KVM checklist in `docs/release-checklist.md`.
- The ISO now ships a 5th GRUB entry, `NOVA OS Live (serial console)`, for manual debugging on problem hardware (console=ttyS0, no quiet splash); the default entry is unchanged (`default=0`).
- Existing ISO build workflow behavior preserved (same triggers, same artifacts; tag builds now FAIL fast if `NOVA_UPDATE_SIGNING_KEY` is absent instead of publishing an updater-unusable release; ISO size gate fails the build at the 4 GiB ISO9660 ceiling).
- The safety rule stands: the installer GRUB entry (`nova.install=1`, ERASES TARGET DISK) exists in the image and is never auto-selected; nothing in Phase 1 weakens it.
- **NOT executed anywhere yet.** CI has no run; local sandbox lacks the mirror access (deb.debian.org unreachable) and QEMU. The first tag/manual dispatch after merge will exercise it. GRUB/firmware boot remains unverified even after CI passes this job — see `docs/release-checklist.md`.

## Tests executed (exact results, 2026-12-08)

| Check | Result |
|---|---|
| `bash tools/test-nova-update.sh` | **8/8 PASS** — re-executed independently during the QA review turn (temp-dir fixtures, repo untouched) |
| `openssl dgst -sha256 -verify` fixtures | valid sig → `Verified OK`; tampered archive → rejected |
| `python3 -m py_compile` nova-update / nova-wifi / nova-agent.py (failing case) | OK (py_compile of nova-update and nova-wifi; `nova-agent.py` unchanged) |
| `Visudo -cf` ×3 sudoers files | "parsed OK" ×3 |
| `bash -n` workflow shell blocks | OK (workflow YAML parses; jobs: `build`, `boot-smoke`) |
| `systemd-analyze verify nova-agent.service` | exit 0, no warnings |
| ISO build (`build-iso.sh`) | **NOT RUN** — needs root + reachable Debian mirror; unavailable in sandbox |
| `nginx -t` | **NOT RUN locally** — no nginx binary, mirror unreachable; runs in chroot at build time |
| QEMU boot smoke | **NOT RUN** — no ISO, no QEMU in sandbox; wired into CI |
| `npm run typecheck` | PASS (tsc -b, 2026-12-08) |
| `npm run lint` | 0 errors, 4 pre-existing `react-hooks/exhaustive-deps` warnings (unchanged) |
| `npm test` | **265/265 passed (66 files)** — identical to the `11c19ff` baseline |
| `npm run build` | PASS (vite production build, pre-existing chunk-size warnings only) |
| `npm run test:pwa` | PASS (manifest, icons, worker boundaries, artifacts) |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `git diff --check` | PASS |
| `bash -n bootable/build-iso.sh` | PASS |

## Known limitations / remaining issues

1. **ISO is unsigned** — Secure Boot incompatible; SHA-256 of the ISO remains the integrity control. (Unchanged, by design.)
2. **Wi-Fi unverified on silicon**; Intel/Realtek blobs present only; Broadcom b43 excluded; no hardware testing performed.
3. **Signing key custody**: `NOVA_UPDATE_SIGNING_KEY` must be added to repo secrets + offline escrow. Key rollover requires an ISO rebuild (the pinned pubkey ships in the image).
4. **Web-root trust**: `/opt/nova.previous` rollback covers the web app only; kernel/bootloader remain un-updatable in place (by design).
5. **nginx CSP not browser-validated**; `frame-src http: https:` intentionally broad; tightening requires a full embedded-Browser test matrix.
6. **systemd sandbox not runtime-verified** on a booted image (the full agent flow (Terminal, Wi-Fi join, power) untested end-to-end).
7. **`npm audit` / 265-test baseline must be re-run** after any edit; see final report for fresh results.
8. README `Verification` numbers were stale (226 → actual 265+) — a pointer to this document was added instead of rewriting history; candidates for Phase 2 cleanup.

## Phase 1.5 additions (2026-12-08, follow-up to QA review)

Scope: the three "Critical" roadmap items approved by the maintainer (VM/signing evidence stays manual):
1. **UpdatesPanel signature visibility** — `nova-update --check` now emits `signatureFingerprint` (SHA-256 of DER bytes of the image-pinned public key); Settings → Updates shows the fingerprint, shows an amber warning for bundle-without-signature releases (instead of a misleading "up to date"), and `updates.ts` parses `signatureAvailable`/`signatureFingerprint` (defensively nullable, older images unaffected).
2. **Screen lock (kiosk privacy shield, NOT an auth boundary)** — `Super+L` / `Ctrl+Alt+L` instant lock; optional idle auto-lock (Settings → System, Off/5/10/30/60 min, default 10); optional 4–6 digit PIN (SHA-256 via WebCrypto, stored in localStorage `nova.lock.pin.v1`); Quick Settings Lock button + desktop right-click "Lock screen"; PIN keypad UI (`ScreenLock.tsx`). All input is swallowed while locked; `/opt/nova` React app remains mounted underneath.
3. **Update watchdog (automatic rollback of broken updates)** — new `/usr/local/sbin/nova-update-watchdog` (systemd oneshot, runs every boot, `nova-update-watchdog.service`): waits up to 90 s for HTTP 200 + `<!doctype html` from 127.0.0.1:8080, confirms pending updates on healthy boot, increments a persistent consecutive-failure counter otherwise, and on the **second** unhealthy boot with a pending marker restores `/opt/nova.previous` → `/opt/nova`, rewinds `/etc/nova-os-version` from the marker payload, reloads nginx, logs the rollback (`/var/log/nova-update.log`), keeps the broken bundle at `/opt/nova.bad`. `nova-update --apply` now writes the pending marker (JSON `{"previous","applied"}` to `/var/lib/nova-update-watchdog/pending-update`) after a successful swap. Verified by `tools/test-nova-watchdog.sh` — **6/6 PASS** (healthy confirm, first-unhealthy no-op, second-unhealthy rollback, no-marker no-op, missing-previous fails loudly). Honest limit: health check is static-serving, not rendering (a JS runtime white screen is undetectable this way; two-boot rule + manual VM checklist cover it).
4. **Wi-Fi verification matrix** (`docs/wifi-hardware-matrix.md`) — all rows UNTESTED; procedure + PCI-ID triage documented.
5. UI copy in UpdatesPanel/HelpApp now states signature verification; release checklist gained "C.1 First signed release" end-to-end steps.

## Phase 2 recommendations (not started — awaiting approval)

- Execute & stabilize the CI boot-smoke job; promote it to required status on PRs touching `bootable/`.
- Hardware matrix: real 2012-era Intel + Realtek laptops; USB Wi-Fi dongles; safe-graphics path; both install modes (VM only, never physical hardware for the installer).
- nginx runtime header validation with a headless browser; tighten `frame-src` if embedded Browser regressed.
- Updater: signed `manifest.json` (version → bundle digest) for anti-rollback protection; audit log written under `/var/log/nova-update.log`.
- sudoers wildcard `nova-wifi connect *`: replace with a root-side nmcli secret agent to eliminate the wildcard and argv exposure.
- Disk-encryption option for persistence (LUKS) — currently plaintext by design.
- Runtime CSP report collection (`report-uri` to a local log only; no external reporting).
- README Verification refresh + reproducible ISO build check (pinned debootstrap snapshot).
