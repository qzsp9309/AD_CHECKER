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
  const rows = page.getByRole('list', { name: '파일별 결과' }).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('적합');
  await expect(rows.nth(1)).toContainText('패스트페이퍼 수정 불가');
  await expect(rows.nth(2)).toContainText('90 × 160px · 9:16');
  await expect(rows.nth(3)).toContainText('160 × 90px · 16:9');
  await page.getByRole('button', { name: '검수 결과 전체 복사' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('✅ portrait.png: 이상없음 (80x100, 4:5)');
  expect(copied.split('\n')).toHaveLength(4);
  expect(requests.some(url => url.includes('/core/'))).toBe(false);
  expect(requests.filter(url => !url.startsWith('http://127.0.0.1:4173/'))).toEqual([]);
});

test('image previews, original passthrough, white pad, JPEG 4:4:4, lossless WebP, and ZIP', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '이미지 크롭' }).click();
  await page.locator('#files').setInputFiles(file('portrait.png'));
  await page.getByRole('button', { name: '다운로드 준비' }).click();
  const [original] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '다운로드', exact: true }).click()]);
  expect(readFileSync((await original.path())!)).toEqual(readFileSync(file('portrait.png')));
  await page.getByRole('button', { name: '이미지 여백' }).click();
  await page.getByText('9:16', { exact: true }).click();
  await page.getByText('흰색', { exact: true }).click();
  await page.locator('#files').setInputFiles(['portrait.png', 'portrait.jpg', 'portrait.webp'].map(file));
  await expect(page.getByRole('img')).toHaveCount(3);
  await expect(page.getByText('예상 결과 80 × 142px · 상하 여백').first()).toBeVisible();
  await page.getByRole('button', { name: '다운로드 준비' }).click();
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
  await expect(page.getByText('❌ broken.png: 파일을 읽는 중 오류가 발생했습니다.')).toBeVisible();
  await expect(page.getByText('✅ portrait.png: 이상없음 (80x100, 4:5)')).toBeVisible();
});

test('video cancellation, retry, 60 fps MP4 output, sound and 9:16 padding', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '영상 여백' }).click();
  await page.getByText('9:16', { exact: true }).click();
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
  await expect(page.getByText('100 × 80px · 1.250:1')).toBeVisible();
  await page.getByRole('button', { name: '이미지 크롭' }).click();
  await page.getByText('우측', { exact: true }).click();
  await page.locator('#files').setInputFiles(file('rotated.jpg'));
  await expect(page.getByText('예상 결과 64 × 80px')).toBeVisible();
  await page.getByRole('button', { name: '다운로드 준비' }).click();
  const [result] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '다운로드', exact: true }).click()]);
  expect(probe((await result.path())!).streams[0]).toMatchObject({ width: 64, height: 80 });
});

test('rejects over 100 MiB before metadata parsing, and compatible MP4 skips the transform engine', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto('/');
  await page.getByRole('button', { name: '영상 크롭' }).click();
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
  await page.getByRole('button', { name: '영상 크롭' }).click();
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
