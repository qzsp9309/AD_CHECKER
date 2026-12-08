import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { unzipSync } from 'fflate';

let dir: string;
const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const file = (name: string) => join(dir, name);
const probe = (name: string) => JSON.parse(execFileSync('ffprobe', [
  '-v', 'error', '-show_streams', '-show_format', '-of', 'json', name,
], { encoding: 'utf8' }));

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ad-checker-'));
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=80x100', '-frames:v', '1', '-threads', '1', file('portrait.png'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=60', '-f', 'lavfi', '-i', 'sine=f=1000', '-t', '1.5',
    '-threads', '1', '-c:v', 'libx264', '-c:a', 'aac', file('landscape.mp4'));
  ffmpeg('-display_rotation', '90', '-i', file('landscape.mp4'), '-map', '0:v', '-c', 'copy', file('rotation.mov'));
  ffmpeg('-i', file('landscape.mp4'), '-an', '-c:v', 'mpeg4', '-threads', '1', file('legacy.avi'));
  ffmpeg('-i', file('portrait.png'), '-threads', '1', file('portrait.jpg'));
  ffmpeg('-i', file('portrait.png'), '-threads', '1', file('portrait.webp'));
  const jpeg = readFileSync(file('portrait.jpg'));
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  writeFileSync(file('rotated.jpg'), Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=80x100:r=30', '-t', '1', '-c:v', 'libx264',
    '-threads', '1', '-movflags', '+faststart', file('matching.mp4'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30', '-f', 'lavfi', '-i', 'sine=f=1000',
    '-t', '1', '-c:v', 'mpeg4', '-threads', '1', '-c:a', 'pcm_s16le', file('pcm.avi'));
  writeFileSync(file('oversize.mp4'), '');
  truncateSync(file('oversize.mp4'), 101 * 1024 ** 2);
});

test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('no video engine or other Wasm requests on entry and mixed carousel validation', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '광고 소재 검수' })).toBeVisible();
  expect(requests.filter(url => /\.wasm|\/core\//.test(url))).toEqual([]);
  await page.getByText('캐러셀', { exact: true }).click();
  await page.locator('#files').setInputFiles(['portrait.png', 'landscape.mp4', 'rotation.mov', 'legacy.avi'].map(file));
  const rows = page.locator('#review tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('적합');
  await expect(rows.nth(1)).toContainText('수정 필요');
  await expect(rows.nth(2)).toContainText('90 × 160');
  await expect(rows.nth(3)).toContainText('160 × 90');
  await page.getByRole('button', { name: '검수 결과 복사' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe('전달 주신 소재 중 아래 파일은 4:5 규격으로 수정이 필요합니다.\n\n[16:9 → 4:5]\n- landscape.mp4\n- legacy.avi\n\n아래 소재는 게재 시 일부가 잘릴 수 있습니다.\n\n[9:16 → 4:5]\n- rotation.mov');
  expect(requests.some(url => url.includes('/core/'))).toBe(false);
  expect(requests.filter(url => !url.startsWith('http://127.0.0.1:4173/'))).toEqual([]);
});

test('image previews, original passthrough, white pad, JPEG 4:4:4, lossless WebP, and ZIP', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '이미지 수정', exact: true }).click();
  await page.locator('#files').setInputFiles(file('portrait.png'));
  await page.getByRole('button', { name: '전체 다운로드 준비' }).click();
  const [original] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '다운로드', exact: true }).click()]);
  expect(readFileSync((await original.path())!)).toEqual(readFileSync(file('portrait.png')));
  await page.locator('#options').getByText('여백 추가', { exact: true }).click();
  await page.locator('#options').getByText('9:16', { exact: true }).click();
  await page.locator('#options').getByText('흰색', { exact: true }).click();
  await page.locator('#files').setInputFiles(['portrait.png', 'portrait.jpg', 'portrait.webp'].map(file));
  await expect(page.locator('#results').getByRole('img')).toHaveCount(3);
  await expect(page.getByText('예상 결과 80 × 142px · 상하 여백').first()).toBeVisible();
  await page.getByRole('button', { name: '전체 다운로드 준비' }).click();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'ZIP 일괄 다운로드' }).click()]);
  const members = unzipSync(readFileSync((await zip.path())!));
  expect(Object.keys(members)).toHaveLength(3);
  const jpeg = Buffer.from(members['portrait_9x16_white_padding.jpg']);
  writeFileSync(file('converted.jpg'), jpeg);
  expect(probe(file('converted.jpg')).streams[0]).toMatchObject({ width: 80, height: 142, pix_fmt: 'yuvj444p' });
  expect(Buffer.from(members['portrait_9x16_white_padding.webp']).includes(Buffer.from('VP8L'))).toBe(true);
  const pixels = await page.evaluate(async png => {
    const data = await createImageBitmap(new Blob([Uint8Array.from(png)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(data.width, data.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(data, 0, 0);
    return [Array.from(ctx.getImageData(0, 0, 1, 1).data), Array.from(ctx.getImageData(0, 21, 1, 1).data)];
  }, Array.from(members['portrait_9x16_white_padding.png']));
  expect(pixels[0]).toEqual([255, 255, 255, 255]);
  expect(pixels[1][0]).toBeGreaterThan(248);
});

test('damaged image does not stop other accepted files', async ({ page }) => {
  await page.goto('/');
  await page.locator('#files').setInputFiles([
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('corrupt') },
    { name: 'portrait.png', mimeType: 'image/png', buffer: readFileSync(file('portrait.png')) },
  ]);
  await expect(page.locator('tr').filter({ hasText: 'broken.png' }).getByText('검수 불가')).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: 'portrait.png' }).getByText('적합', { exact:true })).toBeVisible();
});

test('video cancellation, retry, 60 fps MP4 output, sound and 9:16 padding', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation').getByText('영상 수정').click();
  await page.getByText('여백 추가', { exact: true }).click();
  await page.locator('#options').getByText('9:16', { exact: true }).click();
  await page.locator('#files').setInputFiles(file('landscape.mp4'));
  await expect(page.getByText('예상 결과 162 × 288px · 상하 여백')).toBeVisible();
  await page.getByRole('button', { name: '영상 변환 시작' }).click();
  await page.getByRole('button', { name: '작업 취소' }).click();
  await expect(page.getByRole('status')).toHaveText('작업이 취소되었습니다.');
  await page.getByRole('button', { name: '영상 변환 시작' }).click();
  const download = page.getByRole('link', { name: '다운로드', exact: true });
  await expect(download).toBeVisible({ timeout: 60_000 });
  const [result] = await Promise.all([page.waitForEvent('download'), download.click()]);
  const { streams, format } = probe((await result.path())!);
  expect(streams[0]).toMatchObject({ width: 162, height: 288, r_frame_rate: '60/1', codec_name: 'h264' });
  expect(streams[1].codec_name).toBe('aac');
  expect(Number(format.duration)).toBeCloseTo(1.5, 1);
  const native = file('native.mp4');
  ffmpeg('-i', file('landscape.mp4'), '-vf', 'pad=162:288:(ow-iw)/2:(oh-ih)/2:black',
    '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-threads', '1',
    '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', native);
  ffmpeg('-i', (await result.path())!, '-i', native, '-lavfi', `ssim=stats_file=${file('ssim.txt')}`, '-f', 'null', '-');
  const similarities = [...readFileSync(file('ssim.txt'), 'utf8').matchAll(/All:([0-9.]+)/g)]
    .map(match => Number(match[1]));
  expect(similarities).toHaveLength(90);
  const mean = similarities.reduce((sum, similarity) => sum + similarity, 0) / similarities.length;
  console.log(`Native-vs-browser video mean SSIM: ${mean.toFixed(6)}`);
  expect(mean).toBeGreaterThan(0.99);
});

test('image EXIF and crop position', async ({ page }) => {
  await page.goto('/');
  await page.locator('#files').setInputFiles(file('rotated.jpg'));
  await expect(page.getByRole('cell', { name: '100 × 80' })).toBeVisible();
  await page.getByRole('button', { name: '이미지 수정', exact: true }).click();
  await page.getByText('우측', { exact: true }).click();
  await page.locator('#files').setInputFiles(file('rotated.jpg'));
  await expect(page.getByText('예상 결과 64 × 80px')).toBeVisible();
  await page.getByRole('button', { name: '전체 다운로드 준비' }).click();
  const [result] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '다운로드', exact: true }).click()]);
  expect(probe((await result.path())!).streams[0]).toMatchObject({ width: 64, height: 80 });
});

test('rejects over 100 MiB before metadata parsing, and compatible MP4 skips the transform engine', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto('/');
  await page.getByRole('navigation').getByText('영상 수정').click();
  await page.locator('#files').setInputFiles(file('oversize.mp4'));
  await expect(page.getByText('파일 용량 101 MiB · 한도 100 MiB')).toBeVisible();
  expect(requests.some(url => /worker|\.wasm|\/core\//.test(url))).toBe(false);
  await page.locator('#files').setInputFiles(file('matching.mp4'));
  await page.getByRole('button', { name: '영상 변환 시작' }).click();
  const [result] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '다운로드', exact: true }).click()]);
  expect(readFileSync((await result.path())!)).toEqual(readFileSync(file('matching.mp4')));
  expect(requests.some(url => url.includes('/core/'))).toBe(false);
});

test('converts rotated MOV and AVI PCM audio', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation').getByText('영상 수정').click();
  for (const [name, expected] of [['rotation.mov', [88, 110]], ['pcm.avi', [72, 90]]] as const) {
    await page.locator('#files').setInputFiles(file(name));
    await page.getByRole('button', { name: '영상 변환 시작' }).click();
    const link = page.getByRole('link', { name: '다운로드', exact: true });
    await expect(link).toBeVisible({ timeout: 20_000 });
    const [result] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const { streams } = probe((await result.path())!);
    expect(streams[0]).toMatchObject({ width: expected[0], height: expected[1], codec_name: 'h264' });
    if (name.endsWith('.avi')) expect(streams[1].codec_name).toBe('aac');
  }
});

test('grouped review clipboard, summary and original file handoff', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.locator('#files').setInputFiles(file('portrait.png'));
  await page.locator('#copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('전달 주신 소재 모두 규격 이상 없습니다.');
  const images = [
    ['원본 A.jpg', 'rotated.jpg'], ['원본 B.jpg', 'rotated.jpg'], ['C.jpg', 'portrait.jpg'],
  ].map(([name, path]) => ({ name, mimeType: 'image/jpeg', buffer: readFileSync(file(path)) }));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=100x100', '-frames:v', '1', '-threads', '1', file('square.png'));
  await page.locator('#files').setInputFiles([...images,
    { name: '네모.png', mimeType: 'image/png', buffer: readFileSync(file('square.png')) },
    { name: '손상.png', mimeType: 'image/png', buffer: Buffer.from('invalid') }]);
  await page.locator('#copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '전달 주신 소재 중 아래 파일은 4:5 규격으로 수정이 필요합니다.\n\n[5:4 → 4:5]\n- 원본 A.jpg\n- 원본 B.jpg\n\n[1:1 → 4:5]\n- 네모.png\n\n아래 소재는 검수할 수 없습니다.\n\n[파일을 읽는 중 오류가 발생했습니다.]\n- 손상.png');
  await expect(page.locator('.summary')).toContainText('수정 필요 3');
  await page.getByRole('button', { name: '수정 필요 이미지 3개 수정' }).click();
  await expect(page.locator('#results img')).toHaveCount(3);
  await page.getByRole('navigation').getByText('소재 검수').click();
  await expect(page.locator('#review tbody tr')).toHaveCount(5);
});

test('independent image settings, stable sibling previews, mixed downloads and layout', async ({ page }) => {
  const coreRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/core/')) coreRequests.push(request.url()); });
  await page.goto('/');
  await page.locator('[data-tool=image]').click();
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=160x90', '-frames:v', '1', '-threads', '1', file('pattern.png'));
  const buffer = readFileSync(file('pattern.png'));
  await page.locator('#files').setInputFiles(['A.png', 'B.png', 'C.png', 'D.png'].map(name => ({ name, mimeType: 'image/png', buffer })));
  const cards = page.locator('#results li');
  await page.locator('#start').click();
  await expect(cards.locator('a')).toHaveCount(4);
  const old = await cards.nth(0).locator('img').getAttribute('src');
  const oldDownload = await cards.nth(0).locator('a').getAttribute('href');
  await cards.nth(1).getByLabel('좌우 위치').selectOption('end');
  await expect(cards.nth(1).locator('a')).toHaveCount(0);
  await cards.nth(2).getByLabel('수정 방식').selectOption('pad');
  await cards.nth(2).getByLabel('여백 색상').selectOption('white');
  await cards.nth(3).getByLabel('목표 비율').selectOption('9:16');
  await cards.nth(3).getByLabel('수정 방식').selectOption('pad');
  await expect(cards.nth(0).locator('img')).toHaveAttribute('src', old!);
  await expect(cards.nth(0).locator('a')).toHaveAttribute('href', oldDownload!);
  const [single] = await Promise.all([page.waitForEvent('download'), cards.nth(1).getByRole('button', { name: '이 파일 다운로드' }).click()]);
  expect(single.suggestedFilename()).toBe('B_4x5.png');
  await page.locator('#start').click();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.locator('#zip').click()]);
  const members = unzipSync(readFileSync((await zip.path())!));
  expect(Object.keys(members)).toEqual(['A_4x5.png', 'B_4x5.png', 'C_4x5_white_padding.png', 'D_9x16_black_padding.png']);
  for (const [i, bytes] of Object.values(members).entries()) {
    const equal = await cards.nth(i).locator('img').evaluate(async (img: HTMLImageElement, data) => {
      await img.decode();
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const preview = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      ctx.drawImage(bitmap, 0, 0);
      const output = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      return preview.every((value, index) => value === output[index]);
    }, Array.from(bytes));
    expect(equal).toBe(true);
  }
  expect(await cards.nth(0).boundingBox()).toEqual(expect.objectContaining({ y: (await cards.nth(1).boundingBox())!.y }));
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await cards.nth(1).boundingBox())!.y).toBeGreaterThan((await cards.nth(0).boundingBox())!.y);
  await page.locator('#options').getByText('9:16', { exact: true }).click();
  await expect(cards.nth(0).getByLabel('목표 비율')).toHaveValue('4:5');
  await page.getByRole('button', { name: '전체 적용' }).click();
  await expect(cards.nth(0).getByLabel('목표 비율')).toHaveValue('9:16');
  await expect(cards.locator('a')).toHaveCount(0);
  expect(coreRequests).toHaveLength(0);
});

test('transfer rechecks edit limits before loading the video engine', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', r => requests.push(r.url()));
  const large = file('large.mp4');
  writeFileSync(large, readFileSync(file('landscape.mp4')));
  truncateSync(large, 101 * 1024 ** 2);
  await page.goto('/');
  await page.locator('#options').getByText('영상', { exact:true }).click();
  await page.locator('#files').setInputFiles(large);
  await page.locator('#review button').click();
  await expect(page.locator('#results')).toContainText('한도 100 MiB');
  await expect(page.locator('video')).toHaveCount(0);
  expect(requests.some(url => url.includes('/core/'))).toBe(false);
});
