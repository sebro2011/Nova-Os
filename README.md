# Nova-Os

**NOVA OS — Ubuntu-based custom desktop. Beyond Earth. Beyond Limits.**

A lightweight, responsive, local-first desktop environment that runs entirely in a modern browser. Built with React, TypeScript, Vite, Tailwind CSS, Lucide icons, and selectively used Framer Motion. No account, paid API, or backend is required for core features.

> NOVA has two modes: a browser-based desktop (the web app below) and an **Ubuntu 24.04 LTS-based custom Linux image** using that desktop as its fullscreen shell. The [bootable image builder](bootable/README.md) targets x86_64 BIOS/UEFI machines, live USB sessions, and optional disk installation. Normal live use does not install to your internal disk; explicitly choosing the installer **erases the selected disk**. The Ubuntu image configuration still requires a full ISO build and VM/hardware validation.

## Features

- Cinematic, initialization-driven boot and staggered desktop reveal with boot/desktop animation switches, a safe-mode fallback, first-run welcome, optional sound, and reduced-motion support
- Cosmic Dark and bright light modes with Liquid Glass-inspired surfaces, three themes, three accents, built-in/custom wallpapers with previews, adjustable window materials/radius, an optional whole-app **Neon glow** visual layer, and system/NOVA/custom raster cursors
- Desktop icons, validated website shortcuts, app launcher, dock, taskbar, system tray, optional clock, quick settings, notification center, and supported desktop/taskbar context menus
- Multi-window manager with focus, drag, eight-direction resize, reversible left/right snapping, state-preserving minimize, maximize/restore, and close
- **Mobile phone layout:** edge-to-edge app windows, portrait/landscape adaptation, safe-area support, larger touch controls, mobile browser menus, and touch-friendly Files navigation
- Global search across apps, website shortcuts, virtual files, notes, events, and settings (`Ctrl + K`), with direct record/section/URL opening
- Installable production app shell with manifest icons, offline static-asset caching, and a user-controlled update prompt
- **Files:** virtual folders and plain-text files, rename, safe Trash/restore, permanent-delete confirmation, text import, and download; plus image-only **On this device** personal folders with explicit access, real disk create/rename/upload/download, version-checked text editing, and separate NOVA Disk Trash/Restore
- **NOVA Browser:** up to eight session tabs, persistent bookmarks, HTTP/HTTPS navigation, search, back/forward, stop/reload, clearable local history, supported fullscreen, sandboxed frames, an official privacy-enhanced YouTube player, offline/stopped pages, and honest external-only handling for known framing restrictions
- **Terminal:** a restricted custom command interpreter—not a system shell
- **Notes:** local notes with debounced autosave
- **Calculator:** keyboard-friendly arithmetic using a dedicated parser, with no `eval`
- **Calendar:** six-week month view and local event management
- **Media Player:** local audio/video playback with a session-only queue
- **App Center:** Discover, NOVA Apps, Installed, Library, Add Website, and image-only **Linux Apps** sections; non-destructive built-in removal/restore, dock pins, search/categories/status, and validated website name/URL/icon/desktop management without executable installation
- **Task Manager:** real running/active/minimized NOVA windows with focus, restore, minimize, and guarded close actions; no fabricated CPU/RAM/GPU telemetry
- **Settings:** startup (boot animation, desktop animation, boot animation preview, startup sound), light/dark mode, themes, **Neon glow** visual style (on by default, switchable in Appearance → Visual style), custom locally stored wallpapers, window glass/transparency/radius, desktop labels/icons/layout, taskbar clock/size/material/position, cursors, high contrast, reduced motion, compact controls, opaque performance mode, browser storage estimates, and data controls
- Validated JSON backup import with preview/confirmation and full JSON export, including optional version 1 website shortcuts
- Keyboard shortcuts, Help Center, responsive layouts, reduced-motion support, and storage error states

### Daily-use readiness and installed accounts

This is not yet a daily-use-certified replacement for Windows/macOS. The
installer now collects a daily login passphrase and separate administrator
before erasure, and disables its installed-system autologin. The Terminal bridge
has protocol-v2 request/session validation and bounded command execution.
See the [readiness matrix, account flow, security contract and release blockers](docs/daily-use-readiness.md).
Quick Settings power/Wi-Fi now uses a separate unprivileged local-session
bridge instead of Terminal sudo; see [scope and limitations](docs/desktop-controls.md).
A disposable-disk installer attempt reached the installer but stopped on image
packaging defects before installation completed; installed login/reboot/persistence
and hardware checks remain unverified. See the [current readiness status](docs/daily-use-readiness.md).

### Interface Update Manager (Ubuntu image only)

Settings → Updates uses a dedicated fixed-action service, not Terminal sudo.
It verifies signed release manifests using pinned image public keys, tracks
background jobs and recovers interrupted interface/version swaps. **Production
trust keys/signing secrets still need owner provisioning**; see [signed updates
and recovery](docs/signed-updates-recovery.md). It updates only the NOVA interface,
not Ubuntu packages or system services. Old images need service provisioning,
not just a web-bundle update. See [repair details and diagnosis](docs/interface-updates.md).

### Real personal files (Ubuntu image only)

Files → **On this device** connects Documents, Downloads, Desktop, Pictures,
Music, and Videos through an unprivileged scoped service, including in Firefox.
It does not expose system/private configuration folders or USB volumes. Real
files are separate from IndexedDB virtual files and browser-picked folders; they
are not included in NOVA's JSON backup. See [scope, security, limits, and deferred
image checks](docs/real-files.md). ISO/boot/systemd sandbox validation remains
pending; actual temp-filesystem and local HTTP tests are not a substitute for it.

### Native Linux apps (Ubuntu image only)

App Center → **Linux Apps** adds a curated user-level Flatpak catalog (VLC, GIMP,
Inkscape, LibreOffice), explicit install/remove confirmations, installed versions,
background job output, and native-window launch requests. Manual catalog app
updates and opt-in daily checks/updates are available through the same user-level
bridge; automatic mode defaults to Off. It requires the updated
Ubuntu image and its graphical session bridge; the browser-only version explains
that it cannot install system software. There is no root/sudo package access,
arbitrary `.deb` support, or native window/dock embedding in this first version.
See [architecture, security model, and deferred runtime checks](docs/native-linux-apps.md).
ISO/VM work remains deferred; native installation/launch/update has not been verified in
a built Ubuntu image yet.

## Tech stack

| Area | Choice |
| --- | --- |
| UI | React 18, TypeScript, Vite 8 |
| Styling | Tailwind CSS 3, custom CSS design tokens |
| Icons | Lucide React |
| Motion | Framer Motion, limited to shell/windows/overlays |
| Structured data | Native IndexedDB (`nova-web-os`) |
| Preferences | LocalStorage (`nova.preferences.v1`) |
| Tests | Vitest, jsdom, Testing Library setup |
| Linting | ESLint (flat config), typescript-eslint, react-hooks plugin |
| Deployment | Static Vite output on Vercel |

## Local setup

### Requirements

- Node.js 22.12 or newer (current Node 22 LTS recommended)
- npm 10 or newer
- A current Chrome, Edge, Firefox, Safari, or similar modern browser on desktop or mobile

### Install and run

```bash
git clone https://github.com/sebro2011/Nova-Os.git
cd Nova-Os
npm ci
npm run dev
```

Vite listens on `0.0.0.0:5173`. Open the local URL printed by Vite. Do not commit `.env` files; NOVA core features do not require environment variables or secrets.

### Production build

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run preview
```

The deployable static site is generated in `dist/`.

## Project structure

```text
Nova-Os/
├── docs/                   # Architecture and compatibility audits
├── public/
│   ├── icons/                # PNG, maskable, and Apple touch icons
│   ├── favicon.svg
│   ├── manifest.webmanifest
│   └── sw.js                 # Production app-shell/static-asset worker
├── src/
│   ├── apps/                 # Lazy-loaded app windows and app registry
│   │   ├── FilesApp.tsx
│   │   ├── BrowserApp.tsx
│   │   ├── TerminalApp.tsx
│   │   ├── NotesApp.tsx
│   │   ├── CalculatorApp.tsx
│   │   ├── CalendarApp.tsx
│   │   ├── MediaApp.tsx
│   │   ├── SettingsApp.tsx
│   │   ├── AppCenterApp.tsx
│   │   ├── TaskManagerApp.tsx
│   │   └── HelpApp.tsx
│   ├── components/           # Boot screen/visuals, shell, windows, dock, menus, search
│   ├── context/              # Preferences, notifications, launching, window controls
│   ├── hooks/                # Window-manager state and viewport fitting
│   ├── lib/                  # IndexedDB, validation, parsers, utilities, tests
│   ├── test/                 # Vitest setup
│   ├── App.tsx               # Recovery error boundary
│   ├── index.css             # Design system and responsive/reduced-motion rules
│   ├── main.tsx              # Application entry point
│   └── types.ts              # Shared data and window contracts
├── index.html
├── eslint.config.js
├── package.json
├── tailwind.config.js
├── tsconfig*.json
├── vite.config.ts
└── vercel.json
```

## Browser compatibility

NOVA Browser respects destination security policies rather than proxying around them. Its **Site compatibility & privacy** panel explains iframe restrictions, `X-Frame-Options`, CSP `frame-ancestors`, CORS, authentication, and browser API boundaries. Stop, offline, and known external-only pages preserve the current address and NOVA tab context. Fullscreen is attempted only through the supported browser API.

The detailed audit, optional Chromium-desktop security evaluation, and site-check record are in [`docs/browser-architecture.md`](docs/browser-architecture.md). An Electron/desktop runtime is **not** part of the current application and would require a separate approved architecture and migration plan.

## Phone and touch use

- Below 768 px—and on coarse-pointer phones in short landscape orientation—apps use the full workspace instead of floating desktop windows. Rotation and media-query changes are handled without resetting app state.
- Tap a desktop icon once to open it. In Files, tap an item once to select it and tap it again to open it; mobile Places navigation keeps Home, All files, and Trash accessible.
- Use an app's minimize control to return to the desktop. The phone dock prioritizes running apps and shows up to four alongside the launcher; every app remains available through the launcher.
- NOVA Browser uses a compact address/toolbar layout. Its **More** menu retains Home, Bookmarks, and **Open in a new browser tab** actions on narrow screens.
- Safe-area insets protect controls from notches and home indicators. Dynamic viewport units, scrollable overlays, 44 px coarse-pointer controls, and 16 px phone form fields improve keyboard and touch usability.
- Desktop-sized screens retain the original movable, resizable, multi-window interface.

Mobile browser chrome and virtual keyboards still reduce the available workspace. Add-to-home-screen and standalone installation behavior are controlled by the host browser; NOVA does not include a native mobile package. The production service worker is registered only for production builds, not the development server.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl + K` | Toggle global search |
| `Ctrl + Alt + T` | Open restricted Terminal |
| `Ctrl + Shift + Escape` | Open Task Manager |
| `Shift + F10` / Context Menu key | Open supported actions from the desktop workspace or taskbar controls |
| `Alt + M` | Minimize active window |
| `Alt + W` | Close active window |
| `Alt + Arrow keys` | Move a focused desktop window |
| `Alt + Shift + Arrow keys` | Resize a focused desktop window |
| `Arrow keys` in Browser tabs | Switch NOVA Browser tabs |
| `F1` | Open Help Center |
| `Escape` | Close menus and overlays |
| `Enter` | Open a focused desktop item or search result |

The browser or Windows may reserve some key combinations. Calculator also accepts numbers, arithmetic operators, Enter, Backspace, and Escape while focused. Global search supports Arrow keys plus Home/End and keeps the active result visible.

On desktop-sized screens, the title-bar snap control tiles a window to either half of the workspace. Choosing the active side again—or choosing **Restore floating layout**—restores its prior geometry; manually moving or resizing returns it to floating mode. Snapping is hidden for edge-to-edge phone windows.

## Data model and backups

IndexedDB contains these object stores:

- `files`: virtual file/folder records and Trash metadata
- `notes`: note title/content/timestamps
- `events`: local calendar events
- `history`: addresses explicitly submitted in NOVA Browser
- `bookmarks`: persistent NOVA Browser bookmarks
- `websites`: validated website names, HTTP/HTTPS URLs, optional raster icons, and desktop visibility
- `wallpapers`: user-uploaded PNG, JPEG, and WebP image blobs
- `meta`: database initialization metadata

Preferences are stored separately in LocalStorage. Media Player uses temporary object URLs; its queue is **not persisted**. Browser history is pruned to the newest 450 entries when it grows beyond 500, and can also be cleared explicitly.

Use **Settings → Data → Export backup** regularly. Backups are unencrypted JSON and may contain personal notes, events, file contents, browsing addresses, bookmarks, and website shortcuts/icons. Export and import share a 64 MB safety limit. Import validates the complete schema and relationships, migrates legacy root-only backups by adding Home, reconstructs plain objects, shows a preview, and requires confirmation before replacing covered data. Website shortcuts are an optional version 1 field: older backups without it preserve current shortcuts, while newer backups explicitly replace them. Custom wallpaper image blobs are **not** included in JSON backups and remain on the current browser origin.

## Installability and offline behavior

The production build includes a web app manifest, 192/512 px PNG icons, a maskable icon, an Apple touch icon, and `public/sw.js`. After a successful online production load, the worker caches the app shell and same-origin static assets requested by NOVA. Navigation uses the network first and falls back to the cached shell offline.

- Lazy app chunks are available offline only after they have been loaded and cached once.
- External websites, YouTube, and other cross-origin content are not cached or made offline.
- IndexedDB records and localStorage preferences remain in their normal browser stores; the worker does not copy them into Cache Storage.
- A waiting worker is activated only after the user chooses **Update and reload**. Updating does not intentionally clear user data.
- Service-worker registration is disabled during Vite development. Test offline behavior with `npm run build` followed by `npm run preview` in a service-worker-capable browser.

## Bootable live image (USB / ISO)

The [`bootable/`](bootable/README.md) pipeline is configured to build `nova-os-live.iso`, a custom **Ubuntu 24.04 LTS (Noble)** live system with the NOVA desktop. It uses Ubuntu's maintained `linux-generic` kernel and firmware, systemd, NetworkManager, PipeWire, X.Org/Openbox, nginx on loopback, and Mozilla's signed native Firefox `.deb` in kiosk mode (not Ubuntu's Snap transition package). GRUB targets BIOS and UEFI; Secure Boot is not supported. NOVA branding is recorded in `/etc/os-release` while preserving Ubuntu compatibility metadata. The existing explicit disk installer, local bash agent, interface updater, and optional `/home` persistence remain available. This is a focused NOVA appliance, not a GNOME/Ubuntu Desktop image; the browser-only deployment remains a web app. See the bootable guide for build status, migration, and VM acceptance tests.

- **Build it yourself** on an Ubuntu 24.04 host: `sudo bootable/build-iso.sh` (see [`bootable/README.md`](bootable/README.md) for requirements, flashing with `dd`/Rufus/balenaEtcher, Secure Boot caveats, and persistence setup).
- **Or let CI build it**: the `Build NOVA OS Live ISO` GitHub Actions workflow (`.github/workflows/build-live-iso.yml`) builds and verifies the image on every manual run and publishes `nova-os-live.iso` plus a SHA-256 checksum as a release asset for tags matching `nova-os-v*`.

NOVA inside the live image keeps the same security model as the web build; the image itself is an appliance, not a general-purpose OS. x86_64 only.

## Security model

- No `eval`, `Function` constructor, arbitrary JavaScript execution, or shell execution
- Terminal commands are handled by a fixed whitelist; shell-looking text is inert
- Calculator uses a recursive-descent arithmetic parser
- Browser navigation permits only HTTP/HTTPS and rejects embedded credentials
- Imported notes/files are rendered as text, never as injected HTML
- Backup imports validate types, lengths, IDs, dates, URLs, folder relationships, and collection limits
- Virtual Files cannot browse or modify the Windows file system; users must explicitly choose local text/media/wallpaper files
- Wallpaper uploads accept only decodable PNG, JPEG, or WebP images up to 10 MB and 40 megapixels; SVG and animated GIF files are rejected
- Website shortcuts require HTTP/HTTPS URLs without credentials; custom website icons and cursors accept only bounded PNG/WebP raster data, never SVG or remote icon tracking
- Vercel headers include CSP, `nosniff`, frame restrictions, referrer policy, and a restrictive permissions policy
- Task Manager uses real NOVA window state and omits unsupported hardware/process telemetry. Online status and logical core count are explicitly browser-reported

No application is automatically secure against malicious browser extensions, a compromised browser/device, or unsafe content opened on external sites. Do not store secrets in NOVA or its backups.

## Performance and accessibility

- App windows are lazy-loaded into separate chunks
- Static CSS wallpapers avoid continuous canvas/WebGL work
- Framer Motion is limited to short shell, boot logo, progress and crossfade transitions; particles and desktop reveal use GPU-friendly CSS transforms/opacity with no canvas or RAF loop
- Boot progress follows real work (IndexedDB, shortcuts, wallpaper, first paint) with a 3.5 s watchdog; refresh/returning sessions skip the boot layer so it never covers running apps
- Performance mode uses opaque shell/window surfaces and disables backdrop blur
- Individual desktop windows are memoized so drag/resize updates do not re-render unrelated apps; live window subscriptions are isolated to Task Manager and global search defers expensive filtering
- Boot, desktop reveal, and shell motion respect both the operating system preference and NOVA settings; disabled animations enter the desktop with no loading wait; optional startup sound is gesture-gated and off by default
- Neon glow is a CSS-only layer driven by `data-neon` and shared design tokens; it adds no dependencies, network requests or timers, and is disabled under performance mode / high contrast / reduced motion
- Context menus, media object URLs, animation timers, and global event listeners have explicit cleanup
- Optional high contrast strengthens text, borders, focus indicators, and surface opacity; its sanitized preference remains compatible with version 1 backups
- Semantic controls, visible focus indicators, labels, keyboard navigation, and status announcements are included
- Responsive layouts adapt windows, navigation, app sidebars, and dialogs for smaller screens
- Phone windows remove unnecessary drag/resize gestures and backdrop blur; the dock, desktop icons, panels, and browser controls use touch-specific layouts
- The browser theme-color metadata follows NOVA's light/dark preference for a more consistent mobile browser frame

For the target Windows 10 PC (Intel Core i5-3330, 8 GB RAM, GTX 960 2 GB), use a current hardware-accelerated browser and enable **Performance mode** if transparency feels expensive. Actual performance depends on browser version, extensions, open tabs, and the number/size of open windows and media files.

## Verification

Executed for the current implementation. The original module audit, file map, review evidence, and deployment checklist are in [`docs/major-upgrade-review.md`](docs/major-upgrade-review.md); the boot/desktop animation audit and design are in [`docs/boot-and-desktop-animation.md`](docs/boot-and-desktop-animation.md):

- `npm run typecheck` — passed
- `npm run lint` — passed (0 errors; `react-hooks/exhaustive-deps` warnings remain tracked as warnings)
- `npm test` — **61 test files, 226 tests passed** (including the new boot/desktop lifecycle, real initialization/watchdog, preference migration, wallpaper cache, neon visual-style toggle and preview tests, plus startup/reduced-motion behavior, reversible window snapping, minimized-app state preservation, real Task Manager states/actions, accessible context menus and search, notification clock preferences, Browser stop/reload and website launch intents, external navigation, fullscreen/offline handling, embedding policies, Notes autosave races, Files close guards, IndexedDB v3 website persistence and legacy restore preservation, modal focus, Dock limits, App Center management, Media object URLs, YouTube adaptation, responsive windows, website validation, and version 1 backup compatibility, plus spreadsheet formula remapping on column insert/delete/quoted rename, preference-driven registry sync, Dock running-app slot eviction, AppErrorBoundary recovery, Taskbar/StartMenu interactions, image helpers, website-shortcut cache copies, and `formatBytes`)
- `npm run build` — passed; static output generated. Vite still reports the pre-existing large lazy Writer/PDF chunks (unrelated to startup)
- `npm run test:pwa` — manifest, real PNG dimensions, maskable assets, worker boundaries (cache version `v2`), update-cache headers, and production artifacts validated
- Production preview HTTP smoke — app, SPA fallback, manifest, worker, and icons returned 200; `node --check public/sw.js` passed; boot and reveal CSS are present in the production bundle
- `git diff --check` — passed
- `npm audit --audit-level=high` — 0 vulnerabilities after `npm audit fix` (dompurify 3.5.1, ws 8.23.1 in the lockfile)
- Source scan — the upgrade added no network requests, tracking, `eval`, `Function` constructor, or shell-execution APIs; pre-existing `innerHTML` use remains confined to the sanitized Writer import/print paths

These results describe the checks actually run in the implementation environment, not a guarantee for every browser or device. Run the commands again after changes. No local browser executable was available for this implementation pass, so real-browser visual, screen-reader, install prompt, and offline-device behavior were not claimed as tested.

## Known limitations

- Browser storage is origin-specific and can be cleared by site-data controls, private browsing behavior, browser policy, or storage pressure. Persistent-storage requests are browser-decided and do not replace backups.
- NOVA Browser is an interface inside the host browser, not a separate engine, VPN, or proxy. Many websites refuse framed embedding through `X-Frame-Options` or CSP. Google Search, GitHub, and non-video YouTube pages use dedicated external-only screens instead of rendering their blocked frames; use **Open externally** to continue in a normal browser tab. Other sites may also require external opening. An iframe load event is not treated as proof that cross-origin content rendered successfully.
- Supported YouTube watch, Shorts, live, and `youtu.be` links load through the official `youtube-nocookie.com` embed player. The original address remains in the address bar, local history/bookmarks, and **Open externally**. Individual videos may still disable embedding, require sign-in or age verification, or be unavailable in the current region.
- Cross-origin browser rules prevent NOVA from reliably tracking navigation that occurs inside a framed site. Back/forward primarily covers addresses submitted through NOVA. Browser tabs are session-only and are not restored after a reload.
- Custom wallpaper images are stored only in IndexedDB and are not included in JSON backups.
- External pages have their own cookies, permissions, network requests, and privacy policies.
- Media codec support depends on the browser. Media playlists last only for the current session and individual selections are limited to 500 MB.
- The terminal is intentionally simulated and restricted; it cannot run CMD, PowerShell, Bash, packages, or user code.
- Task Manager sees only NOVA windows in the current session. It cannot report per-app/full-system CPU, RAM, GPU, native processes, or other browser tabs; guarded apps may prevent closing while unsaved changes exist.
- Notifications are session-only; there is no push service, cloud sync, account system, or multi-device synchronization.
- NOVA is not a native Android/iOS package. Installation and standalone behavior vary by browser. Offline support covers the cached app shell and previously loaded same-origin app assets, not arbitrary external websites or never-loaded lazy chunks.
- One window instance per built-in app is currently used; multiple different apps can be arranged simultaneously.
- Office Writer/Spreadsheet/Presentation documents autosave on a short debounce plus beforeunload; a tab closed within that window can lose the last keystrokes. A close-time confirmation while a save is still pending is planned.
- The interface is English-only; no internationalization framework or translation files are included yet.

## Deploy to Vercel

The included `vercel.json` configures the Vite build, SPA fallback, and security headers.

### Vercel dashboard

1. Push this branch/repository to GitHub.
2. In Vercel, choose **Add New → Project** and import `sebro2011/Nova-Os`.
3. Vercel should detect **Vite**. Confirm:
   - Install command: `npm ci`
   - Build command: `npm run build`
   - Output directory: `dist`
4. No environment variables are required.
5. Deploy and test the production URL, including reloads and backup export/import.

### Vercel CLI (optional)

Use your own authenticated Vercel CLI session; never place tokens in source control.

```bash
npx vercel
npx vercel --prod
```

Using Vercel is optional and external to the core app. A production deployment creates a different storage origin from local development, so browser data does not automatically transfer—export a backup first and import it on the deployed origin if desired.
