export const MiB = 1024 * 1024;
export const limits = {
  imageCheck: { file: 50 * MiB, count: 30, total: 250 * MiB, pixels: 40_000_000 },
  videoCheck: { file: 500 * MiB, count: 20, total: 1024 * MiB },
  carousel: { count: 30, total: 1024 * MiB },
  image: {
    file: 30 * MiB, count: 10, total: 100 * MiB, pixels: 16_000_000, side: 8192,
    results: 128 * MiB, timeout: 120_000,
  },
  video: {
    file: 100 * MiB, count: 1, total: 100 * MiB, inputPixels: 4_200_000,
    outputPixels: 7_000_000, side: 4096, result: 220 * MiB, timeout: 30 * 60_000,
    loadTimeout: 120_000,
  },
  metadata: { bytes: 16 * MiB, timeout: 20_000 },
} as const;
export const imageTypes = ['jpg', 'jpeg', 'png', 'webp'] as const;
export const videoTypes = ['mp4', 'mov', 'avi'] as const;
export const extension = (name: string) => name.split('.').at(-1)?.toLowerCase() ?? '';
export const mib = (bytes: number) => `${(bytes / MiB).toFixed(bytes % MiB ? 1 : 0)} MiB`;
