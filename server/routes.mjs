import * as db from './db.mjs';
import * as auth from './auth.mjs';
import * as google from './google.mjs';
import * as tx from './transcribe.mjs';
import { HttpError, fail, json, redirect, str, newId, nowIso } from './http.mjs';

const routes = [];
const MASTER = ['master'];
const ANY = ['master', 'supervisor', 'grader'];
const add = (method, path, roles, handler) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, roles, handler });
};

export async function handle(req) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = null;
      if (r.roles !== 'public') {
        user = await auth.currentUser(req);
        if (!user) fail(401, '로그인이 필요합니다.');
        if (!r.roles.includes(user.role)) fail(403, '권한이 없습니다.');
      }
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await req.json().catch(() => ({})) : null;
      return await r.handler({ req, url, params, user, body: body || {}, query: url.searchParams, origin: url.origin });
    }
    return json({ error: '요청한 API를 찾을 수 없습니다.' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: `서버 오류: ${e.message}` }, 500);
  }
}

/* ───────────────────────── 인증 ───────────────────────── */

add('POST', '/api/auth/login', 'public', async ({ body }) => {
  const u = await auth.login(body.username, body.password);
  if (!u) fail(401, '아이디 또는 비밀번호가 올바르지 않습니다.');
  return json({ user: auth.publicUser(u) }, 200, { 'set-cookie': auth.sessionCookie(u) });
});

add('POST', '/api/auth/logout', 'public', async () => json({ ok: true }, 200, { 'set-cookie': auth.clearCookie }));

add('GET', '/api/auth/me', ANY, async ({ user }) => json({ user: auth.publicUser(user) }));

add('POST', '/api/auth/password', ['supervisor', 'grader'], async ({ user, body }) => {
  if (!auth.verifyPassword(body.current, user.passwordHash)) fail(400, '현재 비밀번호가 올바르지 않습니다.');
  const pw = String(body.next || '');
  if (pw.length < 6) fail(400, '새 비밀번호는 6자 이상이어야 합니다.');
  user.passwordHash = auth.hashPassword(pw);
  user.tv = (user.tv || 0) + 1;
  await db.set(`user/${user.id}`, user);
  return json({ ok: true }, 200, { 'set-cookie': auth.sessionCookie(user) });
});

/* ───────────────────────── 계정 관리 (마스터) ───────────────────────── */

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function cleanRole(role, supervisorType) {
  if (!['supervisor', 'grader'].includes(role)) fail(400, '계정 유형이 올바르지 않습니다.');
  if (role === 'supervisor' && !['정', '부'].includes(supervisorType)) fail(400, '정/부 감독관 구분을 선택하세요.');
  return { role, supervisorType: role === 'supervisor' ? supervisorType : null };
}

async function createUser({ username, name, role, supervisorType, password, memo }) {
  username = str(username, 32).toLowerCase();
  if (!USERNAME_RE.test(username)) fail(400, `아이디 형식 오류(${username}): 영문 소문자/숫자/._- 3~32자`);
  if (username === auth.masterUsername()) fail(400, '사용할 수 없는 아이디입니다.');
  if (await db.get(`uname/${username}`)) fail(409, `이미 존재하는 아이디입니다: ${username}`);
  if (String(password || '').length < 6) fail(400, '비밀번호는 6자 이상이어야 합니다.');
  const u = {
    id: newId(),
    username,
    name: str(name, 50) || username,
    ...cleanRole(role, supervisorType),
    memo: str(memo, 200),
    active: true,
    tv: 0,
    passwordHash: auth.hashPassword(password),
    createdAt: nowIso(),
  };
  await db.set(`user/${u.id}`, u);
  await db.set(`uname/${username}`, { id: u.id });
  return u;
}

add('GET', '/api/users', MASTER, async () => {
  const users = (await db.list('user/')).map(auth.publicUser);
  users.sort((a, b) => a.username.localeCompare(b.username));
  return json({ users });
});

add('POST', '/api/users', MASTER, async ({ body }) => {
  const u = await createUser(body);
  return json({ user: auth.publicUser(u) });
});

add('POST', '/api/users/bulk', MASTER, async ({ body }) => {
  const count = Number(body.count);
  const start = Number(body.start ?? 1);
  const digits = Math.min(Math.max(Number(body.digits ?? 2), 1), 5);
  const prefix = str(body.prefix, 20).toLowerCase();
  const namePrefix = str(body.namePrefix, 30);
  if (!Number.isInteger(count) || count < 1 || count > 50) fail(400, '한 번에 1~50개까지 생성할 수 있습니다.');
  if (!Number.isInteger(start) || start < 0) fail(400, '시작 번호가 올바르지 않습니다.');
  if (!prefix) fail(400, '아이디 접두어를 입력하세요.');
  cleanRole(body.role, body.supervisorType);
  if (body.passwordMode === 'common' && String(body.password || '').length < 6) fail(400, '공통 비밀번호는 6자 이상이어야 합니다.');

  const plan = [];
  for (let i = 0; i < count; i++) {
    const n = String(start + i).padStart(digits, '0');
    plan.push({ username: `${prefix}${n}`, name: namePrefix ? `${namePrefix}${n}` : `${prefix}${n}` });
  }
  const dup = [];
  await Promise.all(plan.map(async (p) => (await db.get(`uname/${p.username}`)) && dup.push(p.username)));
  if (dup.length) fail(409, `이미 존재하는 아이디가 있습니다: ${dup.sort().join(', ')}`);

  const created = [];
  for (const p of plan) {
    const password = body.passwordMode === 'common' ? String(body.password) : auth.randomPassword();
    const u = await createUser({ ...p, role: body.role, supervisorType: body.supervisorType, password });
    created.push({ ...auth.publicUser(u), password });
  }
  return json({ created });
});

add('PUT', '/api/users/:id', MASTER, async ({ params, body }) => {
  const u = await db.get(`user/${params.id}`);
  if (!u) fail(404, '계정을 찾을 수 없습니다.');
  if (body.name !== undefined) u.name = str(body.name, 50) || u.username;
  if (body.memo !== undefined) u.memo = str(body.memo, 200);
  if (u.role === 'supervisor' && body.supervisorType !== undefined) {
    if (!['정', '부'].includes(body.supervisorType)) fail(400, '정/부 구분이 올바르지 않습니다.');
    u.supervisorType = body.supervisorType;
  }
  let password;
  if (body.active !== undefined && !!body.active !== u.active) {
    u.active = !!body.active;
    u.tv = (u.tv || 0) + 1; // 비활성화 시 기존 로그인 세션 만료
  }
  if (body.resetPassword) {
    password = body.password ? String(body.password) : auth.randomPassword();
    if (password.length < 6) fail(400, '비밀번호는 6자 이상이어야 합니다.');
    u.passwordHash = auth.hashPassword(password);
    u.tv = (u.tv || 0) + 1;
  }
  u.updatedAt = nowIso();
  await db.set(`user/${u.id}`, u);
  return json({ user: auth.publicUser(u), password });
});

add('DELETE', '/api/users/:id', MASTER, async ({ params }) => {
  const u = await db.get(`user/${params.id}`);
  if (!u) fail(404, '계정을 찾을 수 없습니다.');
  const exams = await db.list('exam/');
  const used = exams.filter(
    (e) => e.graderIds?.includes(u.id) || e.rooms.some((r) => r.mainSupervisorId === u.id || r.subSupervisorId === u.id),
  );
  if (used.length) fail(409, `시험회차에 배정된 계정은 삭제할 수 없습니다. 배정 해제 또는 비활성화하세요. (${used.map((e) => e.name).join(', ')})`);
  await db.del(`user/${u.id}`);
  await db.del(`uname/${u.username}`);
  return json({ ok: true });
});

/* ───────────────────────── 시험회차 ───────────────────────── */

function splitExaminees(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
  return [...new Set(arr.map((x) => str(x, 30)).filter(Boolean))];
}

async function cleanExam(body) {
  const name = str(body.name, 100);
  if (!name) fail(400, '회차명을 입력하세요.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) fail(400, '시험일자를 입력하세요.');
  const users = await db.list('user/');
  const byId = Object.fromEntries(users.map((u) => [u.id, u]));
  const checkSup = (id, type) => {
    if (!id) return null;
    const u = byId[id];
    if (!u || u.role !== 'supervisor') fail(400, '존재하지 않는 감독관 계정이 지정되었습니다.');
    if (u.supervisorType !== type) fail(400, `${u.name}(${u.username})은(는) ${type}감독관 계정이 아닙니다.`);
    return id;
  };

  const roomNames = new Set();
  const allExaminees = new Map();
  const rooms = (Array.isArray(body.rooms) ? body.rooms : []).map((r) => {
    const rname = str(r.name, 50);
    if (!rname) fail(400, '고사실 이름을 입력하세요.');
    if (roomNames.has(rname)) fail(400, `고사실 이름이 중복되었습니다: ${rname}`);
    roomNames.add(rname);
    const gnames = new Set();
    const groups = (Array.isArray(r.groups) ? r.groups : []).map((g) => {
      const gname = str(g.name, 50);
      if (!gname) fail(400, `[${rname}] 조 이름을 입력하세요.`);
      if (gnames.has(gname)) fail(400, `[${rname}] 조 이름이 중복되었습니다: ${gname}`);
      gnames.add(gname);
      const examinees = splitExaminees(g.examinees);
      for (const no of examinees) {
        if (allExaminees.has(no)) fail(400, `수험번호 ${no}이(가) 여러 조에 중복 배정되었습니다. (${allExaminees.get(no)}, ${rname} ${gname})`);
        allExaminees.set(no, `${rname} ${gname}`);
      }
      return { id: /^[a-z0-9]{6,32}$/.test(g.id || '') ? g.id : newId(), name: gname, examinees };
    });
    return {
      id: /^[a-z0-9]{6,32}$/.test(r.id || '') ? r.id : newId(),
      name: rname,
      mainSupervisorId: checkSup(r.mainSupervisorId, '정'),
      subSupervisorId: checkSup(r.subSupervisorId, '부'),
      groups,
    };
  });
  const graderIds = [...new Set((Array.isArray(body.graderIds) ? body.graderIds : []).filter((id) => byId[id]?.role === 'grader'))];
  return { name, date: body.date, venue: str(body.venue, 200), memo: str(body.memo, 500), rooms, graderIds };
}

function supervisorRooms(exam, user) {
  return exam.rooms.filter((r) => r.mainSupervisorId === user.id || r.subSupervisorId === user.id);
}

/** 역할에 따라 접근 가능한 형태로 회차 반환 */
function viewExam(exam, user) {
  if (user.role === 'master') return exam;
  if (user.role === 'grader') return exam.graderIds?.includes(user.id) ? { ...exam, graderIds: undefined } : null;
  const rooms = supervisorRooms(exam, user);
  if (!rooms.length) return null;
  return { ...exam, rooms, graderIds: undefined, myRole: rooms.map((r) => (r.mainSupervisorId === user.id ? '정' : '부')) };
}

async function loadExam(user, examId) {
  const exam = await db.get(`exam/${examId}`);
  if (!exam) fail(404, '시험회차를 찾을 수 없습니다.');
  const v = viewExam(exam, user);
  if (!v) fail(403, '이 시험회차에 접근 권한이 없습니다.');
  return v;
}

add('GET', '/api/exams', ANY, async ({ user }) => {
  const exams = (await db.list('exam/')).map((e) => viewExam(e, user)).filter(Boolean);
  exams.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return json({ exams });
});

add('POST', '/api/exams', MASTER, async ({ body }) => {
  const exam = { id: newId(), ...(await cleanExam(body)), createdAt: nowIso(), updatedAt: nowIso() };
  await db.set(`exam/${exam.id}`, exam);
  return json({ exam });
});

add('GET', '/api/exams/:id', ANY, async ({ user, params }) => json({ exam: await loadExam(user, params.id) }));

add('PUT', '/api/exams/:id', MASTER, async ({ params, body }) => {
  const prev = await db.get(`exam/${params.id}`);
  if (!prev) fail(404, '시험회차를 찾을 수 없습니다.');
  const next = { ...prev, ...(await cleanExam(body)), updatedAt: nowIso() };

  // 영상이 있는 고사실/조는 삭제 불가
  const videos = await db.list(`video/${prev.id}/`);
  for (const v of videos) {
    const room = next.rooms.find((r) => r.id === v.roomId);
    if (!room) fail(409, `업로드된 영상이 있는 고사실은 삭제할 수 없습니다: ${prev.rooms.find((r) => r.id === v.roomId)?.name || v.roomId}`);
    if (!room.groups.some((g) => g.id === v.groupId)) fail(409, `업로드된 영상이 있는 조는 삭제할 수 없습니다: ${room.name}`);
  }
  await db.set(`exam/${prev.id}`, next);

  // 구글드라이브 폴더명 동기화 (실패해도 무시)
  try {
    const ef = await db.get(`folder/${prev.id}`);
    if (ef && google.examFolderName(prev) !== google.examFolderName(next)) await google.renameFile(ef.id, google.examFolderName(next));
    for (const r of next.rooms) {
      const old = prev.rooms.find((x) => x.id === r.id);
      const rf = old && old.name !== r.name && (await db.get(`folder/${prev.id}/${r.id}`));
      if (rf) await google.renameFile(rf.id, google.safeName(r.name));
    }
  } catch (e) {
    console.warn('folder rename failed', e.message);
  }
  return json({ exam: next });
});

add('DELETE', '/api/exams/:id', MASTER, async ({ params }) => {
  const videos = await db.keys(`video/${params.id}/`);
  if (videos.length) fail(409, `업로드된 영상이 ${videos.length}건 있어 삭제할 수 없습니다.`);
  await db.del(`exam/${params.id}`);
  return json({ ok: true });
});

/* ───────────────────────── 영상 ───────────────────────── */

const STALE_MS = 60e3;

async function refreshIfStale(v) {
  const t = v.transcript || {};
  if (['queued', 'processing'].includes(t.status) && Date.now() - Date.parse(t.updatedAt || 0) > STALE_MS) {
    try {
      return await tx.syncTranscription(v);
    } catch (e) {
      console.warn('sync failed', e.message);
    }
  }
  return v;
}

async function loadVideo(user, examId, videoId) {
  const exam = await loadExam(user, examId);
  const v = await db.get(`video/${examId}/${videoId}`);
  if (!v) fail(404, '영상을 찾을 수 없습니다.');
  if (user.role === 'supervisor' && !exam.rooms.some((r) => r.id === v.roomId)) fail(403, '이 영상에 접근 권한이 없습니다.');
  return { exam, video: v };
}

add('GET', '/api/exams/:id/videos', ANY, async ({ user, params }) => {
  const exam = await loadExam(user, params.id);
  const roomIds = new Set(exam.rooms.map((r) => r.id));
  let videos = (await db.list(`video/${params.id}/`)).filter((v) => roomIds.has(v.roomId));
  videos = await Promise.all(videos.map(refreshIfStale));
  videos.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  return json({ exam, videos, transcriptionEnabled: tx.enabled() });
});

add('GET', '/api/exams/:id/videos/:vid', ANY, async ({ user, params }) => {
  const { exam, video } = await loadVideo(user, params.id, params.vid);
  return json({ exam, video: await refreshIfStale(video), transcriptionEnabled: tx.enabled() });
});

add('GET', '/api/exams/:id/videos/:vid/media', ANY, async ({ user, params, query, origin }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const download = query.get('download') === '1';
  if (download && user.role === 'supervisor') fail(403, '감독관은 영상을 다운로드할 수 없습니다.');
  return json(await tx.mediaUrl(origin, video, { download }));
});

add('POST', '/api/exams/:id/videos/:vid/transcribe', ['master', 'grader'], async ({ user, params, origin, body }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const st = video.transcript?.status || 'pending';
  if (['queued', 'processing'].includes(st)) fail(409, '이미 자동전사가 진행 중입니다.');
  if (st === 'completed' && !(user.role === 'master' && body.force)) fail(409, '이미 자동전사가 완료되었습니다.');
  try {
    await tx.startTranscription(video, origin);
  } catch (e) {
    video.transcript = { ...(video.transcript || {}), status: 'error', error: e.message, updatedAt: nowIso() };
    await db.set(tx.videoKey(video), video);
    throw e;
  }
  return json({ video });
});

add('DELETE', '/api/exams/:id/videos/:vid', MASTER, async ({ user, params }) => {
  const { exam, video } = await loadVideo(user, params.id, params.vid);
  // 1) 드라이브 원본 → 휴지통 (실패하면 앱 데이터도 지우지 않음)
  const trashed = await google.trashFile(video.driveFileId);
  // 2) 삭제 기록 (감사용)
  const room = exam.rooms.find((r) => r.id === video.roomId);
  const group = room?.groups.find((g) => g.id === video.groupId);
  const tr = await db.get(`tx/${video.id}`);
  await db.set(`deleted/${exam.id}/${video.id}`, {
    video,
    examName: exam.name,
    roomName: room?.name,
    groupName: group?.name,
    transcriptVersion: tr?.version || 0,
    driveTrashed: trashed,
    deletedAt: nowIso(),
    deletedBy: user.id,
  });
  // 3) 앱 데이터 삭제: 대본·이력·전사 작업 인덱스·영상
  for (const k of await db.keys(`txh/${video.id}/`)) await db.del(k);
  await db.del(`tx/${video.id}`);
  if (video.transcript?.jobId) await db.del(`job/${video.transcript.jobId}`);
  await db.del(tx.videoKey(video));
  return json({ ok: true, driveTrashed: trashed });
});

/* ───────────────────────── 대본 ───────────────────────── */

const TX_ROLES = ['master', 'grader'];

add('GET', '/api/exams/:id/videos/:vid/transcript', TX_ROLES, async ({ user, params }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const transcript = await db.get(`tx/${video.id}`);
  return json({ transcript, status: video.transcript?.status || 'pending' });
});

add('PUT', '/api/exams/:id/videos/:vid/transcript', TX_ROLES, async ({ user, params, body }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const cur = await db.get(`tx/${video.id}`);
  if (!cur) fail(409, '자동전사가 완료된 후에 편집할 수 있습니다.');
  if (Number(body.baseVersion) !== cur.version) {
    fail(409, `다른 사용자가 먼저 대본을 수정했습니다 (현재 v${cur.version}). 새로고침 후 다시 편집하세요.`);
  }
  const incoming = new Map((Array.isArray(body.segments) ? body.segments : []).map((s) => [s.id, s]));
  const changes = [];
  const segments = cur.segments.map((seg) => {
    const n = incoming.get(seg.id);
    if (!n) return seg;
    const text = n.text === undefined ? seg.text : String(n.text).slice(0, 5000);
    const speaker = n.speaker === undefined ? seg.speaker : str(n.speaker, 20) || seg.speaker;
    if (text !== seg.text) changes.push({ segmentId: seg.id, field: 'text', before: seg.text, after: text, start: seg.start });
    if (speaker !== seg.speaker) changes.push({ segmentId: seg.id, field: 'speaker', before: seg.speaker, after: speaker, start: seg.start });
    return { ...seg, text, speaker };
  });
  const speakers = { ...cur.speakers };
  for (const s of segments) if (!(s.speaker in speakers)) speakers[s.speaker] = '';
  if (body.speakers && typeof body.speakers === 'object') {
    for (const [k, label] of Object.entries(body.speakers)) {
      if (!(k in speakers)) continue;
      const l = str(label, 30);
      if (l !== (speakers[k] || '')) changes.push({ segmentId: null, field: 'speakerName', speaker: k, before: speakers[k] || '', after: l });
      speakers[k] = l;
    }
  }
  if (!changes.length) fail(400, '변경된 내용이 없습니다.');

  const version = cur.version + 1;
  const at = nowIso();
  await db.set(tx.historyKey(video.id, version), {
    version,
    kind: 'edit',
    at,
    by: user.id,
    byName: `${user.name} (${user.username})`,
    memo: str(body.memo, 300),
    changes,
    snapshot: { segments, speakers },
  });
  const next = { ...cur, version, segments, speakers, updatedAt: at, updatedBy: user.id, updatedByName: `${user.name} (${user.username})`, source: 'edit' };
  await db.set(`tx/${video.id}`, next);
  return json({ transcript: next });
});

add('GET', '/api/exams/:id/videos/:vid/history', TX_ROLES, async ({ user, params }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const items = (await db.list(`txh/${video.id}/`)).map(({ snapshot, ...rest }) => rest);
  items.sort((a, b) => b.version - a.version);
  return json({ history: items });
});

add('GET', '/api/exams/:id/videos/:vid/history/:ver', TX_ROLES, async ({ user, params }) => {
  const { video } = await loadVideo(user, params.id, params.vid);
  const h = await db.get(tx.historyKey(video.id, Number(params.ver)));
  if (!h) fail(404, '이력을 찾을 수 없습니다.');
  return json({ entry: h });
});

/* ───────────────────────── 업로드 (감독관) ───────────────────────── */

const MAX_SIZE = 10 * 1024 ** 3;
const EXT_MIME = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', avi: 'video/x-msvideo', mkv: 'video/x-matroska' };

add('POST', '/api/uploads/init', ['supervisor'], async ({ user, body, req, origin }) => {
  const exam = await loadExam(user, body.examId);
  const room = exam.rooms.find((r) => r.id === body.roomId);
  if (!room) fail(403, '배정된 고사실이 아닙니다.');
  const group = room.groups.find((g) => g.id === body.groupId);
  if (!group) fail(400, '구술평가 조를 선택하세요.');
  if (typeof body.externalMic !== 'boolean') fail(400, '외장마이크 사용 여부를 선택하세요.');
  const size = Number(body.size);
  if (!Number.isFinite(size) || size <= 0) fail(400, '파일 크기 정보가 올바르지 않습니다.');
  if (size > MAX_SIZE) fail(400, '파일이 너무 큽니다 (최대 10GB).');
  const fileName = str(body.fileName, 200) || 'video.mp4';
  const ext = (fileName.match(/\.([a-z0-9]{2,4})$/i)?.[1] || 'mp4').toLowerCase();
  let mimeType = str(body.mimeType, 100);
  if (!mimeType.startsWith('video/')) mimeType = EXT_MIME[ext];
  if (!mimeType) fail(400, '영상 파일만 업로드할 수 있습니다.');

  const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 19).replace(/:/g, ''); // KST HHMMSS
  const driveName = google.safeName(
    `${exam.date}_${room.name}_${group.name}_${body.externalMic ? '외장마이크' : '내장마이크'}_${stamp}_${newId().slice(0, 4)}.${ext}`,
  );
  const parentId = await google.roomFolder(exam, room);
  const uploadUrl = await google.createResumable({
    name: driveName,
    mimeType,
    size,
    parentId,
    origin: req.headers.get('origin') || origin,
  });
  const up = {
    id: newId(),
    examId: exam.id,
    roomId: room.id,
    groupId: group.id,
    externalMic: body.externalMic,
    fileName,
    driveName,
    mimeType,
    size,
    parentId,
    uploadedBy: user.id,
    createdAt: nowIso(),
  };
  await db.set(`upload/${up.id}`, up);
  return json({ uploadId: up.id, uploadUrl, driveName });
});

add('POST', '/api/uploads/complete', ['supervisor'], async ({ user, body, origin }) => {
  const up = await db.get(`upload/${str(body.uploadId, 40)}`);
  if (!up || up.uploadedBy !== user.id) fail(404, '업로드 정보를 찾을 수 없습니다.');
  let file = null;
  if (body.driveFileId) file = await google.getFile(str(body.driveFileId, 100)).catch(() => null);
  if (!file || !file.parents?.includes(up.parentId)) {
    file = (await google.findChild(up.parentId, up.driveName))[0] || null;
  }
  if (!file) fail(409, '구글드라이브에서 업로드된 파일을 확인할 수 없습니다. 다시 시도하세요.');
  if (Number(file.size) !== up.size) fail(409, '업로드가 아직 완료되지 않았습니다 (파일 크기 불일치).');

  const video = {
    id: newId(),
    examId: up.examId,
    roomId: up.roomId,
    groupId: up.groupId,
    externalMic: up.externalMic,
    fileName: up.fileName,
    driveName: up.driveName,
    driveFileId: file.id,
    mimeType: up.mimeType,
    size: up.size,
    uploadedBy: user.id,
    uploadedByName: `${user.name} (${user.supervisorType || ''}감독관)`,
    uploadedAt: nowIso(),
    transcript: { status: 'pending', updatedAt: nowIso() },
  };
  await db.set(tx.videoKey(video), video);
  await db.del(`upload/${up.id}`);

  if (tx.enabled()) {
    try {
      await tx.startTranscription(video, origin);
    } catch (e) {
      video.transcript = { status: 'error', error: e.message, updatedAt: nowIso() };
      await db.set(tx.videoKey(video), video);
    }
  }
  return json({ video });
});

/* ───────────────────────── 설정 / 구글 연결 (마스터) ───────────────────────── */

add('GET', '/api/settings', MASTER, async ({ origin }) => {
  const s = await google.getSettings();
  return json({
    google: {
      oauthConfigured: google.oauthConfigured(),
      connected: !!s.refreshToken,
      email: s.email || '',
      connectedAt: s.connectedAt || null,
      rootFolderId: s.rootFolderId || '',
      rootFolderName: s.rootFolderName || '',
      redirectUri: `${origin}/api/google/callback`,
    },
    transcription: { provider: 'AssemblyAI', enabled: tx.enabled() },
  });
});

add('PUT', '/api/settings/google-folder', MASTER, async ({ body }) => {
  const id = google.parseFolderId(body.folder);
  if (!id) fail(400, '구글드라이브 폴더 URL 또는 폴더 ID를 입력하세요.');
  const f = await google.getFile(id);
  if (f.mimeType !== 'application/vnd.google-apps.folder') fail(400, '폴더가 아닙니다.');
  if (f.trashed) fail(400, '휴지통에 있는 폴더입니다.');
  const s = await google.getSettings();
  await db.set('settings/google', { ...s, rootFolderId: f.id, rootFolderName: f.name });
  return json({ rootFolderId: f.id, rootFolderName: f.name });
});

add('GET', '/api/google/connect', MASTER, async ({ origin }) => {
  if (!google.oauthConfigured()) fail(500, 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 환경변수가 설정되지 않았습니다.');
  const state = auth.sign({ p: 'google', exp: Date.now() + 10 * 60e3 });
  return redirect(google.authUrl(`${origin}/api/google/callback`, state));
});

add('GET', '/api/google/callback', MASTER, async ({ query, origin }) => {
  const st = auth.unsign(query.get('state'));
  if (!st || st.p !== 'google' || st.exp < Date.now()) return redirect('/#/settings?google=error&msg=' + encodeURIComponent('인증 요청이 만료되었습니다.'));
  if (query.get('error')) return redirect('/#/settings?google=error&msg=' + encodeURIComponent(query.get('error')));
  try {
    await google.connectWithCode(query.get('code'), `${origin}/api/google/callback`);
    return redirect('/#/settings?google=connected');
  } catch (e) {
    return redirect('/#/settings?google=error&msg=' + encodeURIComponent(e.message));
  }
});

add('POST', '/api/google/disconnect', MASTER, async () => {
  await google.disconnect();
  return json({ ok: true });
});

/* ───────────────────────── 자동전사 webhook ───────────────────────── */

add('POST', '/api/webhooks/assemblyai', 'public', async ({ req, body }) => {
  if (!auth.safeEqual(req.headers.get('x-webhook-secret') || '', tx.webhookSecret())) fail(401, 'invalid secret');
  const job = await db.get(`job/${str(body.transcript_id, 100)}`);
  if (!job) return json({ ok: true, ignored: true });
  const video = await db.get(`video/${job.examId}/${job.videoId}`);
  if (video && video.transcript?.jobId === body.transcript_id) await tx.syncTranscription(video);
  return json({ ok: true });
});
