// Google Drive resumable upload (브라우저 → 드라이브 직접 전송, 청크 단위 · 끊김 시 이어올리기)
const CHUNK = 8 * 1024 * 1024; // 256KB의 배수여야 함
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FatalError extends Error {}

function xhrPut(url, body, headers, onProgress, register) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register?.(xhr);
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => resolve({ status: xhr.status, range: xhr.getResponseHeader('Range'), text: xhr.responseText });
    xhr.onerror = () => reject(new Error('네트워크 오류'));
    xhr.ontimeout = () => reject(new Error('시간 초과'));
    xhr.onabort = () => reject(new FatalError('업로드가 취소되었습니다.'));
    xhr.timeout = 10 * 60e3;
    xhr.send(body);
  });
}

const parseRange = (range) => (range ? Number(range.split('-')[1]) + 1 : 0);

export class ResumableUpload {
  constructor(file, url, { onProgress, onRetry } = {}) {
    this.file = file;
    this.url = url;
    this.onProgress = onProgress || (() => {});
    this.onRetry = onRetry || (() => {});
    this.offset = 0;
    this.xhr = null;
    this.aborted = false;
  }

  abort() {
    this.aborted = true;
    this.xhr?.abort();
  }

  async queryStatus() {
    const r = await xhrPut(this.url, null, { 'Content-Range': `bytes */${this.file.size}` }, null, (x) => (this.xhr = x));
    if (r.status === 200 || r.status === 201) return { done: true, result: safeJson(r.text) };
    if (r.status === 308) return { done: false, offset: parseRange(r.range) };
    if (r.status === 404 || r.status === 410) throw new FatalError('업로드 세션이 만료되었습니다. 처음부터 다시 업로드하세요.');
    throw new Error(`상태 확인 실패 (HTTP ${r.status})`);
  }

  /** 업로드 실행. resume=true면 서버에 저장된 위치부터 이어서 전송 */
  async run(resume = false) {
    this.aborted = false;
    const size = this.file.size;
    if (resume) {
      const st = await this.queryStatus();
      if (st.done) return st.result;
      this.offset = st.offset;
    }
    let failures = 0;
    while (true) {
      if (this.aborted) throw new FatalError('업로드가 취소되었습니다.');
      const start = this.offset;
      const end = Math.min(start + CHUNK, size);
      try {
        const r = await xhrPut(
          this.url,
          this.file.slice(start, end),
          { 'Content-Range': `bytes ${start}-${end - 1}/${size}` },
          (loaded) => this.onProgress(start + loaded, size),
          (x) => (this.xhr = x),
        );
        if (r.status === 200 || r.status === 201) {
          this.onProgress(size, size);
          return safeJson(r.text);
        }
        if (r.status === 308) {
          this.offset = r.range ? parseRange(r.range) : end;
          failures = 0;
          continue;
        }
        if (r.status === 404 || r.status === 410) throw new FatalError('업로드 세션이 만료되었습니다. 처음부터 다시 업로드하세요.');
        throw new Error(`HTTP ${r.status}`);
      } catch (e) {
        if (e instanceof FatalError || this.aborted) throw e;
        // 재시도: 지수 백오프 후 서버의 수신 위치 확인
        while (true) {
          failures++;
          if (failures > 10) throw new Error(`업로드 중 연결이 반복적으로 끊겼습니다 (${e.message}).`);
          this.onRetry(failures);
          await sleep(Math.min(30000, 1000 * 2 ** failures));
          if (this.aborted) throw new FatalError('업로드가 취소되었습니다.');
          try {
            const st = await this.queryStatus();
            if (st.done) return st.result;
            this.offset = st.offset;
            break;
          } catch (qe) {
            if (qe instanceof FatalError) throw qe;
          }
        }
      }
    }
  }
}

function safeJson(t) {
  try {
    return JSON.parse(t);
  } catch {
    return {};
  }
}

/** 업로드 중 화면 꺼짐 방지 (지원 브라우저만) */
export function keepAwake() {
  let lock = null;
  let on = true;
  const req = async () => {
    try {
      if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen');
    } catch {}
  };
  const onVis = () => document.visibilityState === 'visible' && req();
  document.addEventListener('visibilitychange', onVis);
  req();
  return () => {
    on = false;
    document.removeEventListener('visibilitychange', onVis);
    lock?.release().catch(() => {});
  };
}
