import { copyFile, mkdir } from 'node:fs/promises';

const licenses = {
  'pretendard-OFL.txt': 'pretendard/dist/LICENSE.txt',
  'mediainfo-BSD.txt': 'mediainfo.js/LICENSE.txt',
  'fflate-MIT.txt': 'fflate/LICENSE',
  'image-size-MIT.txt': 'image-size/LICENSE',
  'jsquash-jpeg.txt': '@jsquash/jpeg/LICENSE',
  'jsquash-mozjpeg.txt': '@jsquash/jpeg/codec/LICENSE.codec.md',
  'jsquash-webp.txt': '@jsquash/webp/LICENSE',
  'jsquash-libwebp.txt': '@jsquash/webp/codec/LICENSE.codec.md',
};
const root = new URL('../dist/licenses/', import.meta.url);
await mkdir(root, { recursive: true });
await Promise.all(Object.entries(licenses).map(([name, source]) =>
  copyFile(new URL(`../node_modules/${source}`, import.meta.url), new URL(name, root))));
