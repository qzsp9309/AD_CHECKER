import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const core = new URL('../node_modules/@ffmpeg/core/dist/esm/', import.meta.url);
const [js, wasm, pkg] = await Promise.all([
  readFile(new URL('ffmpeg-core.js', core)),
  readFile(new URL('ffmpeg-core.wasm', core)),
  readFile(new URL('../../package.json', core), 'utf8'),
]);
const version = JSON.parse(pkg).version;
const hash = createHash('sha256').update(js).update(wasm).digest('hex').slice(0, 16);
const root = new URL('../public/core/', import.meta.url);
const directory = new URL(`${hash}/`, root);
await rm(root, { recursive: true, force: true });
await mkdir(directory, { recursive: true });
await writeFile(new URL('ffmpeg-core.js', directory), js);
const parts = [];
const partSize = 16 * 1024 * 1024;
for (let offset = 0; offset < wasm.length; offset += partSize) {
  const name = `wasm-${parts.length}.bin`;
  await writeFile(new URL(name, directory), wasm.subarray(offset, offset + partSize));
  parts.push(`/core/${hash}/${name}`);
}
await writeFile(new URL('../src/core.generated.ts', import.meta.url),
  `export const coreURL = '/core/${hash}/ffmpeg-core.js';\nexport const wasmParts = ${JSON.stringify(parts)};\n`);
await writeFile(new URL('NOTICE.txt', root), [
  `@ffmpeg/core ${version} (GPL-2.0-or-later, including libx264)`,
  'https://www.npmjs.com/package/@ffmpeg/core/v/' + version,
  'Source and build configuration: /licenses/FFmpeg-source.txt',
  'License: /licenses/GPL-2.0.txt',
].join('\n'));
