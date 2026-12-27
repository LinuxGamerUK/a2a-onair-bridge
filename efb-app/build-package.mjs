// Assemble the drop-in MSFS 2024 Community package for the EFB app.
//   dist-package/onair-loadsheet-efb/
//     manifest.json
//     layout.json                (every file with byte size + Windows FILETIME date)
//     ContentInfo/onair-loadsheet-efb/Thumbnail.jpg
//     html_ui/efb_ui/efb_apps/OnAirLoadsheetApp/
//       OnAirLoadsheetApp.js
//       OnAirLoadsheetApp.css
//       Assets/app-icon.svg
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = 'onair-loadsheet-efb';
const APP = 'OnAirLoadsheetApp';
const out = path.join(here, 'dist-package', PKG);
fs.rmSync(path.join(here, 'dist-package'), { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

function put(rel, content) {
  const dest = path.join(out, ...rel.split('/'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}

// app files
const dist = path.join(here, 'dist');
const appDir = `html_ui/efb_ui/efb_apps/${APP}`;
put(`${appDir}/${APP}.js`, fs.readFileSync(path.join(dist, `${APP}.js`)));
put(`${appDir}/${APP}.css`, fs.readFileSync(path.join(dist, `${APP}.css`)));
put(`${appDir}/Assets/app-icon.svg`, fs.readFileSync(path.join(dist, 'Assets', 'app-icon.svg')));

// optional content-info thumbnail
const thumb = path.join(here, 'assets', 'Thumbnail.jpg');
if (fs.existsSync(thumb)) put(`ContentInfo/${PKG}/Thumbnail.jpg`, fs.readFileSync(thumb));

// manifest
const manifest = {
  dependencies: [],
  content_type: 'MISC',
  title: 'OnAir Comanche Loadsheet',
  manufacturer: '',
  creator: 'LinuxGamerUK',
  package_version: '0.1.0',
  minimum_game_version: '1.9.37',
  minimum_compatibility_version: '9.35.0.265',
  export_type: 'Community',
  builder: 'Microsoft Flight Simulator 2024',
  package_order_hint: 'UI_PATCH',
  release_notes: { neutral: { LastUpdate: '', OlderHistory: '' } },
  total_package_size: '0',
};

// layout: all files (besides manifest/layout), size + FILETIME
function walk(dir, base = '') {
  let res = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) res = res.concat(walk(abs, rel));
    else res.push({ rel, abs });
  }
  return res;
}
const files = walk(out).sort((a, b) => a.rel.localeCompare(b.rel));
const FIXED_MS = Date.UTC(2026, 11, 27); // deterministic layout date (reproducible package builds)
const filetime = (ms) => String((ms + 11644473600000) * 10000);
const content = files.map(({ rel, abs }) => {
  const st = fs.statSync(abs);
  return { path: rel, size: st.size, date: Number(filetime(FIXED_MS)) };
});
// manifest + layout themselves go into the layout too (as do existing packages' convention of listing content only; the loader needs sizes of all content files)
put('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
const layout = { content };
put('layout.json', JSON.stringify(layout, null, 2) + '\n');

// total size includes manifest + layout + content
let total = 0;
for (const { abs } of walk(out)) total += fs.statSync(abs).size;
manifest.total_package_size = String(total);
put('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('package ready:', out);
for (const { rel, abs } of walk(out)) console.log(' ', String(fs.statSync(abs).size).padStart(8), rel);
console.log('total_package_size', total);
