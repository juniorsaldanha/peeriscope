// Sends peeriscope.zip to the Chrome Web Store and submits it for review. With --check it only reads the status.
import { readFile } from 'node:fs/promises';

const { CWS_TOKEN, CWS_PUBLISHER_ID, CWS_EXTENSION_ID, CWS_URL = 'https://chromewebstore.googleapis.com', CWS_WAIT_MS = 5000 } = process.env;
for (const [name, value] of Object.entries({ CWS_TOKEN, CWS_PUBLISHER_ID, CWS_EXTENSION_ID })) if (!value) throw new Error(`${name} is not set. See store/automation.md.`);
const item = `v2/publishers/${CWS_PUBLISHER_ID}/items/${CWS_EXTENSION_ID}`;

async function call(path, init = {}) {
  const res = await fetch(`${CWS_URL}/${path}`, { ...init, headers: { Authorization: `Bearer ${CWS_TOKEN}`, ...init.headers } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path.split(':').at(-1)} failed with HTTP ${res.status}: ${text}`);
  return JSON.parse(text);
}
const status = () => call(`${item}:fetchStatus`);

if (process.argv.includes('--check')) {
  console.log(JSON.stringify(await status(), null, 2));
} else {
  let { uploadState, crxVersion } = await call(`upload/${item}:upload`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: await readFile('peeriscope.zip') });
  for (let i = 0; uploadState === 'IN_PROGRESS' && i < 60; i++) {
    await new Promise((resolve) => { setTimeout(resolve, Number(CWS_WAIT_MS)); });
    uploadState = (await status()).lastAsyncUploadState;
  }
  if (uploadState !== 'SUCCEEDED') throw new Error(`The upload ended as ${uploadState}. Details are in the developer dashboard.`);
  console.log(`Uploaded ${crxVersion ?? ''}`);
  const { state, warningInfo } = await call(`${item}:publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (warningInfo) console.log('Warnings:', JSON.stringify(warningInfo));
  if (['REJECTED', 'CANCELLED'].includes(state)) throw new Error(`The submission is ${state}.`);
  console.log(`Submitted: ${state}`);
}
