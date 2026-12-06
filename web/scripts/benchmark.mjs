import { execFileSync } from 'node:child_process';
import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const MiB = 1024 ** 2;
const cases = [
  { name: 'fhd-30', mib: 30, seconds: 30, fps: 30, target: '4:5', resolution: '1920x1080', output: '1920x2400' },
  { name: 'fhd-60', mib: 60, seconds: 60, fps: 30, target: '9:16', resolution: '1920x1080', output: '1926x3424' },
  { name: 'fhd-100', mib: 100, seconds: 90, fps: 60, target: '9:16', resolution: '1080x1920', output: '1080x1920', encode: true },
  { name: 'fhd-150', mib: 150, seconds: 120, fps: 30, target: '4:5', resolution: '1920x1080', output: '1920x2400' },
  { name: 'fhd-200', mib: 200, seconds: 121, fps: 60, target: '9:16', resolution: '1080x1920', output: '1080x1920', encode: true },
];
const selected = process.argv.slice(2);
const directory = mkdtempSync(join(tmpdir(), 'ad-checker-bench-'));
const browser = await chromium.launch({
  channel: process.env.CHROMIUM_CHANNEL || undefined,
  executablePath: process.env.CHROMIUM_PATH || undefined,
});

function makeFile(sample) {
  const file = join(directory, `${sample.name}.mp4`);
  const source = `testsrc2=s=320x180:r=${sample.fps},pad=${sample.resolution.replace('x', ':')}:(ow-iw)/2:(oh-ih)/2`;
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', source,
    '-f', 'lavfi', '-i', 'sine=f=440', '-t', String(sample.seconds),
    '-threads', '2', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', sample.encode ? 'yuv444p' : 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file]);
  // A valid MP4 free box increases the container size without changing decode complexity.
  const start = statSync(file).size;
  const remaining = sample.mib * MiB - start;
  if (remaining < 8) throw new Error(`Generated fixture exceeds target length: ${sample.name}`);
  const descriptor = openSync(file, 'r+');
  try {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(remaining);
    header.write('free', 4);
    writeSync(descriptor, header, 0, header.length, start);
    ftruncateSync(descriptor, sample.mib * MiB);
  } finally { closeSync(descriptor); }
  return file;
}

try {
  const page = await browser.newPage();
  for (const sample of cases.filter(item => !selected.length || selected.includes(item.name))) {
    const file = makeFile(sample);
    await page.goto(process.env.AD_CHECKER_URL || 'http://127.0.0.1:3000/');
    await page.getByRole('button', { name: '영상 수정' }).click();
    await page.getByText('여백 추가', { exact: true }).click();
    await page.getByText(sample.target, { exact: true }).click();
    await page.locator('#files').setInputFiles(file);
    const start = page.locator('#start');
    const row = page.locator('#results li');
    await row.waitFor();
    await page.locator('#cancel').waitFor({ state: 'hidden', timeout: 30_000 });
    if (!(await start.isVisible())) {
      console.log(JSON.stringify({ ...sample, outcome: 'rejected', detail: await row.innerText() }));
      continue;
    }
    const started = performance.now();
    await start.click();
    await page.locator('#cancel').waitFor({ state: 'hidden', timeout: 32 * 60_000 });
    const link = page.getByRole('link', { name: '다운로드', exact: true });
    const elapsed = (performance.now() - started) / 1000;
    if (!(await link.isVisible())) {
      console.log(JSON.stringify({ ...sample, outcome: 'failed', elapsed, detail: await page.locator('#status').innerText() }));
      process.exitCode = 1;
      continue;
    }
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const path = await download.path();
    const data = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_streams', '-show_format', '-of', 'json', path,
    ], { encoding: 'utf8' }));
    const video = data.streams[0];
    const pass = `${video.width}x${video.height}` === sample.output
      && video.avg_frame_rate === `${sample.fps}/1`
      && Math.abs(Number(data.format.duration) - sample.seconds) < 0.1
      && video.pix_fmt === 'yuv420p' && data.streams[1]?.codec_name === 'aac';
    console.log(JSON.stringify({ ...sample, outcome: pass ? 'passed' : 'mismatch', elapsed,
      actual: { width: video.width, height: video.height, fps: video.avg_frame_rate,
        duration: data.format.duration, size: statSync(path).size, video: video.codec_name, audio: data.streams[1]?.codec_name },
    }));
    if (!pass) process.exitCode = 1;
  }
} finally {
  await browser.close();
  rmSync(directory, { recursive: true, force: true });
}
