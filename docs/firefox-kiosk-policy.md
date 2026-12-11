# Firefox first-run policy for the NOVA kiosk

The original v2.0.0 ISO reaches Firefox but its Terms of Use welcome blocks the
NOVA desktop in both BIOS and UEFI QEMU tests. `OverrideFirstRunPage: ""` alone
does not suppress the newer separate Terms of Use prompt.

The managed image policy now adds:

```json
{
  "SkipTermsOfUse": true,
  "UserMessaging": { "SkipOnboarding": true }
}
```

These are Mozilla's documented enterprise policies, not fake profile consent
files, click automation or sandbox bypasses. `SkipTermsOfUse` is supported from
Firefox 138 / ESR 140. Existing telemetry/studies disabling and the empty
first-run/post-update URLs remain. Firefox still runs as the unprivileged kiosk
user, and the content sandbox is unchanged. The build checks the installed policy
again after package installation so a replaced/missing policy fails the build.

**Distribution/terms responsibility:** Mozilla documents `SkipTermsOfUse` as a
representation that the deploying administrator accepts, and is authorized to
accept, Firefox's Terms of Use on behalf of people given access to that browser.
Image distributors must review the current terms/privacy notice and their authority
before distributing this managed kiosk policy; the policy does not remove those
terms or make NOVA a Mozilla-endorsed product. The test build is not a new public
release and does not replace v2.0.0 assets.

References (read via the GitHub API):

- https://github.com/mozilla/policy-templates/blob/master/docs/index.md#skiptermsofuse
- https://github.com/mozilla/policy-templates/blob/master/docs/index.md#usermessaging
- https://github.com/mozilla-firefox/firefox/blob/main/browser/components/enterprisepolicies/Policies.sys.mjs

## Validate

Run `bash bootable/tests/test-image-config.sh` and the Python test suite for
source checks. For actual behavior, dispatch a fresh build plus boot test:

```sh
gh workflow run build-live-iso.yml --ref arena/ef0ac968-nova-os \
  -f test_after_build=true
```

Leave `source_ref` and `upload_release` empty. The build checks out the selected
workflow commit, records the exact source SHA and ISO digest in `image-source.json`,
uploads `nova-os-live-iso`, then boots that same artifact in BIOS and UEFI. Each VM
independently checks the build job's SHA256 output before booting. No release assets
are uploaded, and specifying `upload_release` in this mode fails before building.
The unchanged boot test still requires two consecutive desktop OCR captures; it
does not dismiss Firefox dialogs or relax the desktop-readiness condition.

## Gated release attachment

For an explicitly authorized release, create an existing **draft** with a full
40-character commit SHA as its target, then dispatch the workflow with
`test_after_build=true`, `source_ref=<that-SHA>` and
`publish_tested_release=<draft-tag>`. Leave `upload_release` empty. Only after
both BIOS and UEFI jobs pass does a separate publication job download the same
run's ISO, rehash it, compare its provenance to the exact draft target and build
job digest, and attach its ISO/checksum/manifest/provenance without clobbering any
assets. The draft is not automatically made public; notes and evidence must be
reviewed before explicitly publishing it. Ordinary test-only dispatches still
publish nothing, and the existing signed updater gate is unchanged.

## Observed fixed-image result

Run: https://github.com/sebro2011/Nova-Os/actions/runs/48738117113 (attempt 2,
final conclusion **success**).

- Image/workflow source: `848268455548a17dcc84c5e8a65a3ac2df156934`.
- Image SHA256: `491f9ab13ad4a9594293b7592ef761819217375777b564669abb5bef4e41a0e2`.
- **BIOS: PASS**, KVM, desktop detected in the 60-second and 90-second frames.
- **UEFI: PASS**, KVM/unsigned OVMF, desktop detected in the 60-second and
  90-second frames.
- Both final OCR pairs include Desktop, NOVA, Files, Notes and Terminal; no welcome
  dialog was clicked or dismissed by the test. The acceptance predicate is unchanged.
- Source checks, frontend verification and production build passed in the build job.
  The local Python suite passed 103 tests; image configuration and diff checks passed.
- `nova-os-live-iso` contains the new experimental ISO, checksum, package manifest
  and `image-source.json`. `nova-boot-bios-48738117113` and
  `nova-boot-uefi-48738117113` contain screenshots (including `desktop.png`), OCR
  and results. Download these from the run's Artifacts section.
- UEFI initially failed **before boot** during package/tool installation (apt exit
  100). Rerunning failed jobs succeeded with the **same existing ISO artifact**;
  the image was not rebuilt or altered for the retry.
- An earlier run, https://github.com/sebro2011/Nova-Os/actions/runs/48737078242,
  built an ISO but failed writing metadata to a sudo-created output directory,
  so it did not run boot tests. The workflow now creates `out` as the runner user
  before privileged image assembly and preserves a built image artifact even if a
  later metadata step fails.

The result/OCR was read through GitHub check annotations. Artifact download hosts
remain unavailable from the sandbox: no local full-image rehash or visual screenshot
inspection is claimed. Both VM jobs independently verified the exact image digest.

**Public v2.0.0 is unchanged and still contains the older, blocked ISO.** This
section records an earlier test artifact. The fix/workflows were subsequently
merged via PRs #30/#31 and published in the unsigned experimental
[v2.0.1 prerelease](https://github.com/sebro2011/Nova-Os/releases/tag/v2.0.1).
Its exact merged source `92db407017ef57561ecc03acf5227c810e9aeee5` passed
BIOS (30/60s) and UEFI (60/90s) live-desktop checks in
[run 48744207488](https://github.com/sebro2011/Nova-Os/actions/runs/48744207488),
with ISO SHA256 `e8abf290c19b025b084206943cfe82f7d874d47ddf820bb1965fd1e3cfcff031`.
No production signing key was added and no signed updater bundle was published.

Artifacts expire after 14 days. Boot tests remain graphical smoke tests, not
installer, service/API, Secure Boot, hardware or daily-use certification.
