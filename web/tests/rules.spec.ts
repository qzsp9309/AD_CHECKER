import { test, expect } from '@playwright/test';
import { matches, geometry, ratioLabel, verdict } from '../src/rules';

test('one pixel review tolerance and advertiser decisions', () => {
  expect(matches({ width: 1081, height: 1350 }, '4:5')).toBe(true);
  expect(matches({ width: 1082, height: 1350 }, '4:5')).toBe(false);
  expect(ratioLabel({ width: 1024, height: 768 })).toBe('1.333:1');
  const size = { width: 1920, height: 1080 };
  expect(verdict('clip.mov', size, 'video', 'video').text).toBe(
    '⚠️ clip.mov: 현재 사이즈가 1920x1080 (16:9)입니다. 9:16 사이즈가 아니므로, 그대로 진행 시 위아래가 잘려 업로드됩니다.');
  expect(verdict('clip.mov', size, 'video', 'carousel').status).toBe('fail');
  expect(verdict('clip.mov', { width: 1080, height: 1920 }, 'video', 'carousel').status).toBe('warn');
});

test('left, right, top, bottom and center crop offsets preserve pixel coordinates', () => {
  const options = { target: '4:5', mode: 'crop', color: 'white', x: 'center', y: 'center' } as const;
  for (const [pos, x, y] of [['start', 0, 0], ['center', 42, 15], ['end', 84, 30]] as const) {
    const horizontal = geometry({ width: 164, height: 100 }, { ...options, x: pos });
    expect(horizontal).toMatchObject({ width: 80, height: 100, x, y: 0 });
    const vertical = geometry({ width: 80, height: 130 }, { ...options, y: pos });
    expect(vertical).toMatchObject({ width: 80, height: 100, x: 0, y });
  }
});
