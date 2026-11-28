// Extracts the three base64 @font-face fonts from the reference mock into public/fonts/.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const mock = readFileSync(new URL('../../../docs/reference/guest-reservation-page-mock.html', import.meta.url), 'utf8');
const out = new URL('../public/fonts/', import.meta.url);
mkdirSync(out, { recursive: true });
const faces = [...mock.matchAll(/@font-face\s*\{[^}]*?url\(data:font\/\w+;base64,([A-Za-z0-9+/=]+)\)/g)];
const names = ['NeueHaasDisplay-400.ttf', 'NeueHaasDisplay-500.ttf', 'MonumentGroteskMono-400.woff2'];
if (faces.length !== names.length) throw new Error(`expected ${names.length} @font-face, found ${faces.length}`);
faces.forEach((m, i) => {
  const buf = Buffer.from(m[1]!, 'base64');
  writeFileSync(new URL(names[i]!, out), buf);
  console.log(names[i], buf.length);
});
