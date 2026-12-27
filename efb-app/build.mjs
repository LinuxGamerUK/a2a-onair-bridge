// Build the EFB app bundle: src/OnAirLoadsheetApp.js -> dist/OnAirLoadsheetApp.js
// Uses esbuild with @microsoft/msfs-sdk aliased to the sim's global `msfssdk`
// (same trick as the SDK's "global-externals" build: module.exports = msfssdk).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, 'dist');
fs.mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [path.join(here, 'src', 'OnAirLoadsheetApp.js')],
  outfile: path.join(dist, 'OnAirLoadsheetApp.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2019'],
  minify: false,
  keepNames: true,
  legalComments: 'none',
  alias: {
    '@microsoft/msfs-sdk': path.join(here, 'src', 'msfs-sdk-shim.js'),
  },
  logLevel: 'info',
});

fs.copyFileSync(path.join(here, 'OnAirLoadsheetApp.css'), path.join(dist, 'OnAirLoadsheetApp.css'));
fs.mkdirSync(path.join(dist, 'Assets'), { recursive: true });
fs.copyFileSync(path.join(here, 'assets', 'app-icon.svg'), path.join(dist, 'Assets', 'app-icon.svg'));
console.log('dist ready:', fs.readdirSync(dist).join(', '));
