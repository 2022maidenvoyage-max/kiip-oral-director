// Google Drive 연동 (마스터 구글 계정 OAuth → refresh token 저장)
import * as db from './db.mjs';
import { HttpError, nowIso } from './http.mjs';

const SCOPES = ['https://www.googleapis.com/auth/drive', 'openid', 'email'];
const API = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export function oauthConfigured() {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function authUrl(redirectUri, state) {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function tokenRequest(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      ...params,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `구글 인증 실패: ${j.error_description || j.error || r.status}`);
  return j;
}

export async function connectWithCode(code, redirectUri) {
  const j = await tokenRequest({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  if (!String(j.scope || '').split(' ').includes('https://www.googleapis.com/auth/drive')) {
    throw new HttpError(
      400,
      '구글 드라이브 권한이 허용되지 않았습니다. 다시 연결하면서 "Google Drive의 모든 파일 보기, 수정, 생성, 삭제" 항목의 체크박스를 반드시 선택하세요.',
    );
  }
  if (!j.refresh_token) {
    throw new HttpError(
      400,
      'refresh token을 받지 못했습니다. https://myaccount.google.com/permissions 에서 앱 권한을 삭제한 뒤 다시 연결하세요.',
    );
  }
  let email = '';
  try {
    email = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString()).email || '';
  } catch {}
  const prev = await getSettings();
  await db.set('settings/google', { ...prev, refreshToken: j.refresh_token, email, connectedAt: nowIso() });
  await db.set('settings/gtoken', { token: j.access_token, exp: Date.now() + j.expires_in * 1000 });
  return email;
}

export async function disconnect() {
  const s = await getSettings();
  if (s.refreshToken) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, { method: 'POST' }).catch(() => {});
  }
  const { refreshToken, email, connectedAt, ...rest } = s;
  await db.set('settings/google', rest);
  await db.del('settings/gtoken');
}

export async function getSettings() {
  return (await db.get('settings/google')) || {};
}

/** 유효한 access token 반환. minValidityMs 이상 남은 토큰을 보장 */
export async function accessToken(minValidityMs = 5 * 60e3) {
  const cached = await db.get('settings/gtoken');
  if (cached && cached.exp - Date.now() > minValidityMs) return cached;
  const s = await getSettings();
  if (!s.refreshToken) throw new HttpError(503, '구글 드라이브가 연결되지 않았습니다. 고사본부(마스터)에 문의하세요.');
  let j;
  try {
    j = await tokenRequest({ refresh_token: s.refreshToken, grant_type: 'refresh_token' });
  } catch (e) {
    throw new HttpError(503, `구글 드라이브 인증이 만료되었습니다. 마스터가 설정에서 구글 계정을 다시 연결해야 합니다. (${e.message})`);
  }
  const tok = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  await db.set('settings/gtoken', tok);
  return tok;
}

async function drive(path, { method = 'GET', body, headers = {}, base = API } = {}) {
  const { token } = await accessToken();
  const r = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json; charset=UTF-8' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r;
}

async function driveJson(path, opts) {
  const r = await drive(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw driveError(r.status, j);
  return j;
}

/** 구글 드라이브 오류를 원인별 안내 메시지로 변환 */
function driveError(status, j) {
  const raw = j.error?.message || `HTTP ${status}`;
  const reasons = (j.error?.errors || []).map((e) => e.reason).concat(j.error?.details?.map((d) => d.reason) || []);
  const has = (...k) => reasons.some((r) => k.includes(r)) || k.some((x) => raw.includes(x));
  if (has('accessNotConfigured', 'SERVICE_DISABLED', 'has not been used', 'is disabled')) {
    return new HttpError(502, 'Google Cloud 프로젝트에서 "Google Drive API"가 사용 설정되지 않았습니다. Google Cloud 콘솔 → API 및 서비스 → 라이브러리 → Google Drive API → [사용]을 누른 뒤 몇 분 후 다시 시도하세요.');
  }
  if (has('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'insufficient authentication scopes')) {
    return new HttpError(403, '구글 드라이브 권한이 부족합니다. [다른 계정으로 재연결]을 눌러 다시 연결하면서 "Google Drive의 모든 파일" 권한 체크박스를 선택하세요.');
  }
  if (status === 404 || has('notFound')) {
    return new HttpError(404, '폴더를 찾을 수 없습니다. 연결된 구글 계정이 접근할 수 없는 폴더입니다. 연결된 계정의 드라이브에 있는 폴더이거나, 그 계정에 "편집자"로 공유된 폴더인지 확인하세요.');
  }
  if (status === 401) return new HttpError(503, '구글 인증이 만료되었습니다. 설정에서 구글 계정을 다시 연결하세요.');
  return new HttpError(502, `구글 드라이브 오류: ${raw}`);
}

export function parseFolderId(input) {
  const s = String(input || '').trim();
  const m = s.match(/folders\/([a-zA-Z0-9_-]{10,})/) || s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{10,}$/.test(s)) return s;
  return null;
}

export async function getFile(id, fields = 'id,name,mimeType,size,parents,trashed') {
  return driveJson(`/files/${encodeURIComponent(id)}?fields=${fields}&supportsAllDrives=true`);
}

function q(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function findChild(parentId, name, folderOnly = false) {
  const query = [`name='${q(name)}'`, `'${q(parentId)}' in parents`, 'trashed=false'];
  if (folderOnly) query.push(`mimeType='${FOLDER_MIME}'`);
  const p = new URLSearchParams({
    q: query.join(' and '),
    fields: 'files(id,name,mimeType,size,parents,createdTime)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    pageSize: '10',
  });
  const j = await driveJson(`/files?${p}`);
  return j.files || [];
}

export async function ensureFolder(parentId, name) {
  const found = await findChild(parentId, name, true);
  if (found.length) return found[0].id;
  const j = await driveJson('/files?supportsAllDrives=true&fields=id', {
    method: 'POST',
    body: { name, mimeType: FOLDER_MIME, parents: [parentId] },
  });
  return j.id;
}

export async function renameFile(id, name) {
  return driveJson(`/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,name`, { method: 'PATCH', body: { name } });
}

/** 파일을 휴지통으로 이동 (30일간 드라이브에서 복구 가능). 이미 없으면 false */
export async function trashFile(id) {
  try {
    await driveJson(`/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: { trashed: true } });
    return true;
  } catch (e) {
    if (e.status === 404) return false;
    throw e;
  }
}

export function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim() || '_';
}

export const examFolderName = (exam) => safeName(`${exam.date} ${exam.name}`);

/** 회차/고사실 폴더 확보 (캐시 + 존재 확인) */
export async function roomFolder(exam, room) {
  const s = await getSettings();
  if (!s.rootFolderId) throw new HttpError(503, '영상 저장 폴더가 지정되지 않았습니다. 고사본부(마스터)에 문의하세요.');

  let ef = await db.get(`folder/${exam.id}`);
  if (!ef || ef.root !== s.rootFolderId) {
    ef = { id: await ensureFolder(s.rootFolderId, examFolderName(exam)), root: s.rootFolderId };
    await db.set(`folder/${exam.id}`, ef);
  }

  let rf = await db.get(`folder/${exam.id}/${room.id}`);
  if (rf && rf.parent === ef.id) {
    const info = await getFile(rf.id).catch(() => null);
    if (!info || info.trashed) rf = null;
  } else rf = null;

  if (!rf) {
    let id;
    try {
      id = await ensureFolder(ef.id, safeName(room.name));
    } catch (e) {
      // 회차 폴더가 삭제된 경우 재생성
      ef = { id: await ensureFolder(s.rootFolderId, examFolderName(exam)), root: s.rootFolderId };
      await db.set(`folder/${exam.id}`, ef);
      id = await ensureFolder(ef.id, safeName(room.name));
    }
    rf = { id, parent: ef.id };
    await db.set(`folder/${exam.id}/${room.id}`, rf);
  }
  return rf.id;
}

/** 브라우저가 직접 업로드할 수 있는 resumable 세션 URL 생성 */
export async function createResumable({ name, mimeType, size, parentId, origin }) {
  const r = await drive('/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,mimeType,parents', {
    base: 'https://www.googleapis.com/upload/drive/v3',
    method: 'POST',
    body: { name, mimeType, parents: [parentId] },
    headers: {
      'x-upload-content-type': mimeType,
      'x-upload-content-length': String(size),
      // 브라우저에서 세션 URL로 PUT 할 때 CORS 허용을 위해 Origin 지정
      origin,
    },
  });
  if (!r.ok) {
    const t = await r.text();
    throw new HttpError(502, `구글 드라이브 업로드 세션 생성 실패: ${t.slice(0, 300)}`);
  }
  const location = r.headers.get('location');
  if (!location) throw new HttpError(502, '구글 드라이브 업로드 세션 URL을 받지 못했습니다.');
  return location;
}
