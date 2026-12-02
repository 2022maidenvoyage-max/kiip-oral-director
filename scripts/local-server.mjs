// 로컬 미리보기 서버 (외부 서비스 없이 전체 흐름 시연용)
//  - Netlify Blobs → 메모리
//  - Google Drive / AssemblyAI → 모의 응답 (업로드 바이트는 메모리에 저장되어 실제 재생 가능)
// 실행: node scripts/local-server.mjs  →  http://localhost:8888  (마스터: admin / admin1234)
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8888);
const ORIGIN = `http://localhost:${PORT}`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// 배포와 같은 결과물(dist/)을 제공 — 먼저 빌드 (SRC=1 이면 원본 public/ 제공)
if (!process.env.SRC) await import('./build.mjs');
const WEB = path.join(ROOT, process.env.SRC ? 'public' : 'dist');

const mem = new Map();
globalThis.__kiipTestStore = {
  async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
  async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
  async delete(k) { mem.delete(k); },
  async list({ prefix }) { return { blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
};
Object.assign(process.env, {
  SESSION_SECRET: process.env.SESSION_SECRET || 'local-dev-secret-0123456789',
  MASTER_USERNAME: process.env.MASTER_USERNAME || 'admin',
  MASTER_PASSWORD: process.env.MASTER_PASSWORD || 'admin1234',
  GOOGLE_CLIENT_ID: 'mock',
  GOOGLE_CLIENT_SECRET: 'mock',
  ASSEMBLYAI_API_KEY: 'mock',
});
globalThis.Netlify = { env: { get: (k) => process.env[k] } };
mem.set('settings/google', JSON.stringify({ refreshToken: 'mock', email: 'hq@example.com (모의)', connectedAt: new Date().toISOString(), rootFolderId: 'rootfolder', rootFolderName: 'KIIP 구술평가 영상 (모의)' }));

/* ── 모의 외부 API ── */
const drive = new Map(); // id -> {id,name,parents,mimeType,size,data:Buffer[],received}
drive.set('rootfolder', { id: 'rootfolder', name: 'KIIP 구술평가 영상 (모의)', mimeType: 'application/vnd.google-apps.folder', parents: [] });
let seq = 0;
const jobs = new Map();
const realFetch = globalThis.fetch;
const J = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } });

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const method = init.method || 'GET';
  if (url.host === 'oauth2.googleapis.com') return J({ access_token: 'mock', expires_in: 3600 });
  if (url.host === 'www.googleapis.com') {
    const p = url.pathname;
    if (p === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q');
      const name = q.match(/name='((?:\\'|[^'])+)'/)[1].replace(/\\'/g, "'");
      const parent = q.match(/'([^']+)' in parents/)[1];
      return J({ files: [...drive.values()].filter((f) => f.name === name && f.parents[0] === parent && (f.received ?? f.size) == f.size).map(strip) });
    }
    if (p === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(init.body);
      const f = { id: `fold${++seq}`, ...b };
      drive.set(f.id, f);
      console.log(`[drive] 폴더 생성: ${b.name}`);
      return J({ id: f.id });
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(init.body);
      const id = `file${++seq}`;
      drive.set(id, { id, name: b.name, parents: b.parents, mimeType: b.mimeType, size: Number(init.headers['x-upload-content-length']), chunks: [], received: 0 });
      return new Response(null, { status: 200, headers: { location: `${init.headers.origin || ORIGIN}/__mock_upload/${id}` } });
    }
    const m = p.match(/^\/drive\/v3\/files\/([^/]+)$/);
    const f = m && drive.get(m[1]);
    if (m && url.searchParams.get('alt') === 'media') {
      if (!f?.chunks) return J({ error: { message: 'not found' } }, 404);
      const buf = Buffer.concat(f.chunks);
      const range = new Headers(init.headers).get('range');
      if (range) {
        const [, a, b] = range.match(/bytes=(\d+)-(\d*)/);
        const start = Number(a);
        const end = b ? Math.min(Number(b), buf.length - 1) : buf.length - 1;
        return new Response(buf.subarray(start, end + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': String(end - start + 1) } });
      }
      return new Response(buf, { status: 200, headers: { 'content-length': String(buf.length) } });
    }
    if (m && method === 'GET') return f ? J({ ...strip(f), trashed: false }) : J({ error: { message: 'File not found' } }, 404);
    if (m && method === 'PATCH') {
      if (f) f.name = JSON.parse(init.body).name;
      return J({ id: m[1] });
    }
  }
  if (url.host === 'api.assemblyai.com') {
    if (method === 'POST') {
      const id = `job${jobs.size + 1}`;
      jobs.set(id, { id, status: 'queued', at: Date.now() });
      // 12초 뒤 완료 → webhook 호출
      setTimeout(async () => {
        Object.assign(jobs.get(id), { status: 'processing' });
        setTimeout(async () => {
          Object.assign(jobs.get(id), { status: 'completed', audio_duration: 40, utterances: SAMPLE });
          const { handle } = await import('../server/routes.mjs');
          const { webhookSecret } = await import('../server/transcribe.mjs');
          await handle(new Request(`${ORIGIN}/api/webhooks/assemblyai`, { method: 'POST', headers: { 'x-webhook-secret': webhookSecret(), 'content-type': 'application/json' }, body: JSON.stringify({ transcript_id: id, status: 'completed' }) }));
          console.log(`[aai] ${id} 자동전사 완료`);
        }, 8000);
      }, 4000);
      return J({ id, status: 'queued' });
    }
    return J(jobs.get(url.pathname.split('/').pop()));
  }
  if (url.host === 'oauth2.googleapis.com' || url.pathname.includes('revoke')) return J({});
  return realFetch(input, init);
};
const strip = ({ chunks, received, ...f }) => ({ ...f, size: f.size != null ? String(f.size) : undefined });

const SAMPLE = [
  { speaker: 'A', start: 500, end: 3800, text: '안녕하세요. 지금부터 구술평가를 시작하겠습니다. 이름을 말씀해 주세요.' },
  { speaker: 'B', start: 4200, end: 6900, text: '안녕하세요. 제 이름은 응우옌 티 하입니다.' },
  { speaker: 'A', start: 7300, end: 9400, text: '네, 다음 분 이름을 말씀해 주세요.' },
  { speaker: 'C', start: 9800, end: 12500, text: '저는 바트 에르덴입니다. 몽골에서 왔습니다.' },
  { speaker: 'A', start: 13000, end: 17400, text: '이 글을 읽어 보세요. 그리고 한국의 명절에 대해 이야기해 주세요.' },
  { speaker: 'B', start: 18000, end: 26800, text: '한국에서는 설날에 가족들이 모여서 떡국을 먹고 세배를 합니다. 저도 작년에 시댁에서 세배를 했습니다.' },
  { speaker: 'C', start: 27500, end: 35200, text: '추석에는 송편을 만들고 성묘를 갑니다. 몽골에도 차강사르라는 명절이 있습니다.' },
  { speaker: 'A', start: 36000, end: 39000, text: '네, 수고하셨습니다.' },
];

/* ── HTTP 서버 ── */
const { handle } = await import('../server/routes.mjs');
const { default: media } = await import('../netlify/edge-functions/media.js');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.map': 'application/json' };

async function toWeb(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  return new Request(`http://${req.headers.host || `localhost:${PORT}`}` + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
}

async function send(res, r) {
  const headers = {};
  r.headers.forEach((v, k) => (headers[k] = v));
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) headers['set-cookie'] = sc.map((c) => c.replace('; Secure', ''));
  res.writeHead(r.status, headers);
  if (r.body) for await (const c of r.body) res.write(c);
  res.end();
}

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, ORIGIN);
      if (url.pathname.startsWith('/__mock_upload/')) {
        const f = drive.get(url.pathname.split('/').pop());
        const cr = req.headers['content-range'] || '';
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const m = cr.match(/bytes (\d+)-(\d+)\/(\d+)/);
        if (m && Number(m[1]) === f.received) {
          f.chunks.push(Buffer.concat(chunks));
          f.received = Number(m[2]) + 1;
        }
        if (f.received >= f.size) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(strip(f)));
        }
        res.writeHead(308, f.received ? { range: `bytes=0-${f.received - 1}` } : {});
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) return send(res, await handle(await toWeb(req)));
      if (url.pathname.startsWith('/media/')) return send(res, await media(await toWeb(req)));
      const file = path.join(WEB, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
      if (!file.startsWith(WEB)) throw new Error('bad path');
      const data = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.code === 'ENOENT' ? 404 : 500);
      res.end(String(e.message));
    }
  })
  .listen(PORT, '0.0.0.0', () => console.log(`로컬 미리보기: ${ORIGIN}  (마스터 ${process.env.MASTER_USERNAME} / ${process.env.MASTER_PASSWORD})`));
