// Copies the web app (no build step needed) into www/ for the iOS app.
import { cpSync, rmSync, mkdirSync } from 'node:fs';

const KEEP = ['index.html', 'privacy.html', 'manifest.webmanifest', 'css', 'js', 'icons'];
rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of KEEP) cpSync(f, `www/${f}`, { recursive: true });
console.log('www/ ready:', KEEP.join(', '));
