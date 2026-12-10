import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.start_url, '/');
assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'));
assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));

for (const icon of manifest.icons) {
  const path = `public${icon.src}`;
  const png = readFileSync(path);
  assert.equal(png.subarray(1, 4).toString(), 'PNG', `${path} must be a real PNG`);
  const [expectedWidth, expectedHeight] = icon.sizes.split('x').map(Number);
  assert.equal(png.readUInt32BE(16), expectedWidth, `${path} width`);
  assert.equal(png.readUInt32BE(20), expectedHeight, `${path} height`);
}

const worker = readFileSync('public/sw.js', 'utf8');
assert.match(worker, /SKIP_WAITING/);
assert.match(worker, /request\.mode === 'navigate'/);
assert.match(worker, /url\.origin !== self\.location\.origin/);
assert.doesNotMatch(worker, /indexedDB|localStorage/);
for (const prefix of ['/__files/', '/__native/', '/__agent/', '/__update/', '/__desktop/']) {
  assert.ok(worker.includes(`'${prefix}'`), `Private endpoint ${prefix} must be excluded from caches`);
}
assert.ok(worker.indexOf("url.pathname.startsWith(prefix)") < worker.indexOf("request.mode === 'navigate'"), 'Private APIs must bypass navigation fallback too');
// Cache names must be versioned so an updated worker never inherits stale caches,
// and every manifest/HTML-referenced public asset must be part of the shell list.
assert.match(worker, /const CACHE_VERSION = 'v\d+'/);
assert.match(worker, /nova-shell-\$\{CACHE_VERSION\}/);
assert.match(worker, /nova-static-\$\{CACHE_VERSION\}/);
for (const asset of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png', '/manifest.webmanifest']) {
  assert.ok(worker.includes(`'${asset}'`), `sw.js shell list must prefetch ${asset}`);
}
const html = readFileSync('index.html', 'utf8');
assert.match(html, /rel="manifest"/);
assert.match(html, /apple-touch-icon/);
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const workerHeaders = vercel.headers.find((entry) => entry.source === '/sw.js')?.headers ?? [];
assert.ok(workerHeaders.some((header) => header.key === 'Cache-Control' && header.value.includes('must-revalidate')));

if (existsSync('dist')) {
  for (const file of ['sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']) {
    assert.ok(existsSync(`dist/${file}`), `Production output is missing ${file}`);
  }
}
console.log('PWA manifest, icons, worker boundaries, and production artifacts validated.');
