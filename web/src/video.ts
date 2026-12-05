import { FFmpeg } from '@ffmpeg/ffmpeg';
import { coreURL, wasmParts } from './core.generated';
import { checkSignal } from './jobs';
import { checkVideoSize, type VideoInfo } from './media';
import { geometry, type Options } from './rules';
import { extension, limits, mib } from './settings';

type Stream = {
  index: number; codec_type: string; codec_name?: string; pix_fmt?: string; profile?: string;
  width?: number; height?: number; sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
  tags?: { rotate?: string };
};
type Probe = { streams: Stream[]; format?: { duration?: string; format_name?: string } };

function videoStream(probe: Probe) {
  const video = probe.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new Error('영상 트랙의 해상도를 확인할 수 없습니다.');
  const rotation = Number(video.side_data_list?.find(data => data.rotation != null)?.rotation ?? video.tags?.rotate ?? 0);
  const swapped = Math.abs(Math.round(rotation) % 180) === 90;
  return { video, width: swapped ? video.height : video.width, height: swapped ? video.width : video.height, rotation };
}

async function probe(engine: FFmpeg, file: string): Promise<Probe> {
  const output = '/probe.json';
  const code = await engine.ffprobe(['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file, '-o', output], 20_000);
  // This core leaves its return code at -1 on successful ffprobe calls.
  // Require a fresh, valid JSON file before accepting a probe.
  try {
    const text = await engine.readFile(output, 'utf8');
    await engine.deleteFile(output);
    const result: Probe = JSON.parse(String(text));
    if (!Array.isArray(result.streams) || !result.streams.length) throw new Error();
    return result;
  } catch {
    throw new Error(`영상 트랙을 확인할 수 없습니다. (코드 ${code})`);
  }
}

export async function convertVideo(
  file: File, info: VideoInfo, options: Options, signal: AbortSignal,
  report: (message: string, progress?: number) => void,
) {
  const proposed = geometry(info, options, true);
  checkVideoSize(info, proposed);
  checkSignal(signal);
  const engine = new FFmpeg();
  const load = new AbortController();
  const abort = () => { load.abort(); engine.terminate(); };
  signal.addEventListener('abort', abort, { once: true });
  let url: string | undefined;
  const loadTimer = setTimeout(abort, limits.video.loadTimeout);
  let recentError = '';
  engine.on('log', ({ message }) => { recentError = message; });
  try {
    report('영상 처리 엔진 불러오는 중…');
    const parts = await Promise.all(wasmParts.map(async part => {
      const response = await fetch(part, { signal: load.signal });
      if (!response.ok) throw new Error('영상 처리 파일을 다운로드할 수 없습니다.');
      return response.blob();
    }));
    checkSignal(signal);
    url = URL.createObjectURL(new Blob(parts, { type: 'application/wasm' }));
    await engine.load({ coreURL: new URL(coreURL, location.href).href, wasmURL: url });
    URL.revokeObjectURL(url);
    url = undefined;
    clearTimeout(loadTimer);
    checkSignal(signal);
    report('영상 트랙 확인 중…');
    const source = `/input/source.${extension(file.name)}`;
    const destination = '/result.mp4';
    await engine.createDir('/input');
    const mounted = await engine.mount('WORKERFS' as Parameters<FFmpeg['mount']>[0], {
      blobs: [{ name: source.split('/').at(-1)!, data: file }],
    }, '/input');
    if (!mounted) throw new Error('영상 입력 마운트를 지원하지 않습니다.');
    const sourceProbe = await probe(engine, source);
    const { video, width, height, rotation } = videoStream(sourceProbe);
    const audio = sourceProbe.streams.find(stream => stream.codec_type === 'audio');
    const out = geometry({ width, height }, options, true);
    checkVideoSize({ ...info, width, height }, out);
    const sar = video.sample_aspect_ratio;
    if (sar && !['1:1', '0:1', 'N/A'].includes(sar)) {
      throw new Error(`픽셀 종횡비가 1:1인 영상만 변환할 수 있습니다. (현재 ${sar})`);
    }
    if (Math.round(rotation) % 90) throw new Error(`지원하지 않는 영상 회전 각도입니다. (${rotation}°)`);
    const copyVideo = out.unchanged && video.codec_name === 'h264' && video.pix_fmt === 'yuv420p';
    const copyAudio = !audio || (audio.codec_name === 'aac' && audio.profile === 'LC');
    if (extension(file.name) === 'mp4' && sourceProbe.format?.format_name?.includes('mp4')
      && sourceProbe.streams.length === (audio ? 2 : 1) && copyVideo && copyAudio) {
      return { blob: file, output: out, original: true };
    }
    const args = ['-hide_banner', '-loglevel', 'warning', '-i', source, '-map', `0:${video.index}`];
    if (!out.unchanged) {
      const filter = options.mode === 'crop'
        ? `crop=${out.width}:${out.height}:${out.x}:${out.y}:exact=1`
        : `pad=${out.width}:${out.height}:(ow-iw)/2:(oh-ih)/2:${options.color}`;
      args.push('-vf', filter, '-filter_threads', '1');
    }
    args.push(...(copyVideo ? ['-c:v', 'copy'] : [
      '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-pix_fmt', 'yuv420p',
      '-threads', '1', '-fps_mode', 'passthrough',
    ]));
    if (audio) args.push('-map', `0:${audio.index}`, ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']));
    args.push('-movflags', '+faststart', '-fs', String(limits.video.result), destination);
    const duration = Number(sourceProbe.format?.duration) || info.duration;
    let lastPercent = -1;
    engine.on('progress', ({ time }) => {
      const percent = duration > 0 ? Math.min(99, Math.max(0, Math.floor(time / 10_000 / duration))) : undefined;
      if (percent !== undefined && percent > lastPercent) {
        lastPercent = percent;
        report(copyVideo ? 'MP4로 정리하는 중…' : '영상 변환 중…', percent);
      }
    });
    report(copyVideo ? 'MP4로 정리하는 중…' : '영상 변환 중…');
    const code = await engine.exec(args, limits.video.timeout);
    if (code !== 0) throw new Error(`영상 변환에 실패했거나 시간 제한을 넘었습니다. ${recentError.slice(-240)}`);
    report('결과 영상 검증 중…');
    const resultProbe = await probe(engine, destination);
    const result = videoStream(resultProbe);
    if (result.width !== out.width || result.height !== out.height || result.video.codec_name !== 'h264'
      || Boolean(audio) !== resultProbe.streams.some(track => track.codec_type === 'audio')) {
      throw new Error('결과 영상의 해상도 또는 트랙이 예상과 다릅니다.');
    }
    const rate = (stream: Stream) => {
      const [frames, seconds] = (stream.avg_frame_rate ?? '').split('/').map(Number);
      return frames / seconds;
    };
    const inputFPS = rate(video);
    const outputFPS = rate(result.video);
    if (inputFPS > 0 && outputFPS > 0 && Math.abs(inputFPS - outputFPS) > Math.max(0.05, inputFPS * 0.01)) {
      throw new Error(`결과 프레임률(${outputFPS.toFixed(3)}fps)이 원본(${inputFPS.toFixed(3)}fps)과 다릅니다.`);
    }
    const resultDuration = Number(resultProbe.format?.duration);
    if (!(resultDuration > 0) || (duration > 0 && Math.abs(duration - resultDuration) > 0.5)) {
      throw new Error(`결과 영상 길이가 원본과 다릅니다. 결과 용량 한도 ${mib(limits.video.result)}를 확인해 주세요.`);
    }
    if (await engine.exec(['-v', 'error', '-i', destination, '-frames:v', '1', '-an', '-f', 'null', '-'], 20_000)) {
      throw new Error('결과 영상의 첫 프레임을 디코딩할 수 없습니다.');
    }
    const data = await engine.readFile(destination);
    if (typeof data === 'string' || data.byteLength >= limits.video.result) {
      throw new Error(`결과 영상이 ${mib(limits.video.result)} 한도를 넘었습니다.`);
    }
    // readFile transfers the worker's buffer, so no second Uint8Array allocation is needed.
    const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'video/mp4' });
    return { blob, output: out, original: false };
  } catch (error) {
    checkSignal(signal);
    if (load.signal.aborted) throw new Error('영상 처리 엔진을 불러오는 데 시간이 너무 오래 걸렸습니다.');
    throw error;
  } finally {
    clearTimeout(loadTimer);
    signal.removeEventListener('abort', abort);
    engine.terminate();
    if (url) URL.revokeObjectURL(url);
  }
}
