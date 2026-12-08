// Run by `npm version`: copies the new version from package.json to both manifests.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Chrome only accepts versions like 1.2.3, not ${version}`);
for (const file of ['extension/manifest.json', 'firefox/manifest.json']) {
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"version": "[^"]*"/, `"version": "${version}"`));
}
