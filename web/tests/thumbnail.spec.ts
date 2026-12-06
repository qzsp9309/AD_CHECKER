import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const fixture = (color: string) => ({
  name: color + '.png', mimeType: 'image/png',
  buffer: execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=360x480',
    '-frames:v', '1', '-threads', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']),
});

test('lazy thumbnail assets, independent drafts, clipboard and full-resolution PNGs', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto('/');
  for (const tool of ['image', 'video', 'check']) await page.locator(`[data-tool=${tool}]`).click();
  const brand = /fastpaperSans|fp_logo_white/;
  expect(requests.some(url => brand.test(url))).toBe(false);
  await page.locator('[data-tool=thumbnail]').click();
  const studio = page.locator('#thumbnail');
  const cards = studio.locator('article');
  await expect(studio.locator('article:visible')).toHaveCount(1);
  await studio.getByLabel('공통 원본 이미지 선택').setInputFiles(fixture('red'));
  const first = cards.nth(0);
  await first.getByLabel('제목 문구').fill('패스트페이퍼\n광고 시안');
  await first.getByRole('button', { name: '문구 복사' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('패스트페이퍼\n광고 시안');
  await studio.getByText('추가 시안 펼치기').click();
  await expect(studio.locator('article:visible')).toHaveCount(3);
  for (const [i, ratio] of ['4:5', '9:16', '1:1'].entries()) {
    const card = cards.nth(i);
    if (i > 0) {
      await card.getByText('시안별 설정·이미지').click();
      await card.getByLabel('시안별 설정 사용').check();
      await card.getByLabel('출력 비율').selectOption(ratio);
      await card.getByLabel('제목 문구').fill('독립 시안 ' + i);
    }
    if (i === 1) {
      await card.getByLabel('시안 이미지 교체').setInputFiles(fixture('blue'));
      await expect(card.locator('.thumb-preview p')).toHaveText('blue.png');
    }
    const save = card.getByRole('button', { name: 'PNG 다운로드' });
    await expect(save).toBeEnabled();
    const canvas = card.locator('canvas');
    const encoded = await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL().split(',')[1]);
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const png = readFileSync((await download.path())!);
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe([1350, 1920, 1080][i]);
    expect(png.equals(Buffer.from(encoded, 'base64'))).toBe(true);
  }
  await studio.getByText('추가 시안 접기').click();
  await studio.getByText('추가 시안 펼치기').click();
  await expect(cards.nth(1).getByLabel('제목 문구')).toHaveValue('독립 시안 1');
  await expect(cards.nth(1).locator('.thumb-preview p')).toHaveText('blue.png');
  await expect(first.locator('.thumb-preview p')).toHaveText('red.png');
  await first.getByLabel('제목 문구').fill('긴 제목 '.repeat(40));
  await expect(first.getByRole('status')).toContainText('영역을 넘습니다');
  expect(requests.filter(url => brand.test(url))).toHaveLength(2);
  expect(requests.some(url => url.includes('/core/'))).toBe(false);
});

test('edited image handoff keeps the original editor and its downloadable result', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-tool=image]').click();
  await page.locator('#files').setInputFiles(fixture('green'));
  await page.locator('#start').click();
  const link = page.locator('#results a[download]');
  const output = await link.getAttribute('download');
  await page.getByRole('button', { name: '썸네일로 사용' }).click();
  await expect(page.locator('.thumb-preview p').first()).toHaveText(output!);
  await page.locator('[data-tool=image]').click();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('download', output!);
});
