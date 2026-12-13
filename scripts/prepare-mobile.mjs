// Stage the companion artwork and, after Android initialization, its native layout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = path.join(root, 'mobile');
const icons = path.join(mobile, 'icons');

fs.mkdirSync(icons, { recursive: true });
fs.copyFileSync(path.join(root, 'src/public/assets/app-icon-512.png'), path.join(icons, 'icon.png'));
fs.copyFileSync(path.join(root, 'launcher/agent-hub.ico'), path.join(icons, 'icon.ico'));
fs.copyFileSync(path.join(root, 'src/public/favicon.svg'), path.join(mobile, 'welcome/mark.svg'));

if (process.argv.includes('--android')) {
  const activity = path.join(mobile, 'gen/android/app/src/main/java/dev/agenthub/mobile/MainActivity.kt');
  if (!fs.existsSync(activity)) throw new Error('Run tauri android init before staging the Android activity.');
  fs.copyFileSync(path.join(mobile, 'android/MainActivity.kt'), activity);
}
