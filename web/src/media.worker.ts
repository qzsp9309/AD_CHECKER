import type { Options } from './rules';
import type { ImageInfo, VideoInfo } from './media';
import { checkDimensions } from './media';
import { geometry } from './rules';
import { limits, mib } from './settings';

export type MediaRequest =
  | { action: 'inspect-image'; file: File; converting: boolean }
  | { action: 'inspect-video'; file: File }
  | { action: 'render-image'; file: File; info: ImageInfo; options: Options; preview: boolean }
  | { action: 'zip'; files: { name: string; blob: Blob }[] };

async function decodeImage(file: File, type: ImageInfo['type']) {
  const mime = type === 'jpg' ? 'image/jpeg' : `image/${type}`;
  return createImageBitmap(file.slice(0, file.size, mime), { imageOrientation: 'from-image' });
}

async function inspectImage(file: File, converting: boolean): Promise<ImageInfo> {
  const { imageSize } = await import('image-size');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { width, height, type } = imageSize(bytes);
  if (type !== 'jpg' && type !== 'png' && type !== 'webp') throw new Error('지원하지 않는 이미지 형식입니다.');
  checkDimensions({ width, height }, converting ? limits.image.pixels : limits.imageCheck.pixels,
    converting ? limits.image.side : Infinity, '원본');
  // The decoder gives oriented dimensions for EXIF, including mirrored orientations.
  const bitmap = await decodeImage(file, type);
  try {
    if (type === 'png') verifyPng(bytes);
    if (type === 'jpg') {
      let marker = bytes.length - 1;
      while ((marker = bytes.lastIndexOf(0xd9, marker)) > 0 && bytes[marker - 1] !== 0xff) marker--;
      if (marker <= 0) throw new Error('JPEG 종료 마커가 없습니다.');
    }
    if (type === 'webp' && new DataView(bytes.buffer).getUint32(4, true) + 8 > bytes.length) {
      throw new Error('WebP 파일이 잘렸거나 손상되었습니다.');
    }
    const animated = type === 'webp' && bytes[12] === 86 && bytes[15] === 88 && Boolean(bytes[20] & 2);
    return { width: bitmap.width, height: bitmap.height, type, animated };
  } finally {
    bitmap.close();
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function verifyPng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = view.getUint32(start);
    const end = start + 8 + length;
    if (end + 4 > bytes.length) break;
    let crc = 0xffffffff;
    for (let index = start + 4; index < end; index++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 255];
    }
    if ((~crc >>> 0) !== view.getUint32(end)) throw new Error('PNG 파일의 데이터가 손상되었습니다.');
    if (length === 0 && view.getUint32(start + 4) === 0x49454e44) return;
    start = end + 4;
  }
  throw new Error('PNG 파일이 잘렸거나 종료 정보가 없습니다.');
}

export async function inspectVideo(file: Blob): Promise<VideoInfo> {
  const [{ default: mediaInfo }, { default: wasm }] = await Promise.all([
    import('mediainfo.js'), import('mediainfo.js/MediaInfoModule.wasm?url'),
  ]);
  const parser = await mediaInfo({ format: 'object', chunkSize: 64 * 1024, locateFile: () => wasm });
  let bytesRead = 0;
  try {
    const result = await parser.analyzeData(file.size, async (size, offset) => {
      if (bytesRead + size > limits.metadata.bytes) {
        throw new Error(`영상 메타데이터 읽기 한도(${mib(limits.metadata.bytes)})를 넘었습니다.`);
      }
      bytesRead += size;
      return new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    });
    const tracks = result.media?.track ?? [];
    const video = tracks.find(track => track['@type'] === 'Video' && track.Width && track.Height);
    const general = tracks.find(track => track['@type'] === 'General');
    if (video?.['@type'] !== 'Video' || !/^(MPEG-4|AVI|QuickTime)$/i.test(general?.Format ?? '')) {
      throw new Error('MP4·MOV·AVI 영상 정보를 확인할 수 없습니다.');
    }
    const audio = tracks.find(track => track['@type'] === 'Audio');
    const audioCompatible = !audio || (audio.Format === 'AAC'
      && /(^|\s|,)LC($|\s|,)/.test(`${audio.Format_Profile ?? ''} ${audio.Format_AdditionalFeatures ?? ''}`));
    const originalsOnly = tracks.every(track => track['@type'] === 'General'
      || track === video || track === audio);
    const originalMp4 = general?.Format === 'MPEG-4' && general?.IsStreamable === 'Yes'
      && video.CodecID === 'avc1' && video.BitDepth === 8 && video.ChromaSubsampling === '4:2:0'
      && video.ScanType === 'Progressive' && audioCompatible && originalsOnly;
    const rotation = Number(video.Rotation ?? 0);
    const swapped = Math.round(rotation) % 180 === 90 || Math.round(rotation) % 180 === -90;
    if (!video.Width || !video.Height) throw new Error('영상 해상도를 확인할 수 없습니다.');
    return {
      width: swapped ? video.Height : video.Width,
      height: swapped ? video.Width : video.Height,
      duration: Number(general?.Duration ?? video.Duration ?? 0),
      fps: Number(video.FrameRate ?? 0),
      codec: video.Format ?? '',
      aspect: Number(video.PixelAspectRatio ?? 0),
      rotation,
      originalMp4,
    };
  } finally {
    parser.close();
  }
}

async function renderImage(file: File, info: ImageInfo, options: Options, preview: boolean) {
  const output = geometry(info, options);
  checkDimensions(output, limits.image.pixels, limits.image.side, '결과');
  if (!preview && output.unchanged) return file;
  const bitmap = await decodeImage(file, info.type);
  const scale = preview ? Math.min(1, 480 / output.width, 480 / output.height) : 1;
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(output.width * scale)),
    Math.max(1, Math.round(output.height * scale)));
  try {
    const context = canvas.getContext('2d', { willReadFrequently: !preview && info.type !== 'png' });
    if (!context) throw new Error('이미지 캔버스를 초기화할 수 없습니다.');
    context.scale(scale, scale);
    if (options.mode === 'pad' && !output.unchanged) {
      context.fillStyle = options.color;
      context.fillRect(0, 0, output.width, output.height);
    }
    const sign = options.mode === 'crop' ? -1 : 1;
    context.drawImage(bitmap, sign * output.x, sign * output.y);
    if (preview || info.type === 'png') return await canvas.convertToBlob({ type: 'image/png' });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    if (info.type === 'jpg') {
      const { default: encode } = await import('@jsquash/jpeg/encode.js');
      const buffer = await encode(pixels, {
        quality: 100, auto_subsample: false, chroma_subsample: 1, progressive: false,
      });
      return new Blob([buffer], { type: 'image/jpeg' });
    }
    const { default: encode } = await import('@jsquash/webp/encode.js');
    const buffer = await encode(pixels, { quality: 100, lossless: 1, method: 4, exact: 1 });
    return new Blob([buffer], { type: 'image/webp' });
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 1;
  }
}

async function zipFiles(files: { name: string; blob: Blob }[]) {
  const { Zip, ZipPassThrough } = await import('fflate');
  const pieces: Blob[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, data) => {
    if (error) failure = error;
    else if (data.length) pieces.push(new Blob([Uint8Array.from(data)]));
  });
  for (const { name, blob } of files) {
    const member = new ZipPassThrough(name);
    zip.add(member);
    const reader = blob.stream().getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        member.push(value);
      }
      member.push(new Uint8Array(), true);
    } finally {
      reader.releaseLock();
    }
  }
  zip.end();
  if (failure) throw failure;
  return new Blob(pieces, { type: 'application/zip' });
}

self.onmessage = async ({ data }: MessageEvent<MediaRequest>) => {
  try {
    let value: unknown;
    switch (data.action) {
      case 'inspect-image': value = await inspectImage(data.file, data.converting); break;
      case 'inspect-video': value = await inspectVideo(data.file); break;
      case 'render-image': value = await renderImage(data.file, data.info, data.options, data.preview); break;
      case 'zip': value = await zipFiles(data.files); break;
    }
    self.postMessage({ value });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
