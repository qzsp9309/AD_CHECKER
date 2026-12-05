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
  const delta = (ratio: Ratio) => {
    const [a, b] = ratios[ratio];
    return Math.abs(size.width - size.height * a / b);
  };
  return (Object.keys(ratios) as Ratio[]).filter(ratio => matches(size, ratio))
    .sort((left, right) => delta(left) - delta(right))[0] ?? `${(size.width / size.height).toFixed(3)}:1`;
}

export function verdict(name: string, size: Size, kind: 'image' | 'video', check: Check): { status: Status; text: string } {
  const dims = `${size.width}x${size.height}`;
  const description = `${dims}, ${ratioLabel(size)}`;
  if (matches(size, kind === 'image' || check === 'carousel' ? '4:5' : '9:16')) {
    return { status: 'pass', text: `✅ ${name}: 이상없음 (${description})` };
  }
  if (kind === 'image') {
    return { status: 'fail', text: `❌ ${name}: 이미지 사이즈가 틀립니다. 4:5 사이즈로 수정이 필요합니다. (현재 ${description})` };
  }
  if (check === 'video') {
    return { status: 'warn', text: `⚠️ ${name}: 현재 사이즈가 ${dims} (${ratioLabel(size)})입니다. 9:16 사이즈가 아니므로, 그대로 진행 시 위아래가 잘려 업로드됩니다.` };
  }
  return matches(size, '16:9')
    ? { status: 'fail', text: `❌ ${name}: 가로형(16:9) 영상입니다. 위아래 검은색 또는 흰색 바를 추가하여 4:5 비율로 수정 후 전달 부탁드립니다. (패스트페이퍼 수정 불가, 현재 ${dims})` }
    : { status: 'warn', text: `⚠️ ${name}: 4:5 비율이 아닙니다. 그대로 진행 시 위아래가 잘릴 수 있습니다. (현재 ${description})` };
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
