import type { MediaRequest } from './media.worker';

export function checkSignal(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason;
}

export function mediaJob<T>(request: MediaRequest, signal: AbortSignal, timeout: number): Promise<T> {
  checkSignal(signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const abort = () => fail(signal.reason);
    const timer = setTimeout(() => fail(new Error('작업 제한 시간을 초과했습니다.')), timeout);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.error) return fail(new Error(data.error));
      cleanup();
      resolve(data.value);
    };
    worker.onerror = () => fail(new Error('파일 처리 Worker를 초기화하거나 실행할 수 없습니다.'));
    worker.onmessageerror = () => fail(new Error('파일 처리 결과를 읽을 수 없습니다.'));
    try { worker.postMessage(request); } catch (error) { fail(error); }
  });
}
