# NOVA interface Update Manager

## Repaired request path

Settings → Updates now uses `/__update/` → loopback port 8084 →
`nova-update.service`. The service runs the root-owned `nova-update` program with
only fixed check/apply arguments and a clean environment. No browser command,
path, repository URL, or shell script is accepted. The general Terminal agent
remains unprivileged with `NoNewPrivileges=true`. The obsolete passwordless
`sudo nova-update` grant is removed from newly built images.

Previously the UI tried `sudo -n nova-update` through the Terminal agent, where
NoNewPrivileges prevents sudo from elevating. Even without that restriction,
the agent's 15-second execution limit and nginx's short request timeout were
unsuitable for downloads. Staging under `/tmp` could also make rename into
`/opt` fail with EXDEV on live images with separate mounts. These are confirmed
code-level defects, not evidence of any particular user's runtime error.

Check/apply now return quickly as background jobs. The UI polls status, survives
panel close/reopen by reattaching to the running job, and does not repeat an
install when an HTTP response is lost. One job runs at a time; direct CLI apply
also takes a filesystem lock. Jobs have a ten-minute execution limit, rather
than the Terminal's 15 seconds. Status loss is an unknown outcome, not proof of
failure or a reason to submit a second installation. Job state is in memory;
restarting the service loses its history. Inspect the version/files and journal
if interrupted during a swap. There is no cancel endpoint.

Apply requires a successful update-available check from the last 30 minutes and
the exact checked version. The CLI fetches release metadata again and refuses
if the latest tag changed since confirmation. Stable numeric version precedence is also checked; downgrades are refused,
and unknown/dirty/prerelease markers fail closed instead of guessing. A developer
image with a non-release marker needs an explicit administrator recovery path,
not an unverified “latest is newer” assumption. The bundle, checksum, signed
manifest and detached signature must exist; the manifest must verify against a
pinned local RSA public key before the UI can offer installation. SHA-256 mismatch, malformed JSON, missing
assets, and server failures are errors, not “up to date”. Failed jobs can be
followed by another check.

The updater stages privately next to `/opt/nova` on the same filesystem,
normalizes archive permissions, rejects traversal/links/special entries, and
checks the archive digest/size against the authenticated manifest before publish.
A root-only journal records the old/new directory identities and versions;
interrupted transactions recover the old directory AND version. A boot oneshot
runs before nginx and the update service, and fails closed on unknown state.
This is not a full A/B OS or a browser health watchdog. See the [signed-update
and recovery design](signed-updates-recovery.md) for trust provisioning, the
commit boundary, limits, and administrator recovery.
Live mode loses changes without suitable persistence; Home-only persistence
alone does not preserve `/opt` updates.

## Scope and privilege boundary

This updates **only the interface bundle and its version marker**. It cannot
install new system services, repair an old image's updater, or update Ubuntu
packages, the kernel, Firefox, firmware, or Flatpak apps. Flatpak catalog updates
remain in App Center. Ubuntu security updates need separate administrator
maintenance. NOVA service changes need a separate system/image upgrade.

Root is used only in this dedicated bridge because replacement of root-owned
`/opt/nova` requires it. The unit protects Home, restricts system writes to `/opt`
and `/etc/nova` version metadata, drops capabilities, and uses private tmp/devices.
Every request requires the exact local Host and a custom header; POST requires
the exact local Origin and small JSON body. Cross-origin Fetch-Site values are
refused; no CORS is granted. Only `/status` and fixed `/actions` are implemented.
The PWA explicitly bypasses this endpoint in caches and navigation fallbacks.

This is not administrator password authentication: trusted same-origin scripts
can invoke these intentionally available kiosk actions. It does not defend
against compromised same-origin code or root. RSA/SHA-256 signatures over the release manifest now authenticate its tag,
archive name, digest and size against explicitly provisioned keys. Checksums
alone remain insufficient. **No production public key is currently provisioned
in this branch**, so trusted signed updates require owner key setup before use.
No signing key is downloaded from release metadata or supplied by the browser.

## Deployment and diagnosis

**A hosted website update cannot install this service into an old image.** It
will show “service unavailable” with Retry rather than claim it is definitely a
browser-only deployment. An updated image/system provisioning step must install
the new Python scripts/units, nginx recovery drop-in, trust roots, `/etc/nova`
version marker (with legacy compatibility symlink), updated CLI and frontend, remove
the obsolete sudo grant, run systemd daemon-reload, enable/start the unit, and
validate/reload nginx. No changes are applied to a running user's OS by this
repository editing session. Do not disable the Terminal's NoNewPrivileges to
work around it.

On an image with the new service, an administrator can inspect:

```sh
systemctl status nova-update.service
journalctl -u nova-update.service --no-pager -n 80
nginx -t
curl -H 'Host: 127.0.0.1:8080' -H 'X-Nova-Update: 1' http://127.0.0.1:8080/__update/status
```

These diagnostics do not apply an update. GitHub Releases must actually contain
`nova-app-<tag>.tar.gz`, `.tar.gz.sha256`, `.tar.gz.manifest.json` and
`.tar.gz.manifest.json.sig` assets; an ISO alone is not an
interface update. Network failures, rate limits, and no published releases must
be resolved rather than replaced with simulated success.

## Validation status

Offline Python tests exercise actual temporary web-root swaps, backups, checksum
failures, permissions, rollback, archive rejection, changed-tag refusal, service
serialization, fixed argv/environment, and loopback HTTP origin/Host checks.
Frontend tests exercise service retry, explicit confirmation, restored running
jobs, and failed jobs. Image config assertions protect the new wiring.

Protocol v2 intentionally rejects older unsigned-update bridges.

ISO build/VM boot testing is still deferred at the user's request. Running
systemd mount restrictions, Firefox polling/downloads and a real GitHub-release
update on an image have **not** been validated by these tests. Do not describe
the entire OS update path as production-verified.
