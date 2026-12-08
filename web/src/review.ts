import { ratioLabel, type Check, type Size, type Status } from './rules';

export type ReviewEntry = {
  file: File; kind?: 'image' | 'video'; image?: Size; video?: Size;
  rejected?: boolean; status?: Status; error?: string; message?: string;
};
const state = (entry: ReviewEntry) => entry.rejected ? 'blocked' : entry.status;
export const targetFor = (entry: ReviewEntry, check: Check) =>
  entry.kind === 'video' && check === 'video' ? '9:16' : '4:5';

export function copyReport(entries: ReviewEntry[], check: Check) {
  if (!entries.length || entries.some(entry => !state(entry))) return '';
  const blocks: string[] = [];
  for (const status of ['fail', 'warn', 'blocked'] as const) {
    const groups = new Map<string, string[]>();
    for (const entry of entries.filter(item => state(item) === status)) {
      const info = entry.image ?? entry.video;
      const key = info && status !== 'blocked' ? `${ratioLabel(info)} → ${targetFor(entry, check)}`
        : entry.message || '파일 정보를 읽을 수 없습니다.';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry.file.name);
    }
    if (!groups.size) continue;
    const intro = { fail: '전달 주신 소재 중 아래 파일은 4:5 규격으로 수정이 필요합니다.',
      warn: '아래 소재는 게재 시 일부가 잘릴 수 있습니다.', blocked: '아래 소재는 검수할 수 없습니다.' }[status];
    blocks.push([intro, ...Array.from(groups, ([key, names]) =>
      `[${key}]\n${names.map(name => '- ' + name).join('\n')}`)].join('\n\n'));
  }
  return blocks.join('\n\n') || '전달 주신 소재 모두 규격 이상 없습니다.';
}

export function renderReview(entries: ReviewEntry[], check: Check, busy: boolean,
  transfer: (kind: 'image' | 'video', files: File[]) => void) {
  const panel = document.getElementById('review')!;
  panel.replaceChildren();
  if (!entries.length) return;
  const labels = { pass: '적합', fail: '수정 필요', warn: '주의', blocked: '검수 불가' };
  const heading = document.createElement('h3');
  heading.textContent = '검수 결과';
  const summary = document.createElement('ul');
  summary.className = 'summary';
  const totals = { pass: 0, fail: 0, warn: 0, blocked: 0 };
  for (const entry of entries) {
    const status = state(entry);
    if (status) totals[status]++;
  }
  for (const [key, label] of Object.entries({ all: '전체', ...labels })) {
    const item = document.createElement('li');
    const count = document.createElement('strong');
    count.textContent = String(key === 'all' ? entries.length : totals[key as keyof typeof totals]);
    item.className = key;
    item.append(label, ' ', count);
    summary.append(item);
  }
  panel.append(heading, summary);
  const images = entries.filter(entry => entry.kind === 'image' && state(entry) === 'fail');
  if (images.length) {
    const button = document.createElement('button');
    button.textContent = `수정 필요 이미지 ${images.length}개 수정`;
    button.disabled = busy;
    button.onclick = () => transfer('image', images.map(entry => entry.file));
    panel.append(button);
  }
  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', '검수 결과 표 스크롤');
  const table = document.createElement('table');
  table.setAttribute('aria-label', '파일별 검수 결과');
  const header = table.createTHead().insertRow();
  for (const label of ['파일명', '검수 상태', '실제 해상도', '현재 비율', '목표 비율', '사유·작업']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    header.append(th);
  }
  const body = table.createTBody();
  for (const entry of entries) {
    const row = body.insertRow();
    const info = entry.image ?? entry.video;
    const status = state(entry);
    const reason = status === 'blocked' ? entry.message || '파일 판독 실패'
      : status === 'warn' ? '게재 시 잘림 가능' : status === 'fail' ? '비율 불일치' : '';
    row.insertCell().textContent = entry.file.name;
    const badge = document.createElement('span');
    badge.className = 'badge ' + (status ?? 'pending');
    badge.textContent = status ? labels[status] : '확인 대기';
    row.insertCell().append(badge);
    for (const value of [info ? `${info.width} × ${info.height}` : '—',
      info ? ratioLabel(info) : '—', entry.kind ? targetFor(entry, check) : '—']) row.insertCell().textContent = value;
    const action = row.insertCell();
    action.textContent = reason;
    if (entry.kind === 'video' && (status === 'fail' || status === 'warn')) {
      const button = document.createElement('button');
      button.textContent = '영상 수정';
      button.disabled = busy;
      button.onclick = () => transfer('video', [entry.file]);
      action.append(' ', button);
    }
  }
  scroll.append(table);
  panel.append(scroll);
}
