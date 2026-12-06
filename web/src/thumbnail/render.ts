import fontURL from './assets/fastpaperSans-Bold.ttf?url';
import logoURL from './assets/fp_logo_white_w1920.png?url';

export const templates = {
  '4:5': { height: 1350, font: 75, left: 97, bottom: 1135, step: 90, scale: 1.012, logo: [439, 1279, 203] },
  '9:16': { height: 1920, font: 77, left: 72, bottom: 1452, step: 98, scale: 1, logo: [85, 290, 216] },
  '1:1': { height: 1080, font: 60, left: 0, bottom: 908, step: 72, scale: 1, logo: [460, 1023, 162] },
} as const;
export type Ratio = keyof typeof templates;
export interface Settings {
  ratio: Ratio; top: boolean; bottom: boolean; strength: number; shadow: number;
  zoom: number; x: number; y: number;
}
export const defaults: Settings = {
  ratio: '4:5', top: false, bottom: true, strength: 150, shadow: 0, zoom: 100, x: 50, y: 50,
};

let assets: Promise<HTMLImageElement> | undefined;
export function loadAssets() {
  if (!assets) {
    const font = new FontFace('FastpaperThumbnail', `url("${fontURL}")`);
    const logo = new Image();
    logo.src = logoURL;
    assets = Promise.all([font.load(), logo.decode()]).then(() => {
      document.fonts.add(font);
      return logo;
    }).catch(error => { assets = undefined; throw error; });
  }
  return assets;
}

function titleMask(line: string, size: number) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const font = `${size}px FastpaperThumbnail`;
  ctx.font = font;
  const metrics = ctx.measureText(line);
  const measured = Math.ceil(metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight);
  // Only the visible line and a margin are needed for oversized titles.
  canvas.width = Math.max(8, Math.min(3072, measured + 8));
  canvas.height = Math.max(8, Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) + 8);
  ctx.font = font;
  ctx.fillStyle = 'white';
  ctx.fillText(line, 4 + metrics.actualBoundingBoxLeft, 4 + metrics.actualBoundingBoxAscent);
  const w = canvas.width, h = canvas.height;
  const image = ctx.getImageData(0, 0, w, h);
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = image.data[i * 4 + 3];
  let left = w, right = -1, top = h, bottom = -1;
  // Match Pillow's padded MaxFilter(3) blended with the original mask at 0.30.
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const peak = Math.max(alpha[i-w-1], alpha[i-w], alpha[i-w+1], alpha[i-1], alpha[i],
        alpha[i+1], alpha[i+w-1], alpha[i+w], alpha[i+w+1]);
      const value = Math.floor(alpha[i] * 0.7 + peak * 0.3);
      if (!value) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      const pixel = i * 4;
      image.data[pixel] = image.data[pixel + 1] = image.data[pixel + 2] = 255;
      image.data[pixel + 3] = value;
    }
  }
  if (right < left) return;
  ctx.putImageData(image, 0, 0);
  return { canvas, left, top, width: right - left + 1, height: bottom - top + 1 };
}

export function render(canvas: HTMLCanvasElement, image: ImageBitmap, logo: HTMLImageElement, text: string, s: Settings) {
  const t = templates[s.ratio];
  const w = 1080, h = t.height;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, w, h);
  const zoom = Math.max(w / image.width, h / image.height) * s.zoom / 100;
  const sw = w / zoom, sh = h / zoom;
  ctx.drawImage(image, (image.width - sw) * s.x / 100, (image.height - sh) * s.y / 100, sw, sh, 0, 0, w, h);
  if (s.top || s.bottom) {
    const strip = document.createElement('canvas');
    strip.width = 1; strip.height = h;
    const sc = strip.getContext('2d')!;
    const alpha = sc.createImageData(1, h);
    for (let y = 0; y < h; y++) {
      const fade = Math.max(0, s.top ? 1 - y / (h * .42) : 0, s.bottom ? (y - h * .49) / (h * .51) : 0);
      alpha.data[y * 4 + 3] = Math.round(s.strength * fade ** 1.5);
    }
    sc.putImageData(alpha, 0, 0);
    ctx.drawImage(strip, 0, 0, w, h);
  }
  let overflow = false;
  const lines = text.trim().split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const bottom = t.bottom - (lines.length - 1 - index) * t.step;
    if (!line.trim()) continue;
    if (bottom <= 0) { overflow = true; continue; }
    const mask = titleMask(line, t.font);
    if (!mask) continue;
    const width = Math.round(mask.width * t.scale);
    const x = s.ratio === '1:1' ? Math.floor((w - width) / 2) : t.left;
    const y = bottom - mask.height;
    overflow ||= x < 0 || x + width > w || y < 0;
    const drawMask = (dx: number, dy: number) => ctx.drawImage(mask.canvas,
      mask.left, mask.top, mask.width, mask.height, dx, dy, width, mask.height);
    if (s.shadow > 0) {
      ctx.save();
      ctx.globalAlpha = s.shadow / 255;
      ctx.filter = 'brightness(0) blur(5px)';
      drawMask(x + 2, y + 3);
      ctx.restore();
    }
    drawMask(x, y);
  }
  const [lx, ly, lw] = t.logo;
  ctx.drawImage(logo, lx, ly, lw, Math.round(logo.naturalHeight * lw / logo.naturalWidth));
  return overflow;
}
