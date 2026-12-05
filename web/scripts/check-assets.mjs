import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
for (const name of await readdir('dist', { recursive: true })) {
  const details = await stat(join('dist', name));
  if (details.isFile() && details.size > 25 * 1024 * 1024) {
    throw new Error(`Cloudflare Pages file limit exceeded: ${name}`);
  }
}
