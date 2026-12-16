// SPDX-License-Identifier: MIT OR Apache-2.0
// Packs the Windows editor as an MSIX for the Microsoft Store: the program, the logos and
// src-tauri/msix/AppxManifest.xml with its {{...}} values filled in. The package is left unsigned:
// the Store signs it when the submission is certified. Windows only (needs the Windows SDK's makeappx).
//
//   node .github/scripts/msix.mjs <version> <rigby2d.exe> <out.msix>
//
// The identity comes from Partner Center (Product management > Product identity), through the
// repository variables MSIX_IDENTITY_NAME, MSIX_PUBLISHER and MSIX_PUBLISHER_DISPLAY_NAME.

import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [version, exe, out] = process.argv.slice(2);
if (!version || !exe || !out) throw new Error('usage: msix.mjs <version> <rigby2d.exe> <out.msix>');

const env = (name) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set (Partner Center > Product identity)`);
  return v;
};
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Store versions have four parts and the last must be 0: 0.7.0 -> 0.7.0.0. A prerelease suffix
// (0.7.0-rc.1) is dropped, so a Store build is always a plain release number.
const parts = version.split('-')[0].split('.').map(Number);
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 65535)) throw new Error(`Bad version ${version}`);
const msixVersion = [...parts, 0].join('.');

/** makeappx.exe from the newest Windows SDK installed. */
function makeappx() {
  const bin = 'C:/Program Files (x86)/Windows Kits/10/bin';
  const sdks = existsSync(bin) ? readdirSync(bin).filter((d) => /^10\./.test(d)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  for (const sdk of sdks.reverse()) {
    const tool = join(bin, sdk, 'x64', 'makeappx.exe');
    if (existsSync(tool)) return tool;
  }
  throw new Error('makeappx.exe not found: install the Windows SDK');
}

const root = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const template = join(root, 'src-tauri/msix');
const stage = resolve(out + '.stage');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
copyFileSync(exe, join(stage, 'Rigby2D.exe'));
cpSync(join(template, 'Assets'), join(stage, 'Assets'), { recursive: true });
const manifest = readFileSync(join(template, 'AppxManifest.xml'), 'utf8')
  .replace('{{IDENTITY_NAME}}', xml(env('MSIX_IDENTITY_NAME')))
  .replace('{{PUBLISHER}}', xml(env('MSIX_PUBLISHER')))
  .replace('{{PUBLISHER_DISPLAY_NAME}}', xml(env('MSIX_PUBLISHER_DISPLAY_NAME')))
  .replace('{{VERSION}}', msixVersion);
if (manifest.includes('{{')) throw new Error('AppxManifest.xml has a value left unfilled');
writeFileSync(join(stage, 'AppxManifest.xml'), manifest);

mkdirSync(dirname(resolve(out)), { recursive: true });
execFileSync(makeappx(), ['pack', '/o', '/d', stage, '/p', resolve(out)], { stdio: 'inherit' });
rmSync(stage, { recursive: true, force: true });
console.log(`MSIX ${msixVersion}: ${out}`);
