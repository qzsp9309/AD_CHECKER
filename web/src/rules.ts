export const ratios = { '3:4': [3, 4], '4:5': [4, 5], '9:16': [9, 16], '1:1': [1, 1], '16:9': [16, 9] } as const;
export type Ratio = keyof typeof ratios;
export type Target = '4:5' | '9:16';
export type Mode = 'crop' | 'pad';
export type Position = 'start' | 'center' | 'end';
export type Check = 'image' | 'video' | 'carousel';
export type Status = 'pass' | 'fail' | 'warn';
export type Size = { width: number; height: number };
export type Options = { target: Target; mode: Mode; x: Position; y: Position; color: 'black' | 'white' };

export function matches({ width, height }: Size, ratio: Ratio) {
  const [a, b] = ratios[ratio];
  return width > 0 && height > 0 && Math.abs(width * b - height * a) <= Math.max(a, b);
}

export function ratioLabel(size: Size) {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width < 1 || size.height < 1) return '—';
  const delta = (ratio: Ratio) => {
    const [a, b] = ratios[ratio];
    return Math.abs(size.width - size.height * a / b);
  };
  const standard = (Object.keys(ratios) as Ratio[]).filter(ratio => matches(size, ratio))
    .sort((left, right) => delta(left) - delta(right))[0];
  if (standard) return standard;
  let a = size.width;
  let b = size.height;
  while (b !== 0) [a, b] = [b, a % b];
  return `${size.width / a}:${size.height / a}`;
}

export function verdict(size: Size, kind: 'image' | 'video', check: Check): Status {
  if (matches(size, kind === 'video' && check === 'video' ? '9:16' : '4:5')) return 'pass';
  if (kind === 'image' || (check === 'carousel' && matches(size, '16:9'))) return 'fail';
  return 'warn';
}

const offset = (gap: number, position: Position) =>
  position === 'start' ? 0 : position === 'end' ? gap : Math.floor(gap / 2);

function roundEven(value: number) {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
}

export function geometry(size: Size, options: Options, video = false) {
  const { width, height } = size;
  const [a, b] = ratios[options.target];
  const unchanged = video
    ? width * b === height * a && width % 2 === 0 && height % 2 === 0
    : Math.abs(width / height - a / b) < 0.001;
  if (unchanged) return { ...size, x: 0, y: 0, unchanged };
  const crop = options.mode === 'crop';
  let outWidth = width;
  let outHeight = height;
  if (video) {
    const units = crop
      ? Math.floor(Math.min(width / (2 * a), height / (2 * b)))
      : Math.ceil(Math.max(width / (2 * a), height / (2 * b)));
    outWidth = 2 * a * units;
    outHeight = 2 * b * units;
  } else if (crop === (width * b > height * a)) {
    outWidth = roundEven(height * a / b);
  } else {
    outHeight = roundEven(width * b / a);
  }
  if (!outWidth || !outHeight) throw new Error('선택한 비율로 변환하기에는 해상도가 너무 작습니다.');
  return {
    width: outWidth, height: outHeight, unchanged,
    x: crop ? offset(width - outWidth, options.x) : Math.floor((outWidth - width) / 2),
    y: crop ? offset(height - outHeight, options.y) : Math.floor((outHeight - height) / 2),
  };
}
