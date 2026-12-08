import './studio.css';
import { mediaJob } from '../jobs';
import type { ImageInfo } from '../media';
import { limits, mib } from '../settings';
import { defaults, loadAssets, render, templates, type Settings } from './render';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function settingsPanel(settings: Settings, change: () => void) {
  const panel = element('fieldset');
  panel.className = 'thumb-settings';
  const add = (name: string, input: HTMLElement) => {
    const label = element('label', name);
    label.append(input);
    panel.append(label);
  };
  const ratio = element('select');
  for (const key of Object.keys(templates)) ratio.add(new Option(key, key));
  ratio.value = settings.ratio;
  ratio.onchange = () => { settings.ratio = ratio.value as Settings['ratio']; change(); };
  add('출력 비율', ratio);
  for (const [key, name] of [['top', '상단 그라데이션'], ['bottom', '하단 그라데이션']] as const) {
    const input = element('input');
    input.type = 'checkbox';
    input.checked = settings[key];
    input.onchange = () => { settings[key] = input.checked; change(); };
    add(name, input);
  }
  for (const [key, name, min, max] of [
    ['strength', '그라데이션 강도', 0, 255], ['shadow', '제목 그림자', 0, 255],
    ['zoom', '이미지 확대 (%)', 100, 200], ['x', '가로 위치 (%)', 0, 100], ['y', '세로 위치 (%)', 0, 100],
  ] as const) {
    const input = element('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.value = String(settings[key]);
    input.setAttribute('aria-label', name);
    const group = element('span');
    const value = element('output', input.value);
    group.append(input, value);
    input.oninput = () => { settings[key] = Number(input.value); value.value = input.value; change(); };
    add(name, group);
  }
  return panel;
}

interface Source { image?: ImageBitmap; name?: string; version: number }
interface Draft {
  index: number; source: Source; custom?: Settings; card: HTMLElement; title: HTMLTextAreaElement;
  canvas: HTMLCanvasElement; save: HTMLButtonElement; notice: HTMLElement; filename: HTMLElement;
}
export function mount(host: HTMLElement, initialFile?: File) {
  const lifetime = new AbortController();
  const common = { ...defaults };
  const shared: Source = { version: 0 };
  const drafts: Draft[] = [];
  const pending = new Set<Draft>();
  const urls = new Map<string, ReturnType<typeof setTimeout>>();
  let queue = Promise.resolve();
  let expanded = false;
  let frame = 0;
  let logo: HTMLImageElement | undefined;
  const status = element('p');
  status.setAttribute('role', 'status');
  const error = (e: unknown) => { if (!lifetime.signal.aborted) status.textContent = e instanceof Error ? e.message : String(e); };
  function draw(d: Draft) {
    const source = d.source.image ? d.source : shared;
    const settings = d.custom ?? common;
    d.filename.textContent = source.name ?? '이미지를 선택하세요';
    const ready = Boolean(source.image && logo);
    d.canvas.hidden = !ready;
    d.save.disabled = !ready;
    if (source.image && logo) {
      d.notice.textContent = render(d.canvas, source.image, logo, d.title.value, settings)
        ? '문구가 이미지 영역을 넘습니다. 줄바꿈이나 문구 길이를 확인하세요.' : '';
    } else d.notice.textContent = '';
  }
  function refresh(items = drafts) {
    for (const d of items) if (!d.card.hidden) { pending.add(d); d.save.disabled = true; }
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      for (const d of pending) {
        if (!d.card.hidden) {
          try { draw(d); } catch (e) { d.save.disabled = true; error(e); }
        }
      }
      pending.clear();
    });
  }
  function load(source: Source, file: File) {
    const version = ++source.version;
    const live = () => !lifetime.signal.aborted && source.version === version;
    status.textContent = file.name + ' 확인 중…';
    queue = queue.then(async () => {
      if (!live()) return;
      if (file.size > limits.image.file) throw new Error(`${file.name} · ${mib(file.size)} (한도 ${mib(limits.image.file)})`);
      const info = await mediaJob<ImageInfo>({ action: 'inspect-image', file, converting: true }, lifetime.signal, limits.metadata.timeout);
      if (!live()) return;
      const pixels = [shared, ...drafts.map(d => d.source)].reduce((n, item) =>
        n + (item !== source && item.image ? item.image.width * item.image.height : 0), info.width * info.height);
      if (pixels > 32_000_000) throw new Error('원본과 개별 이미지 합계는 32 MP까지 사용할 수 있습니다.');
      const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (!live()) { image.close(); return; }
      source.image?.close();
      source.image = image;
      source.name = file.name;
      status.textContent = info.animated ? '애니메이션 이미지는 첫 프레임을 사용합니다.' : '';
      refresh(drafts.filter(d => d.source === source || (source === shared && !d.source.image)));
    }).catch(e => { if (live()) error(e); });
  }
  function picker(source: Source, text: string) {
    const label = element('label', text);
    label.className = 'thumb-picker';
    const input = element('input');
    input.type = 'file';
    input.accept = '.jpg,.jpeg,.png,.webp';
    input.onchange = () => { const file = input.files?.[0]; input.value = ''; if (file) load(source, file); };
    const button = element('span', '파일 선택');
    button.className = 'button';
    button.setAttribute('aria-hidden', 'true');
    input.className = 'visually-hidden';
    label.append(button, input);
    return label;
  }

  const heading = element('h2', '썸네일 제작');
  const disclaimer = '※ 해당 이미지는 썸네일 미리보기이며, 실제 게재 디자인과 일부 차이가 있을 수 있습니다. 최종 썸네일은 패스트페이퍼 디자인 가이드에 맞춰 제작 후 광고 게재 시안과 함께 전달드립니다.';
  const guideNotice = element('p', disclaimer);
  guideNotice.className = 'secondary';
  const drop = element('div');
  drop.className = 'drop thumb-drop';
  drop.append(picker(shared, '공통 원본 이미지 선택'), element('span', '이미지를 여기에 놓으세요 · JPG, PNG, WebP · 30 MiB 이하'));
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('dragging'); };
  drop.ondragleave = () => drop.classList.remove('dragging');
  drop.ondrop = e => {
    e.preventDefault(); drop.classList.remove('dragging');
    if (e.dataTransfer?.files.length === 1) load(shared, e.dataTransfer.files[0]);
    else status.textContent = '공통 원본 이미지를 한 개 선택해 주세요.';
  };
  const panel = settingsPanel(common, () => refresh(drafts.filter(d => !d.custom)));
  const sharedSettings = element('section');
  sharedSettings.className = 'thumb-common';
  sharedSettings.append(element('h3', '공통 설정'), panel);
  const cards = element('div');
  cards.className = 'thumb-drafts';
  const toolbar = element('div');
  toolbar.className = 'thumb-toolbar';
  const toggle = element('button', '추가 시안 펼치기');
  toggle.setAttribute('aria-expanded', 'false');
  const assetStatus = element('p', '전용 폰트와 로고를 불러오는 중…');
  assetStatus.setAttribute('role', 'status');
  const sidebar = element('div');
  sidebar.className = 'thumb-sidebar';
  sidebar.append(drop, sharedSettings, guideNotice);
  const stage = element('div');
  stage.className = 'thumb-stage';
  toolbar.append(element('h3', '시안 작업'), toggle);
  stage.append(toolbar, assetStatus, status, cards);
  const layout = element('div');
  layout.className = 'thumb-layout';
  layout.append(sidebar, stage);
  host.replaceChildren(heading, layout);
  function addDraft(index: number) {
    const card = element('article');
    card.className = 'thumb-card';
    const canvas = element('canvas');
    canvas.width = canvas.height = 1;
    canvas.hidden = true;
    canvas.setAttribute('aria-label', `시안 ${index} 미리보기`);
    const preview = element('div');
    preview.className = 'thumb-preview';
    const filename = element('p');
    preview.append(canvas, filename);
    const editor = element('div');
    editor.className = 'thumb-editor';
    const title = element('textarea');
    title.rows = 3;
    title.maxLength = 500;
    const label = element('label', '제목 문구');
    label.append(title);
    const notice = element('p');
    notice.setAttribute('role', 'status');
    const save = element('button', 'PNG 다운로드');
    save.className = 'primary';
    save.disabled = true;
    const d: Draft = { index, source: { version: 0 }, card, canvas, filename, title, notice, save };
    drafts.push(d);
    title.oninput = () => refresh([d]);
    const copy = element('button', '문구 복사');
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(title.value); status.textContent = `시안 ${index} 문구를 복사했습니다.`; }
      catch { title.focus(); title.select(); status.textContent = '선택한 문구를 직접 복사해 주세요.'; }
    };
    save.onclick = () => {
      const ratio = (d.custom ?? common).ratio.replace(':', 'x');
      canvas.toBlob(blob => {
        if (lifetime.signal.aborted) return;
        if (!blob) { error('PNG를 만들 수 없습니다.'); return; }
        const link = element('a');
        link.href = URL.createObjectURL(blob);
        link.download = `썸네일_시안${index}_${ratio}.png`;
        document.body.append(link); link.click(); link.remove();
        const url = link.href;
        urls.set(url, setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); }, 1000));
      }, 'image/png');
    };
    const actions = element('div');
    actions.className = 'actions';
    actions.append(save, copy);
    const advanced = element('details');
    const own = element('input'); own.type = 'checkbox';
    const ownLabel = element('label', '시안별 설정 사용'); ownLabel.prepend(own);
    const controls = element('div');
    own.onchange = () => {
      d.custom = own.checked ? { ...common } : undefined;
      controls.replaceChildren(...(d.custom ? [settingsPanel(d.custom, () => refresh([d]))] : []));
      refresh([d]);
    };
    const reset = element('button', '공통 원본 사용');
    reset.onclick = () => { d.source.version++; d.source.image?.close(); d.source.image = undefined; refresh([d]); };
    advanced.append(element('summary', '시안별 설정·이미지'), picker(d.source, '시안 이미지 교체'), reset, ownLabel, controls);
    const downloadNotice = element('p', disclaimer);
    downloadNotice.className = 'secondary';
    editor.append(label, notice, advanced, actions, downloadNotice);
    card.append(element('h4', `시안 ${index}`), preview, editor);
    card.hidden = index > 1;
    cards.append(card);
  }
  for (let i = 1; i <= 3; i++) addDraft(i);
  toggle.onclick = () => {
    expanded = !expanded;
    cards.classList.toggle('is-expanded', expanded);
    for (const d of drafts.slice(1)) {
      d.card.hidden = !expanded;
      if (!expanded) { pending.delete(d); d.canvas.width = d.canvas.height = 1; }
    }
    toggle.textContent = expanded ? '추가 시안 접기' : '추가 시안 펼치기';
    toggle.setAttribute('aria-expanded', String(expanded));
    if (expanded) refresh(drafts.slice(1));
  };
  refresh();
  loadAssets().then(value => {
    if (!lifetime.signal.aborted) { logo = value; assetStatus.remove(); refresh(); }
  }).catch(() => { assetStatus.textContent = '전용 폰트 또는 로고를 불러올 수 없습니다. 메뉴를 다시 열어 주세요.'; });
  if (initialFile) load(shared, initialFile);
  return () => {
    lifetime.abort();
    cancelAnimationFrame(frame);
    for (const [url, timer] of urls) { clearTimeout(timer); URL.revokeObjectURL(url); }
    shared.image?.close();
    for (const d of drafts) { d.source.image?.close(); d.canvas.width = d.canvas.height = 1; }
    host.replaceChildren();
  };
}
