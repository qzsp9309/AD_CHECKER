import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const pagesHeaders = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8');
const globalHeaders = pagesHeaders.split('\n/*\n').at(-1)?.trim().split('\n') ?? [];
export default defineConfig({
  worker: { format: 'es' },
  preview: {
    headers: Object.fromEntries(globalHeaders.map(line => {
      const separator = line.indexOf(':');
      return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
    })),
  },
});
