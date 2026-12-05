import type { Size } from './rules';
import { limits } from './settings';

export type ImageInfo = Size & { type: 'jpg' | 'png' | 'webp'; animated: boolean };
export type VideoInfo = Size & {
  duration: number;
  fps: number;
  codec: string;
  aspect: number;
  rotation: number;
  originalMp4: boolean;
};

export function checkDimensions(size: Size, pixels: number, side: number, label: string) {
  const { width, height } = size;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(`${label} 해상도를 확인할 수 없습니다.`);
  }
  if (width * height > pixels || Math.max(width, height) > side) {
    const edge = Number.isFinite(side) ? `, 한 변 ${side.toLocaleString()}px 이하` : '';
    throw new Error(`${label} ${width} × ${height}px · 최대 ${pixels / 1e6} MP${edge}`);
  }
}

export function checkVideoSize(input: VideoInfo, output: Size) {
  const { inputPixels, outputPixels, side } = limits.video;
  checkDimensions(input, inputPixels, side, '원본');
  checkDimensions(output, outputPixels, side, '결과');
  if (input.aspect && Math.abs(input.aspect - 1) > 0.0001) {
    throw new Error(`픽셀 종횡비가 1:1인 영상만 변환할 수 있습니다. (현재 ${input.aspect})`);
  }
}

export function outputName(name: string, target: string, suffix: string, ext: string) {
  const base = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || '소재';
  return `${base}_${target.replace(':', 'x')}${suffix}.${ext}`;
}
