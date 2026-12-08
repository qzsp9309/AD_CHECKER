import './style.css';
import { copyReport, renderReview } from './review';
import { mediaJob, checkSignal } from './jobs';
import { checkDimensions, checkVideoSize, outputName, type ImageInfo, type VideoInfo } from './media';
import { geometry, ratioLabel, ratios, verdict, type Check, type Options, type Status } from './rules';
import { extension, imageTypes, limits, mib, videoTypes } from './settings';

type Tool = 'check' | 'image' | 'video';
type Entry = {
  options?: Options;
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
const rows = new Map<Entry, { row: HTMLLIElement; urls: string[]; closePreview?: () => void }>();
let reviewEntries: Entry[] = [];
let previewController: AbortController | undefined;
let previewEntry: Entry | undefined;
const previewQueue = new Set<Entry>();
let releaseDownload: (() => void) | undefined;
const isVideo = () => tool.startsWith('video');
const isImage = () => tool.startsWith('image');
const checkText = () => copyReport(entries, check);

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
  choose('mode', '수정 방식', [['crop', '크롭'], ['pad', '여백 추가']], settings.mode, value => {
    settings.mode = value as Options['mode'];
    optionsChanged();
  });
  if (isImage()) {
    const heading = document.createElement('h3');
    heading.className = 'common-heading';
    heading.textContent = '공통 설정';
    optionsPanel.prepend(heading);
    const apply = document.createElement('button');
    apply.textContent = '전체 적용';
    apply.onclick = () => updateImages(entries.filter(accepted), settings);
    optionsPanel.append(apply);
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

function discardRows() {
  for (const { urls, closePreview } of rows.values()) {
    closePreview?.();
    urls.forEach(url => URL.revokeObjectURL(url));
  }
  rows.clear();
  results.replaceChildren();
}

function editControls(entry: Entry) {
  const options = entry.options!;
  const controls = document.createElement('div');
  controls.className = 'local-options';
  function selectOption(key: keyof Options, label: string, values: Record<string, string>) {
    const wrapper = document.createElement('label');
    wrapper.textContent = label;
    const select = document.createElement('select');
    for (const [value, text] of Object.entries(values)) select.add(new Option(text, value));
    select.disabled = Boolean(active);
    select.value = options[key];
    select.onchange = () => updateImages([entry], { ...options, [key]: select.value });
    wrapper.append(select);
    controls.append(wrapper);
  }
  selectOption('target', '목표 비율', { '4:5': '4:5', '9:16': '9:16' });
  selectOption('mode', '수정 방식', { crop: '크롭', pad: '여백 추가' });
  if (options.mode === 'pad') selectOption('color', '여백 색상', { white: '흰색', black: '검은색' });
  else {
    const [a, b] = ratios[options.target];
    const delta = entry.image!.width * b - entry.image!.height * a;
    if (delta > 0) selectOption('x', '좌우 위치', { start: '좌측', center: '중앙', end: '우측' });
    if (delta < 0) selectOption('y', '상하 위치', { start: '상단', center: '중앙', end: '하단' });
  }
  return controls;
}

function renderEntry(entry: Entry) {
  if (tool === 'check') return;
  let view = rows.get(entry);
  if (!view) {
    const row = document.createElement('li');
    row.className = 'result';
    results.append(row);
    view = { row, urls: [] };
    rows.set(entry, view);
  }
  const { row, urls } = view;
  view.closePreview?.();
  view.closePreview = undefined;
  urls.splice(0).forEach(url => URL.revokeObjectURL(url));
  row.replaceChildren();
  const body = document.createElement('div');
  body.className = 'result-body';
  const title = document.createElement('strong');
  title.textContent = entry.file.name;
  row.append(title);
  if (entry.preview || entry.video) {
    const stage = document.createElement('div');
    stage.className = 'media-stage';
    row.append(stage);
    if (entry.preview) {
      const img = document.createElement('img');
      img.alt = entry.file.name + ' 결과 미리보기';
      img.src = URL.createObjectURL(entry.preview);
      urls.push(img.src);
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      caption.textContent = '결과 미리보기';
      figure.append(caption, img);
      stage.append(figure);
    }
    const compare = document.createElement('details');
    compare.className = 'media-compare';
    compare.name = 'media-compare';
    const summary = document.createElement('summary');
    summary.textContent = entry.video && entry.output ? '원본·결과 재생' : entry.video ? '원본 재생' : '원본 보기';
    compare.append(summary);
    stage.append(compare);
    const media = document.createElement('div');
    media.className = 'media-original';
    compare.append(media);
    const previewUrls: string[] = [];
    const releasePreview = () => {
      for (const video of media.querySelectorAll('video')) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      media.replaceChildren();
      previewUrls.splice(0).forEach(url => URL.revokeObjectURL(url));
    };
    view.closePreview = releasePreview;
    compare.ontoggle = () => {
      if (!compare.isConnected) return;
      releasePreview();
      if (!compare.open) return;
      const sources: { blob: Blob; label: string }[] = [{ blob: entry.file, label: '원본' }];
      if (entry.video && entry.output) sources.push({ blob: entry.output.blob, label: '결과' });
      for (const source of sources) {
        const figure = document.createElement('figure');
        const caption = document.createElement('figcaption');
        caption.textContent = source.label;
        const player = entry.video ? document.createElement('video') : document.createElement('img');
        const fallback = document.createElement('p');
        fallback.hidden = true;
        fallback.className = 'secondary';
        fallback.textContent = '브라우저에서 이 파일을 미리 볼 수 없습니다.';
        player.onerror = () => { fallback.hidden = false; player.hidden = true; };
        if (player instanceof HTMLVideoElement) {
          player.controls = true;
          player.preload = 'none';
          player.playsInline = true;
          player.setAttribute('aria-label', source.label + ' 영상');
        } else player.alt = entry.file.name + ' 원본';
        const url = URL.createObjectURL(source.blob);
        previewUrls.push(url);
        player.src = url;
        figure.append(caption, player, fallback);
        media.append(figure);
      }
    };
  }
  const info = entryLabel(entry);
  const detail = [info ? '원본 ' + dims(info) + 'px' : '', entry.video?.duration ? entry.video.duration.toFixed(2) + '초' : '',
    entry.video?.fps ? entry.video.fps + 'fps' : ''].filter(Boolean).join(' · ');
  for (const message of [detail, entry.description, entry.message, entry.error]) {
    if (!message) continue;
    const paragraph = document.createElement('p');
    paragraph.className = message === entry.error ? 'secondary error' : 'secondary';
    paragraph.textContent = message;
    body.append(paragraph);
  }
  if (entry.image && entry.options) row.append(editControls(entry));
  row.append(body);
  if (entry.output) {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(entry.output.blob);
    urls.push(anchor.href);
    anchor.download = entry.output.name;
    anchor.className = 'button primary';
    anchor.textContent = '다운로드';
    body.append(anchor);
    if (entry.image) {
      const edit = document.createElement('button');
      edit.textContent = '썸네일로 사용';
      edit.onclick = () => {
        const output = entry.output;
        if (output) void openThumbnail(new File([output.blob], output.name, { type: output.blob.type }));
      };
      body.append(edit);
    }
  } else if (entry.image && !entry.error) {
    const button = document.createElement('button');
    button.disabled = Boolean(active || previewEntry || previewQueue.size);
    button.textContent = '이 파일 다운로드';
    button.className = 'primary';
    button.onclick = () => void run(async signal => {
      await imageOutputs(signal, [entry]);
      if (entry.output) temporaryDownload(entry.output.blob, entry.output.name);
    });
    body.append(button);
  }
}

function transfer(kind: 'image' | 'video', files: File[]) {
  const target = kind === 'video' && check === 'video' ? '9:16' : '4:5';
  setTool(kind);
  settings.target = target;
  showOptions();
  void select(files);
}

function sync() {
  const checking = tool === 'check';
  const busy = Boolean(active || previewQueue.size || previewEntry);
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
  zip.hidden = !isImage() || outputEntries().length < 2 || entries.some(entry => accepted(entry) && !entry.error && !entry.output) || Boolean(active);
  start.hidden = checking || !entries.some(entry => accepted(entry) && !entry.error) || Boolean(active);
  start.textContent = isVideo() ? '영상 변환 시작' : '전체 다운로드 준비';
  get('guide').hidden = !checking;
  tools.querySelector<HTMLButtonElement>('[data-tool=thumbnail]')!.disabled = busy;
  start.disabled = busy;
  start.classList.toggle('primary', zip.hidden);
  zip.classList.toggle('primary', !zip.hidden);
  zip.disabled = busy;
  const apply = optionsPanel.querySelector('button');
  if (apply) apply.disabled = Boolean(active);
  for (const control of results.querySelectorAll<HTMLSelectElement>('select')) control.disabled = Boolean(active);
  for (const button of results.querySelectorAll('button')) button.disabled = busy;
  results.classList.toggle('images', isImage());
  get('review').hidden = !checking;
  if (!checking) get('review').replaceChildren();
  if (checking) renderReview(entries, check, busy, transfer);
}

function resetViews() {
  previewQueue.clear();
  previewController?.abort();
  discardRows();
  releaseDownload?.();
}

function setTool(next: Tool) {
  if (next === tool) return;
  active?.abort();
  active = undefined;
  if (tool === 'check') {
    for (const entry of entries.filter(item => !item.status)) {
      entry.rejected = true;
      entry.message = '검수가 중단되었습니다.';
    }
    reviewEntries = entries;
  }
  resetViews();
  tool = next;
  entries = next === 'check' ? reviewEntries : [];
  Object.assign(settings, { target: '4:5', mode: 'crop', x: 'center', y: 'center', color: 'black' });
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
    else if (expected === 'carousel' && kind === 'video' && videos >= limits.videoCheck.count) detail = `영상 ${videos}개 선택됨 · 영상 최대 ${limits.videoCheck.count}개`;
    else if (expected === 'carousel' && kind === 'image' && images + file.size > limits.imageCheck.total) detail = `선택한 이미지 ${mib(images + file.size)} · 이미지 합계 한도 ${mib(limits.imageCheck.total)}`;
    if (detail) return { file, kind, rejected: true, status: 'fail',
      message: detail } satisfies Entry;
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
      entry.status = verdict(size, entry.kind, check);
    }
  } catch (error) {
    checkSignal(signal);
    entry.rejected = true;
    entry.status = 'fail';
    if (tool === 'check') {
      const wording = entry.kind === 'image' ? '파일을 읽는 중 오류가 발생했습니다.' : '영상 데이터를 읽을 수 없습니다.';
      entry.message = wording;
    }
    entry.error = errorText(error);
  }
}

async function prepareEntry(entry: Entry, signal: AbortSignal) {
  const options = { ...(entry.options ?? settings) };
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
  checkSignal(signal);
  renderEntry(entry);
}

async function drainPreviews() {
  if (previewEntry) return;
  while (previewQueue.size) {
    const entry = previewQueue.values().next().value!;
    previewQueue.delete(entry);
    previewEntry = entry;
    const controller = new AbortController();
    previewController = controller;
    try {
      await prepareEntry(entry, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) announce(errorText(error));
    } finally {
      previewEntry = undefined;
      previewController = undefined;
    }
  }
  sync();
}

function updateImages(items: Entry[], options: Options) {
  if (active) return;
  for (const entry of items) {
    if (entry.options && (Object.keys(options) as (keyof Options)[]).every(key => entry.options![key] === options[key])) continue;
    if (entry === previewEntry) previewController?.abort();
    entry.options = { ...options };
    entry.output = undefined;
    entry.preview = undefined;
    entry.description = undefined;
    entry.error = undefined;
    previewQueue.add(entry);
    renderEntry(entry);
  }
  sync();
  void drainPreviews();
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
  resetViews();
  entries = intake(files);
  if (tool === 'check') reviewEntries = entries;
  for (const entry of entries) {
    if (isImage()) entry.options = { ...settings };
    renderEntry(entry);
  }
  await run(async signal => {
    const pending = entries.filter(entry => !entry.rejected);
    for (const [index, entry] of pending.entries()) {
      announce(`파일 확인 중… ${index + 1}/${pending.length}`);
      await inspect(entry, signal);
      renderEntry(entry);
    }
    if (tool !== 'check') {
      announce('예상 결과 확인 중…');
      showOptions();
      for (const field of optionsPanel.querySelectorAll('fieldset')) field.disabled = true;
      for (const entry of entries.filter(accepted)) await prepareEntry(entry, signal);
    }
    announce(`파일 ${entries.length}개 확인 완료`);
  });
}

function optionsChanged() {
  showOptions();
  if (!isVideo()) { sync(); return; }
  const entry = entries.find(accepted);
  if (!entry) return;
  entry.output = undefined;
  void run(async signal => {
    await prepareEntry(entry, signal);
    announce('변환 설정을 적용했습니다.');
  });
}

function temporaryDownload(blob: Blob, name: string) {
  releaseDownload?.();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  const release = () => {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    releaseDownload = undefined;
  };
  const timer = setTimeout(release, 60_000);
  releaseDownload = release;
}

function uniqueName(base: string, names: Set<string>) {
  let name = base;
  for (let duplicate = 2; names.has(name.toLowerCase()); duplicate++) {
    name = base.replace(/\.[^.]+$/, match => `_${duplicate}${match}`);
  }
  names.add(name.toLowerCase());
  return name;
}

async function imageOutputs(signal: AbortSignal, items = entries) {
  const pending = items.filter(entry => entry.image && accepted(entry) && !entry.error && !entry.output);
  const existing = outputEntries();
  const names = new Set(existing.map(output => output.name.toLowerCase()));
  let total = existing.reduce((sum, output) => sum + output.blob.size, 0);
  for (const [index, entry] of pending.entries()) {
    announce(`이미지 준비 중… ${index + 1}/${pending.length}`);
    try {
      const options = entry.options!;
      const suffix = options.mode === 'pad' ? `_${options.color}_padding` : '';
      const info = entry.image!;
      const blob = await mediaJob<Blob>({ action: 'render-image', file: entry.file, info, options, preview: false }, signal, limits.image.timeout);
      if (total + blob.size > limits.image.results) throw new Error(`이미지 결과 합계 한도 ${mib(limits.image.results)}를 넘었습니다. 파일을 나누어 처리해 주세요.`);
      entry.output = { blob, name: uniqueName(outputName(entry.file.name, options.target, suffix, info.type), names) };
      total += blob.size;
    } catch (error) {
      checkSignal(signal);
      entry.error = errorText(error);
    }
    renderEntry(entry);
    sync();
  }
  announce(`이미지 ${outputEntries().length}개 다운로드 준비 완료`);
}

function startConversion() {
  void run(async signal => {
    const options = { ...settings };
    if (isImage()) {
      await imageOutputs(signal);
    } else {
      const entry = entries.find(item => item.video && accepted(item) && !item.error);
      if (!entry?.video) return;
      entry.output = undefined;
      renderEntry(entry);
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
        renderEntry(entry);
        announce('영상 다운로드 준비 완료');
      } catch (error) {
        checkSignal(signal);
        entry.description = '변환에 실패했습니다. 파일과 설정을 확인한 뒤 다시 시도해 주세요.';
        throw error;
      }
    }
  });
}

const thumbnail = get('thumbnail');
const workspace = get('tool-title').closest('section')!;
let thumbnailGeneration = 0;
let closeThumbnail: (() => void) | undefined;
async function openThumbnail(file?: File) {
  if (!thumbnail.hidden || active || previewEntry || previewQueue.size) return;
  const generation = ++thumbnailGeneration;
  for (const preview of results.querySelectorAll<HTMLDetailsElement>('.media-compare[open]')) preview.open = false;
  workspace.hidden = true;
  thumbnail.hidden = false;
  for (const button of tools.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    if (button.dataset.tool === 'thumbnail') button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  try {
    const { mount } = await import('./thumbnail/studio');
    if (generation === thumbnailGeneration) closeThumbnail = mount(thumbnail, file);
  } catch {
    if (generation === thumbnailGeneration) thumbnail.textContent = '썸네일 제작기를 불러오지 못했습니다. 메뉴를 다시 열어 주세요.';
  }
}

tools.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-tool]');
  if (!button) return;
  if (button.dataset.tool === 'thumbnail') { void openThumbnail(); return; }
  if (!thumbnail.hidden) {
    thumbnailGeneration++;
    closeThumbnail?.();
    closeThumbnail = undefined;
    thumbnail.hidden = true;
    workspace.hidden = false;
    tools.querySelector('[data-tool=thumbnail]')!.removeAttribute('aria-current');
    button.setAttribute('aria-current', 'page');
  }
  setTool(button.dataset.tool as Tool);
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
cancel.addEventListener('click', () => {
  active?.abort();
  if (tool === 'check') {
    for (const entry of entries.filter(item => !item.status)) {
      entry.rejected = true;
      entry.message = '검수가 중단되었습니다.';
    }
  }
});
clear.addEventListener('click', () => {
  input.value = '';
  resetViews();
  if (tool === 'check') reviewEntries = [];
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
  temporaryDownload(blob, '수정_이미지.zip');
  announce(`이미지 ${files.length}개를 ZIP으로 저장했습니다.`);
}));
window.addEventListener('pagehide', () => {
  active?.abort();
  releaseDownload?.();
});

showOptions();
sync();
