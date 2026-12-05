import './style.css';
import { mediaJob, checkSignal } from './jobs';
import { checkDimensions, checkVideoSize, outputName, type ImageInfo, type VideoInfo } from './media';
import { geometry, ratioLabel, ratios, verdict, type Check, type Options, type Status } from './rules';
import { extension, imageTypes, limits, mib, videoTypes } from './settings';

type Tool = 'check' | 'image-crop' | 'image-pad' | 'video-crop' | 'video-pad';
type Entry = {
  file: File;
  kind?: 'image' | 'video';
  image?: ImageInfo;
  video?: VideoInfo;
  message?: string;
  status?: Status;
  rejected?: boolean;
  preview?: Blob;
  output?: { blob: Blob; name: string };
  description?: string;
  error?: string;
};

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const tools = get('tools');
const optionsPanel = get('options');
const drop = get('drop');
const input = get<HTMLInputElement>('files');
const results = get('results');
const statusText = get('status');
const progress = get<HTMLProgressElement>('progress');
const start = get<HTMLButtonElement>('start');
const cancel = get<HTMLButtonElement>('cancel');
const clear = get<HTMLButtonElement>('clear');
const copy = get<HTMLButtonElement>('copy');
const zip = get<HTMLButtonElement>('zip');

const settings: Options = { target: '4:5', mode: 'crop', x: 'center', y: 'center', color: 'black' };
let tool: Tool = 'check';
let check: Check = 'image';
let entries: Entry[] = [];
let active: AbortController | undefined;
const renderURLs = new Set<string>();
const temporaryURLs = new Map<string, ReturnType<typeof setTimeout>>();
const isVideo = () => tool.startsWith('video');
const isImage = () => tool.startsWith('image');
const checkText = () => entries.map(entry => entry.message).filter(Boolean).join('\n');

function announce(message: string, value?: number) {
  statusText.textContent = message;
  progress.hidden = value === undefined;
  if (value !== undefined) progress.value = value;
}

function choose(name: string, label: string, values: [string, string][], current: string, change: (value: string) => void) {
  const field = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = label;
  field.append(legend);
  const choices = document.createElement('div');
  choices.className = 'choices';
  for (const [value, text] of values) {
    const item = document.createElement('label');
    item.className = 'choice';
    const option = document.createElement('input');
    option.type = 'radio';
    option.name = name;
    option.value = value;
    option.checked = current === value;
    option.className = 'visually-hidden';
    const caption = document.createElement('span');
    caption.textContent = text;
    option.addEventListener('change', () => change(value));
    item.append(option, caption);
    choices.append(item);
  }
  field.append(choices);
  optionsPanel.append(field);
}

function showOptions() {
  optionsPanel.replaceChildren();
  if (tool === 'check') {
    choose('check', '검수 유형', [['image', '이미지'], ['video', '영상'], ['carousel', '캐러셀']], check, value => {
      check = value as Check;
      const files = entries.map(entry => entry.file);
      sync();
      if (files.length) void select(files);
    });
    return;
  }
  choose('ratio', '목표 비율', [['4:5', '4:5'], ['9:16', '9:16']], settings.target, value => {
    settings.target = value as Options['target'];
    optionsChanged();
  });
  if (settings.mode === 'pad') {
    choose('color', '여백 색상', [['black', '검은색'], ['white', '흰색']], settings.color, value => {
      settings.color = value as Options['color'];
      optionsChanged();
    });
    return;
  }
  const video = entries.find(entry => entry.video)?.video;
  const [a, b] = ratios[settings.target];
  if (isImage() || !video || video.width * b > video.height * a) {
    choose('horizontal', '좌우 크롭 기준', [['start', '좌측'], ['center', '중앙'], ['end', '우측']], settings.x, value => {
      settings.x = value as Options['x'];
      optionsChanged();
    });
  }
  if (isImage() || !video || video.width * b < video.height * a) {
    choose('vertical', '상하 크롭 기준', [['start', '상단'], ['center', '중앙'], ['end', '하단']], settings.y, value => {
      settings.y = value as Options['y'];
      optionsChanged();
    });
  }
}

const dims = (size: { width: number; height: number }) => `${size.width} × ${size.height}`;
const entryLabel = (entry: Entry) => entry.image ?? entry.video;
const outputEntries = () => entries.flatMap(entry => entry.output ? [entry.output] : []);
const accepted = (entry: Entry) => Boolean(entryLabel(entry)) && !entry.rejected;

function link(blob: Blob, name: string) {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(blob);
  renderURLs.add(url);
  anchor.href = url;
  anchor.download = name;
  anchor.className = 'button';
  anchor.textContent = '다운로드';
  return anchor;
}

function renderRows() {
  for (const url of renderURLs) URL.revokeObjectURL(url);
  renderURLs.clear();
  const rows = entries.map(entry => {
    const row = document.createElement('li');
    row.className = 'result';
    const displayStatus = entry.status ?? (entry.error ? 'fail' : undefined);
    if (displayStatus) {
      const badge = document.createElement('span');
      badge.className = `badge ${displayStatus}`;
      badge.textContent = entry.rejected ? '처리 제외'
        : ({ pass: '적합', fail: '부적합', warn: '주의' })[displayStatus];
      row.append(badge);
    }
    if (entry.preview) {
      const img = document.createElement('img');
      img.alt = `${entry.file.name} 결과 미리보기`;
      img.src = URL.createObjectURL(entry.preview);
      renderURLs.add(img.src);
      row.append(img);
    }
    const body = document.createElement('div');
    body.className = 'result-body';
    const title = document.createElement('strong');
    title.textContent = entry.file.name;
    body.append(title);
    const info = entryLabel(entry);
    const detail = [info ? `${dims(info)}px · ${ratioLabel(info)}` : mib(entry.file.size),
      entry.video?.duration ? `${entry.video.duration.toFixed(2)}초` : '',
      entry.video?.fps ? `${entry.video.fps}fps` : '', entry.video?.codec].filter(Boolean).join(' · ');
    for (const message of [detail, entry.message, entry.description, entry.error]) {
      if (!message) continue;
      const paragraph = document.createElement('p');
      paragraph.className = 'secondary';
      paragraph.textContent = message;
      body.append(paragraph);
    }
    if (entry.output && !active) body.append(link(entry.output.blob, entry.output.name));
    row.append(body);
    return row;
  });
  results.replaceChildren(...rows);
}

function sync() {
  const checking = tool === 'check';
  const allowance = isImage() ? limits.image : isVideo() ? limits.video
    : check === 'image' ? limits.imageCheck : check === 'video' ? limits.videoCheck : limits.carousel;
  const images = isImage() || (checking && check !== 'video');
  const videos = isVideo() || (checking && check !== 'image');
  const format = [...(images ? imageTypes : []), ...(videos ? videoTypes : [])];
  input.accept = format.map(ext => `.${ext}`).join(',');
  input.multiple = !isVideo();
  input.disabled = Boolean(active);
  const sizes = checking && check === 'carousel'
    ? `이미지 ${mib(limits.imageCheck.file)}, 영상 ${mib(limits.videoCheck.file)}/파일 · 영상 최대 ${limits.videoCheck.count}개`
    : `${mib(('file' in allowance ? allowance.file : 0))}/파일`;
  get('support').textContent = `${format.join(', ').toUpperCase()} · ${sizes} · 최대 ${allowance.count}개 · 합계 ${mib(allowance.total)}`;
  for (const field of optionsPanel.querySelectorAll('fieldset')) field.disabled = Boolean(active);
  cancel.hidden = !active;
  clear.hidden = !entries.length || Boolean(active);
  copy.hidden = !checking || !checkText() || Boolean(active);
  zip.hidden = !isImage() || outputEntries().length < 2 || Boolean(active);
  start.hidden = checking || !entries.some(entry => accepted(entry) && !entry.error) || Boolean(active);
  start.textContent = isVideo() ? '영상 변환 시작' : '다운로드 준비';
  get('guide').hidden = !checking;
  renderRows();
}

function setTool(next: Tool) {
  if (next === tool) return;
  active?.abort();
  active = undefined;
  entries = [];
  tool = next;
  settings.mode = next.endsWith('pad') ? 'pad' : 'crop';
  for (const button of tools.querySelectorAll<HTMLButtonElement>('button')) {
    if (button.dataset.tool === tool) {
      button.setAttribute('aria-current', 'page');
      get('tool-title').textContent = button.textContent;
    } else button.removeAttribute('aria-current');
  }
  input.value = '';
  announce('');
  showOptions();
  sync();
}

async function run(work: (signal: AbortSignal) => Promise<void>) {
  if (active) return;
  const controller = new AbortController();
  active = controller;
  sync();
  try {
    await work(controller.signal);
  } catch (error) {
    if (active === controller) announce(controller.signal.aborted ? '작업이 취소되었습니다.' : errorText(error));
  } finally {
    if (active === controller) {
      active = undefined;
      sync();
    }
  }
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function classify(file: File): Entry['kind'] {
  const ext = extension(file.name);
  if (imageTypes.some(format => format === ext)) return 'image';
  if (videoTypes.some(format => format === ext)) return 'video';
}

function intake(files: File[]) {
  let count = 0;
  let total = 0;
  let videos = 0;
  let images = 0;
  const batch = tool !== 'check' ? (isImage() ? limits.image : limits.video)
    : check === 'carousel' ? limits.carousel : check === 'image' ? limits.imageCheck : limits.videoCheck;
  return files.map(file => {
    const kind = classify(file);
    const expected = tool === 'check' ? check : isVideo() ? 'video' : 'image';
    const policy = tool === 'check' ? (kind === 'video' ? limits.videoCheck : limits.imageCheck) : batch;
    let detail = '';
    if (!kind || (expected !== 'carousel' && kind !== expected)) detail = '지원하지 않는 파일 형식입니다.';
    else if (!file.size) detail = '빈 파일입니다.';
    else if ('file' in policy && file.size > policy.file) detail = `파일 용량 ${mib(file.size)} · 한도 ${mib(policy.file)}`;
    else if (count >= batch.count) detail = `선택한 파일 ${files.length}개 · 최대 ${batch.count}개`;
    else if (total + file.size > batch.total) detail = `선택 용량 ${mib(total + file.size)} · 합계 한도 ${mib(batch.total)}`;
    else if (expected === 'carousel' && kind === 'video' && videos >= limits.videoCheck.count) detail = `선택한 영상 ${files.filter(item => classify(item) === 'video').length}개 · 영상 최대 ${limits.videoCheck.count}개`;
    else if (expected === 'carousel' && kind === 'image' && images + file.size > limits.imageCheck.total) detail = `선택한 이미지 ${mib(images + file.size)} · 이미지 합계 한도 ${mib(limits.imageCheck.total)}`;
    if (detail) return { file, kind, rejected: true, status: 'fail',
      message: tool === 'check' ? `❌ ${file.name}: ${detail}` : detail } satisfies Entry;
    count++;
    total += file.size;
    videos += Number(kind === 'video');
    images += kind === 'image' ? file.size : 0;
    return { file, kind } satisfies Entry;
  });
}

async function inspect(entry: Entry, signal: AbortSignal) {
  try {
    if (entry.kind === 'image') {
      const info = await mediaJob<ImageInfo>({ action: 'inspect-image', file: entry.file, converting: isImage() }, signal, limits.metadata.timeout);
      checkSignal(signal);
      entry.image = info;
    } else {
      const info = await mediaJob<VideoInfo>({ action: 'inspect-video', file: entry.file }, signal, limits.metadata.timeout);
      checkSignal(signal);
      entry.video = info;
    }
    const size = entryLabel(entry);
    if (tool === 'check' && entry.kind && size) {
      const result = verdict(entry.file.name, size, entry.kind, check);
      entry.status = result.status;
      entry.message = result.text;
    }
  } catch (error) {
    checkSignal(signal);
    entry.rejected = true;
    entry.status = 'fail';
    if (tool === 'check') {
      const wording = entry.kind === 'image' ? '파일을 읽는 중 오류가 발생했습니다.' : '영상 데이터를 읽을 수 없습니다.';
      entry.message = `❌ ${entry.file.name}: ${wording}`;
    }
    entry.error = errorText(error);
  }
}

async function preparePreviews(signal: AbortSignal) {
  const options = { ...settings };
  for (const entry of entries) {
    if (!accepted(entry)) continue;
    checkSignal(signal);
    entry.error = undefined;
    try {
      const info = entryLabel(entry)!;
      const output = geometry(info, options, Boolean(entry.video));
      if (entry.video) checkVideoSize(entry.video, output);
      if (entry.image) checkDimensions(output, limits.image.pixels, limits.image.side, '결과');
      const note = output.unchanged ? ' · 목표 비율 충족'
        : options.mode === 'pad' ? (output.width > info.width && output.height === info.height ? ' · 좌우 여백'
          : output.height > info.height && output.width === info.width ? ' · 상하 여백'
            : (output.width - info.width >= output.height - info.height ? ' · 좌우 여백' : ' · 상하 여백'))
          : '';
      entry.description = `예상 결과 ${dims(output)}px${note}`;
      if (entry.image) {
        entry.preview = await mediaJob<Blob>({
          action: 'render-image', file: entry.file, info: entry.image, options, preview: true,
        }, signal, limits.image.timeout);
        if (entry.image.animated && !output.unchanged) entry.description += ' · WebP 첫 프레임 사용';
      }
    } catch (error) {
      checkSignal(signal);
      entry.error = errorText(error);
      entry.description = undefined;
    }
    renderRows();
  }
}

async function playable(file: File, signal: AbortSignal) {
  checkSignal(signal);
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  try {
    return await new Promise<boolean>(resolve => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        video.onloadeddata = video.onerror = null;
        resolve(value);
      };
      const abort = () => finish(false);
      const timer = setTimeout(abort, 4000);
      signal.addEventListener('abort', abort, { once: true });
      video.onloadeddata = () => finish(true);
      video.onerror = abort;
      video.src = url;
    });
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function select(files: File[]) {
  if (!files.length || active) return;
  input.value = '';
  entries = intake(files);
  await run(async signal => {
    const pending = entries.filter(entry => !entry.rejected);
    for (const [index, entry] of pending.entries()) {
      announce(`파일 확인 중… ${index + 1}/${pending.length}`);
      await inspect(entry, signal);
      renderRows();
    }
    if (tool !== 'check') {
      announce('예상 결과 확인 중…');
      showOptions();
      for (const field of optionsPanel.querySelectorAll('fieldset')) field.disabled = true;
      await preparePreviews(signal);
    }
    announce(`파일 ${entries.length}개 확인 완료`);
  });
}

function optionsChanged() {
  showOptions();
  if (tool === 'check') return;
  for (const entry of entries) {
    entry.output = undefined;
    entry.preview = undefined;
  }
  if (!entries.some(accepted)) { sync(); return; }
  void run(async signal => {
    announce('예상 결과 확인 중…');
    await preparePreviews(signal);
    announce('변환 설정을 적용했습니다.');
  });
}

function temporaryDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  temporaryURLs.set(url, setTimeout(() => {
    URL.revokeObjectURL(url);
    temporaryURLs.delete(url);
  }, 60_000));
}

function uniqueName(base: string, names: Set<string>) {
  let name = base;
  for (let duplicate = 2; names.has(name.toLowerCase()); duplicate++) {
    name = base.replace(/\.[^.]+$/, match => `_${duplicate}${match}`);
  }
  names.add(name.toLowerCase());
  return name;
}

async function imageOutputs(signal: AbortSignal, options: Options) {
  const pending = entries.filter(entry => entry.image && accepted(entry) && !entry.error);
  const names = new Set<string>();
  let total = 0;
  const suffix = options.mode === 'pad' ? `_${options.color}_padding` : '';
  for (const [index, entry] of pending.entries()) {
    announce(`이미지 준비 중… ${index + 1}/${pending.length}`);
    try {
      const info = entry.image!;
      const blob = await mediaJob<Blob>({ action: 'render-image', file: entry.file, info, options, preview: false }, signal, limits.image.timeout);
      if (total + blob.size > limits.image.results) throw new Error(`이미지 결과 합계 한도 ${mib(limits.image.results)}를 넘었습니다. 파일을 나누어 처리해 주세요.`);
      entry.output = { blob, name: uniqueName(outputName(entry.file.name, options.target, suffix, info.type), names) };
      total += blob.size;
    } catch (error) {
      checkSignal(signal);
      entry.error = errorText(error);
    }
    renderRows();
  }
  announce(`이미지 ${outputEntries().length}개 다운로드 준비 완료`);
}

function startConversion() {
  void run(async signal => {
    const options = { ...settings };
    for (const entry of entries) entry.output = undefined;
    if (isImage()) {
      await imageOutputs(signal, options);
    } else {
      const entry = entries.find(item => item.video && accepted(item) && !item.error);
      if (!entry?.video) return;
      try {
        const proposed = geometry(entry.video, options, true);
        let result;
        if (proposed.unchanged && entry.video.originalMp4 && extension(entry.file.name) === 'mp4') {
          announce('원본 MP4 재생 확인 중…');
          if (await playable(entry.file, signal)) result = { blob: entry.file, output: proposed, original: true };
        }
        checkSignal(signal);
        if (!result) {
          const { convertVideo } = await import('./video');
          checkSignal(signal);
          result = await convertVideo(entry.file, entry.video, options, signal, announce);
        }
        checkSignal(signal);
        const { blob, output, original } = result;
        const suffix = options.mode === 'crop' ? '_crop' : `_${options.color}_padding`;
        entry.output = { blob, name: outputName(entry.file.name, options.target, suffix, 'mp4') };
        entry.description = `결과 ${dims(output)}px · ${options.target}${original ? ' · 원본 파일' : ''}`;
        announce('영상 다운로드 준비 완료');
      } catch (error) {
        checkSignal(signal);
        entry.description = '변환에 실패했습니다. 파일과 설정을 확인한 뒤 다시 시도해 주세요.';
        throw error;
      }
    }
  });
}

tools.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-tool]');
  if (button) setTool(button.dataset.tool as Tool);
});
input.addEventListener('change', () => void select(Array.from(input.files ?? [])));
for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, event => { event.preventDefault(); if (!active) drop.classList.add('dragging'); });
}
drop.addEventListener('dragleave', event => {
  if (!drop.contains(event.relatedTarget as Node | null)) drop.classList.remove('dragging');
});
drop.addEventListener('drop', event => {
  event.preventDefault();
  drop.classList.remove('dragging');
  void select(Array.from(event.dataTransfer?.files ?? []));
});
start.addEventListener('click', startConversion);
cancel.addEventListener('click', () => active?.abort());
clear.addEventListener('click', () => {
  input.value = '';
  entries = [];
  announce('');
  showOptions();
  sync();
});
copy.addEventListener('click', async () => {
  const value = checkText();
  try {
    await navigator.clipboard.writeText(value);
    announce('검수 결과를 복사했습니다.');
  } catch {
    const field = document.createElement('textarea');
    field.value = value;
    field.className = 'visually-hidden';
    document.body.append(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    announce(copied ? '검수 결과를 복사했습니다.' : '복사할 수 없습니다. 결과 목록의 문구를 직접 선택해 주세요.');
  }
});
zip.addEventListener('click', () => void run(async signal => {
  announce('ZIP 파일 준비 중…');
  const files = outputEntries();
  const blob = await mediaJob<Blob>({ action: 'zip', files }, signal, limits.image.timeout);
  checkSignal(signal);
  temporaryDownload(blob, `${settings.target.replace(':', 'x')}_${settings.mode === 'crop' ? 'crop' : 'padding'}.zip`);
  announce(`이미지 ${files.length}개를 ZIP으로 저장했습니다.`);
}));
window.addEventListener('pagehide', () => {
  active?.abort();
  for (const [url, timeout] of temporaryURLs) {
    URL.revokeObjectURL(url);
    clearTimeout(timeout);
  }
  temporaryURLs.clear();
});

showOptions();
sync();
