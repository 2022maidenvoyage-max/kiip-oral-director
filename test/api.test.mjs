// 통합 테스트: 메모리 스토어 + 구글/AssemblyAI fetch 모킹으로 전체 흐름 검증
import { test } from 'node:test';
import assert from 'node:assert/strict';

/* ── 메모리 Blobs ── */
const mem = new Map();
globalThis.__kiipTestStore = {
  async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
  async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
  async delete(k) { mem.delete(k); },
  async list({ prefix }) { return { blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
};

process.env.SESSION_SECRET = 'test-secret-0123456789abcdef';
process.env.MASTER_USERNAME = 'admin';
process.env.MASTER_PASSWORD = 'masterpw!';
process.env.GOOGLE_CLIENT_ID = 'cid';
process.env.GOOGLE_CLIENT_SECRET = 'csecret';
process.env.ASSEMBLYAI_API_KEY = 'aai-key';

/* ── 외부 API 모킹 ── */
const drive = { folders: new Map(), files: new Map(), seq: 0 };
const aaiJobs = new Map();
const realFetch = globalThis.fetch;
const calls = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const method = init.method || 'GET';
  calls.push(`${method} ${url.host}${url.pathname}`);
  const J = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } });

  if (url.host === 'oauth2.googleapis.com') return J({ access_token: 'gtoken', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive' });
  if (url.host === 'www.googleapis.com') {
    const p = url.pathname;
    if (p === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q');
      const name = q.match(/name='([^']+)'/)[1];
      const parent = q.match(/'([^']+)' in parents/)[1];
      const all = [...drive.folders.values(), ...drive.files.values()];
      return J({ files: all.filter((f) => f.name === name && f.parents[0] === parent) });
    }
    if (p === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(init.body);
      const f = { id: `fold${++drive.seq}`, ...b, mimeType: b.mimeType };
      drive.folders.set(f.id, f);
      return J({ id: f.id });
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      assert.equal(init.headers.origin, 'https://kiip.example');
      const b = JSON.parse(init.body);
      const id = `file${++drive.seq}`;
      drive.files.set(id, { id, name: b.name, parents: b.parents, size: init.headers['x-upload-content-length'], mimeType: b.mimeType });
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/session/${id}` } });
    }
    const m = p.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (m && method === 'GET' && url.searchParams.get('alt') === 'media') {
      return new Response('VIDEODATA', { status: 206, headers: { 'content-type': 'application/octet-stream', 'content-range': 'bytes 0-8/9', 'content-length': '9' } });
    }
    if (m && method === 'GET') {
      if (m[1] === 'rootfolder') return J({ id: 'rootfolder', name: 'KIIP 영상', mimeType: 'application/vnd.google-apps.folder', trashed: false });
      const f = drive.folders.get(m[1]) || drive.files.get(m[1]);
      return f ? J({ ...f, trashed: false }) : J({ error: { message: 'not found' } }, 404);
    }
    if (m && method === 'PATCH') return J({ id: m[1] });
  }
  if (url.host === 'api.assemblyai.com') {
    if (method === 'POST') {
      const b = JSON.parse(init.body);
      assert.equal(b.language_code, 'ko');
      assert.equal(b.speaker_labels, true);
      assert.match(b.audio_url, /^https:\/\/kiip\.example\/media\//);
      const id = `job${aaiJobs.size + 1}`;
      aaiJobs.set(id, { id, status: 'queued', body: b });
      return J({ id, status: 'queued' });
    }
    const id = url.pathname.split('/').pop();
    return J(aaiJobs.get(id));
  }
  throw new Error('unmocked fetch ' + url);
};

const { handle } = await import('../server/routes.mjs');
const { openToken } = await import('../lib/token.js');

const ORIGIN = 'https://kiip.example';
async function call(method, path, { body, cookie, headers = {} } = {}) {
  const res = await handle(
    new Request(ORIGIN + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), origin: ORIGIN, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const sc = res.headers.get('set-cookie');
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : null, headers: res.headers };
}
async function login(u, p) {
  const r = await call('POST', '/api/auth/login', { body: { username: u, password: p } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.cookie;
}

test('전체 흐름: 계정 → 회차 → 업로드 → 자동전사 → 편집 이력', async () => {
  // 로그인 실패/성공
  assert.equal((await call('POST', '/api/auth/login', { body: { username: 'admin', password: 'x' } })).status, 401);
  const M = await login('admin', 'masterpw!');
  assert.equal((await call('GET', '/api/users')).status, 401);

  // 계정 일괄 생성
  const sups = (await call('POST', '/api/users/bulk', { cookie: M, body: { role: 'supervisor', supervisorType: '정', prefix: 'sup', start: 1, count: 2, digits: 2, passwordMode: 'common', password: 'pass1234' } })).data.created;
  assert.deepEqual(sups.map((u) => u.username), ['sup01', 'sup02']);
  const sub = (await call('POST', '/api/users', { cookie: M, body: { role: 'supervisor', supervisorType: '부', username: 'subsup', name: '부감독', password: 'pass1234' } })).data.user;
  const grs = (await call('POST', '/api/users/bulk', { cookie: M, body: { role: 'grader', prefix: 'gr', count: 2, passwordMode: 'random' } })).data.created;
  assert.equal(grs[0].password.length, 8);
  assert.equal((await call('POST', '/api/users/bulk', { cookie: M, body: { role: 'grader', prefix: 'gr', count: 1, passwordMode: 'random' } })).status, 409);

  // 회차 생성 (정감독관 자리에 부감독관 지정 시 거부)
  const examBody = {
    name: '12월 구술', date: '2026-12-05', venue: '본관',
    rooms: [
      { name: '301호', mainSupervisorId: sups[0].id, subSupervisorId: sub.id, groups: [{ name: '1조', examinees: '1001\n1002' }, { name: '2조', examinees: ['1003', '1004'] }] },
      { name: '302호', mainSupervisorId: sups[1].id, groups: [{ name: '1조', examinees: '2001' }] },
    ],
    graderIds: [grs[0].id],
  };
  assert.equal((await call('POST', '/api/exams', { cookie: M, body: { ...examBody, rooms: [{ ...examBody.rooms[0], mainSupervisorId: sub.id }] } })).status, 400);
  const dupNo = structuredClone(examBody);
  dupNo.rooms[1].groups[0].examinees = '1001';
  assert.equal((await call('POST', '/api/exams', { cookie: M, body: dupNo })).status, 400);
  const exam = (await call('POST', '/api/exams', { cookie: M, body: examBody })).data.exam;
  const [r301, r302] = exam.rooms;

  // 감독관 시점: 자기 고사실만
  const S1 = await login('sup01', 'pass1234');
  const S2 = await login('sup02', 'pass1234');
  const SUB = await login('subsup', 'pass1234');
  const e1 = (await call('GET', '/api/exams', { cookie: S1 })).data.exams;
  assert.equal(e1[0].rooms.length, 1);
  assert.equal(e1[0].rooms[0].name, '301호');
  assert.equal(e1[0].graderIds, undefined);

  // 구글 미연결 → 업로드 불가
  const initBody = { examId: exam.id, roomId: r301.id, groupId: r301.groups[0].id, externalMic: true, fileName: 'IMG_0001.MOV', size: 1234, mimeType: 'video/quicktime' };
  assert.equal((await call('POST', '/api/uploads/init', { cookie: S1, body: initBody })).status, 503);

  // 구글 연결 + 폴더 지정
  mem.set('settings/google', JSON.stringify({ refreshToken: 'rt', email: 'hq@example.com' }));
  assert.equal((await call('PUT', '/api/settings/google-folder', { cookie: M, body: { folder: 'https://drive.google.com/drive/folders/rootfolder?usp=sharing' } })).data.rootFolderName, 'KIIP 영상');

  // 권한: 다른 고사실 업로드 불가, 외장마이크 미선택 불가
  assert.equal((await call('POST', '/api/uploads/init', { cookie: S2, body: initBody })).status, 403);
  assert.equal((await call('POST', '/api/uploads/init', { cookie: S1, body: { ...initBody, externalMic: undefined } })).status, 400);

  const init = (await call('POST', '/api/uploads/init', { cookie: S1, body: initBody })).data;
  assert.match(init.uploadUrl, /upload\/session/);
  assert.match(init.driveName, /^2026-12-05_301호_1조_외장마이크_\d{6}_\w{4}\.mov$/);
  const fileId = init.uploadUrl.split('/').pop();
  const folderNames = [...drive.folders.values()].map((f) => f.name);
  assert.deepEqual(folderNames, ['2026-12-05 12월 구술', '301호']);

  // 완료 (driveFileId 없이도 이름으로 확인)
  const done = await call('POST', '/api/uploads/complete', { cookie: S1, body: { uploadId: init.uploadId } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const video = done.data.video;
  assert.equal(video.driveFileId, fileId);
  assert.equal(video.transcript.status, 'queued');

  // 같은 고사실 부감독관은 조회 가능, 다른 고사실 감독관은 불가
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos`, { cookie: SUB })).data.videos.length, 1);
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos/${video.id}`, { cookie: S2 })).status, 403);
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos`, { cookie: S2 })).data.videos.length, 0);
  // 감독관: 다운로드/대본 불가, 재생 URL 가능
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos/${video.id}/media?download=1`, { cookie: SUB })).status, 403);
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: SUB })).status, 403);
  const media = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/media`, { cookie: SUB })).data;
  const tok = await openToken(media.url.split('/')[4], process.env.SESSION_SECRET);
  assert.equal(tok.f, fileId);
  assert.equal(tok.d, 0);

  // 채점자: 배정 회차만
  const G1 = await login(grs[0].username, grs[0].password);
  const G2 = await login(grs[1].username, grs[1].password);
  assert.equal((await call('GET', '/api/exams', { cookie: G2 })).data.exams.length, 0);
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos`, { cookie: G2 })).status, 403);

  // 전사 중: 채점자에게 진행 상태 노출 + 편집 불가
  aaiJobs.get(video.transcript.jobId).status = 'processing';
  const v1 = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}`, { cookie: G1 })).data.video;
  assert.equal(v1.transcript.status, 'queued'); // 60초 이내라 캐시 상태
  assert.equal((await call('PUT', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: G1, body: { baseVersion: 0, segments: [] } })).status, 409);

  // webhook: 잘못된 시크릿 거부 → 올바른 시크릿으로 완료 반영
  Object.assign(aaiJobs.get(video.transcript.jobId), {
    status: 'completed',
    audio_duration: 30,
    utterances: [
      { speaker: 'A', start: 0, end: 4000, text: '이름이 무엇입니까?' },
      { speaker: 'B', start: 4200, end: 8000, text: '제 이름은 응우옌입니다.' },
      { speaker: 'A', start: 8100, end: 12000, text: '어디에서 왔어요?' },
    ],
  });
  assert.equal((await call('POST', '/api/webhooks/assemblyai', { body: { transcript_id: video.transcript.jobId, status: 'completed' }, headers: { 'x-webhook-secret': 'nope' } })).status, 401);
  const { webhookSecret } = await import('../server/transcribe.mjs');
  assert.equal((await call('POST', '/api/webhooks/assemblyai', { body: { transcript_id: video.transcript.jobId, status: 'completed' }, headers: { 'x-webhook-secret': webhookSecret() } })).status, 200);
  // 중복 webhook은 무시 (버전 유지)
  await call('POST', '/api/webhooks/assemblyai', { body: { transcript_id: video.transcript.jobId }, headers: { 'x-webhook-secret': webhookSecret() } });

  const t1 = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: G1 })).data;
  assert.equal(t1.status, 'completed');
  assert.equal(t1.transcript.version, 1);
  assert.equal(t1.transcript.segments.length, 3);
  assert.deepEqual(Object.keys(t1.transcript.speakers), ['A', 'B']);

  // 편집: 내용 + 화자 이름
  const ed = await call('PUT', `/api/exams/${exam.id}/videos/${video.id}/transcript`, {
    cookie: G1,
    body: { baseVersion: 1, segments: [{ id: 's2', text: '제 이름은 응우옌 반 안입니다.' }], speakers: { A: '감독관', B: '응시자1' }, memo: '이름 수정' },
  });
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  assert.equal(ed.data.transcript.version, 2);
  // 오래된 버전 기준 편집은 충돌
  assert.equal((await call('PUT', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: M, body: { baseVersion: 1, segments: [{ id: 's1', text: 'x' }] } })).status, 409);
  // 변경 없음
  assert.equal((await call('PUT', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: G1, body: { baseVersion: 2, segments: [{ id: 's1', text: '이름이 무엇입니까?' }] } })).status, 400);

  const hist = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/history`, { cookie: G1 })).data.history;
  assert.deepEqual(hist.map((x) => [x.version, x.kind]), [[2, 'edit'], [1, 'auto']]);
  assert.equal(hist[0].changes.length, 3); // 텍스트 1 + 화자이름 2
  assert.equal(hist[0].byName.includes(grs[0].username), true);
  const h1 = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/history/1`, { cookie: G1 })).data.entry;
  assert.equal(h1.snapshot.segments[1].text, '제 이름은 응우옌입니다.');

  // 채점자 다운로드 URL
  const dl = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/media?download=1`, { cookie: G1 })).data;
  assert.equal((await openToken(dl.url.split('/')[4], process.env.SESSION_SECRET)).d, 1);

  // 영상이 있는 조/고사실 삭제 불가, 회차 삭제 불가, 배정 계정 삭제 불가
  const noRoom = { ...examBody, rooms: [{ ...examBody.rooms[1], id: r302.id, groups: [{ ...examBody.rooms[1].groups[0], id: r302.groups[0].id }] }] };
  assert.equal((await call('PUT', `/api/exams/${exam.id}`, { cookie: M, body: noRoom })).status, 409);
  assert.equal((await call('DELETE', `/api/exams/${exam.id}`, { cookie: M })).status, 409);
  assert.equal((await call('DELETE', `/api/users/${sups[0].id}`, { cookie: M })).status, 409);

  // 비활성화 → 기존 세션 즉시 무효
  await call('PUT', `/api/users/${sups[1].id}`, { cookie: M, body: { active: false } });
  assert.equal((await call('GET', '/api/auth/me', { cookie: S2 })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { username: 'sup02', password: 'pass1234' } })).status, 401);

  // 비밀번호 초기화
  const reset = (await call('PUT', `/api/users/${sub.id}`, { cookie: M, body: { resetPassword: true } })).data;
  assert.equal((await call('GET', '/api/auth/me', { cookie: SUB })).status, 401);
  const SUB2 = await login('subsup', reset.password);

  // 마스터 재전사 → v3 (retranscribe) — 이력 보존
  const rr = await call('POST', `/api/exams/${exam.id}/videos/${video.id}/transcribe`, { cookie: G1, body: { force: true } });
  assert.equal(rr.status, 409);
  const rm = await call('POST', `/api/exams/${exam.id}/videos/${video.id}/transcribe`, { cookie: M, body: { force: true } });
  assert.equal(rm.status, 200);
  const job2 = rm.data.video.transcript.jobId;
  Object.assign(aaiJobs.get(job2), { status: 'completed', utterances: [{ speaker: 'A', start: 0, end: 1000, text: '재전사' }] });
  await call('POST', '/api/webhooks/assemblyai', { body: { transcript_id: job2 }, headers: { 'x-webhook-secret': webhookSecret() } });
  const t3 = (await call('GET', `/api/exams/${exam.id}/videos/${video.id}/transcript`, { cookie: G1 })).data.transcript;
  assert.equal(t3.version, 3);
  assert.equal(t3.source, 'retranscribe');

  // 영상 삭제: 마스터만 가능
  const vurl = `/api/exams/${exam.id}/videos/${video.id}`;
  assert.equal((await call('DELETE', vurl, { cookie: G1 })).status, 403);
  assert.equal((await call('DELETE', vurl, { cookie: SUB2 })).status, 403);
  const delRes = await call('DELETE', vurl, { cookie: M });
  assert.equal(delRes.status, 200, JSON.stringify(delRes.data));
  assert.equal(delRes.data.driveTrashed, true);
  assert.ok(calls.includes(`PATCH www.googleapis.com/drive/v3/files/${fileId}`));
  assert.equal((await call('GET', vurl, { cookie: M })).status, 404);
  assert.equal((await call('GET', `/api/exams/${exam.id}/videos`, { cookie: G1 })).data.videos.length, 0);
  assert.equal([...mem.keys()].filter((k) => k.startsWith(`tx/${video.id}`) || k.startsWith(`txh/${video.id}/`)).length, 0);
  assert.equal(JSON.parse(mem.get(`deleted/${exam.id}/${video.id}`)).transcriptVersion, 3);
  // 영상이 없어졌으므로 해당 조/고사실 수정·회차 삭제 가능
  assert.equal((await call('PUT', `/api/exams/${exam.id}`, { cookie: M, body: noRoom })).status, 200);
});

test('엣지 함수: 토큰 검증 후 Range 프록시', async () => {
  globalThis.Netlify = { env: { get: (k) => process.env[k] } };
  const { default: edge } = await import('../netlify/edge-functions/media.js');
  const { sealToken } = await import('../lib/token.js');
  const good = await sealToken({ f: 'file9', a: 'gtoken', e: Date.now() + 60e3, d: 1, n: '영상.mp4', m: 'video/mp4' }, process.env.SESSION_SECRET);
  const r = await edge(new Request(`https://kiip.example/media/${good}/x.mp4`, { headers: { range: 'bytes=0-' } }));
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.match(r.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
  assert.equal(await r.text(), 'VIDEODATA');
  const expired = await sealToken({ f: 'file9', a: 'gtoken', e: Date.now() - 1 }, process.env.SESSION_SECRET);
  assert.equal((await edge(new Request(`https://kiip.example/media/${expired}/x.mp4`))).status, 403);
  assert.equal((await edge(new Request(`https://kiip.example/media/garbage/x.mp4`))).status, 403);
});
