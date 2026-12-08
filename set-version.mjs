// Utilisé par release.bat : inscrit la nouvelle version dans package.json et package-lock.json, et l'affiche.
// « 0.2 » ou « v0.2 » deviennent 0.2.0 (trois numéros : l'installateur Windows n'accepte que cette forme).
import { readFileSync, writeFileSync } from 'node:fs';

const input = String(process.argv[2] || '').trim().replace(/^v/i, '');
if (!/^\d+(\.\d+){0,2}$/.test(input)) {
  console.error(`Version invalide : « ${process.argv[2] || ''} » (attendu : 1.2.0, 1.2 ou 2)`);
  process.exit(1);
}
const version = [...input.split('.').map(Number), 0, 0].slice(0, 3).join('.');
for (const file of ['package.json', 'package-lock.json']) {
  const text = readFileSync(file, 'utf8');
  const data = JSON.parse(text);
  data.version = version;
  if (data.packages && data.packages['']) data.packages[''].version = version;
  writeFileSync(file, JSON.stringify(data, null, 2) + (text.endsWith('\n') ? '\n' : ''));
}
console.log(version);
