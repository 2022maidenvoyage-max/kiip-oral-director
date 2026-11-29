// 자동전사 (AssemblyAI: 한국어 + 화자분리)
import * as db from './db.mjs';
import { hmac, secret } from './auth.mjs';
import { accessToken } from './google.mjs';
import { HttpError, nowIso } from './http.mjs';
import { sealToken } from '../lib/token.js';

const AAI = 'https://api.assemblyai.com/v2';

export const STATUS = {
  pending: '자동전사 실시 전',
  queued: '자동전사 대기 중',
  processing: '자동전사 진행 중',
  completed: '자동전사 완료',
  error: '자동전사 오류',
};

export const enabled = () => !!process.env.ASSEMBLYAI_API_KEY;
export const webhookSecret = () => hmac('assemblyai-webhook');

function mapStatus(s) {
  if (s === 'queued') return 'queued';
  if (s === 'processing') return 'processing';
  if (s === 'completed') return 'completed';
  if (s === 'error') return 'error';
  return 'processing';
}

/** 구글드라이브 파일을 엣지 함수를 통해 스트리밍하는 서명 URL */
export async function mediaUrl(origin, video, { download = false, minValidityMs = 40 * 60e3 } = {}) {
  const t = await accessToken(minValidityMs);
  const expiresAt = t.exp - 60e3;
  const token = await sealToken(
    { f: video.driveFileId, a: t.token, e: expiresAt, d: download ? 1 : 0, n: video.driveName, m: video.mimeType },
    secret(),
  );
  return { url: `${origin}/media/${token}/${encodeURIComponent(video.driveName)}`, expiresAt };
}

async function aai(path, opts = {}) {
  const r = await fetch(AAI + path, {
    ...opts,
    headers: { authorization: process.env.ASSEMBLYAI_API_KEY, 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `자동전사 서비스 오류: ${j.error || r.status}`);
  return j;
}

export const videoKey = (v) => `video/${v.examId}/${v.id}`;

/** 자동전사 요청 */
export async function startTranscription(video, origin) {
  if (!enabled()) throw new HttpError(503, '자동전사 서비스가 설정되지 않았습니다 (ASSEMBLYAI_API_KEY).');
  const { url } = await mediaUrl(origin, video, { minValidityMs: 50 * 60e3 });
  const body = {
    audio_url: url,
    language_code: 'ko',
    speaker_labels: true,
    punctuate: true,
    format_text: true,
    webhook_url: `${origin}/api/webhooks/assemblyai`,
    webhook_auth_header_name: 'x-webhook-secret',
    webhook_auth_header_value: webhookSecret(),
  };
  const job = await aai('/transcript', { method: 'POST', body: JSON.stringify(body) });
  await db.set(`job/${job.id}`, { examId: video.examId, videoId: video.id });
  video.transcript = {
    ...(video.transcript || {}),
    status: mapStatus(job.status),
    jobId: job.id,
    error: null,
    requestedAt: nowIso(),
    updatedAt: nowIso(),
    completedAt: null,
  };
  await db.set(videoKey(video), video);
  return video;
}

/** 전사 결과를 확인하여 대본 저장 (webhook 또는 조회 시 폴링) */
export async function syncTranscription(video) {
  const t = video.transcript || {};
  if (!t.jobId || !['queued', 'processing'].includes(t.status) || !enabled()) return video;
  const r = await aai(`/transcript/${t.jobId}`);
  const status = mapStatus(r.status);
  if (status === 'completed') {
    await applyResult(video, r);
    video.transcript = { ...t, status: 'completed', error: null, completedAt: nowIso(), updatedAt: nowIso() };
  } else if (status === 'error') {
    video.transcript = { ...t, status: 'error', error: String(r.error || '알 수 없는 오류').slice(0, 500), updatedAt: nowIso() };
  } else {
    video.transcript = { ...t, status, updatedAt: nowIso() };
  }
  await db.set(videoKey(video), video);
  return video;
}

export const historyKey = (videoId, version) => `txh/${videoId}/${String(version).padStart(6, '0')}`;

async function applyResult(video, r) {
  const prev = await db.get(`tx/${video.id}`);
  if (prev && prev.jobId === r.id) return; // 이미 반영됨

  let segments = (r.utterances || []).map((u, i) => ({
    id: `s${i + 1}`,
    speaker: String(u.speaker ?? '?'),
    start: u.start ?? 0,
    end: u.end ?? 0,
    text: String(u.text || '').trim(),
  }));
  if (!segments.length && r.text) {
    segments = [{ id: 's1', speaker: 'A', start: 0, end: (r.audio_duration || 0) * 1000, text: r.text }];
  }
  const speakers = {};
  for (const s of segments) if (!(s.speaker in speakers)) speakers[s.speaker] = '';

  const version = (prev?.version || 0) + 1;
  const at = nowIso();
  const kind = prev ? 'retranscribe' : 'auto';
  const tx = {
    videoId: video.id,
    jobId: r.id,
    version,
    segments,
    speakers,
    duration: r.audio_duration ? r.audio_duration * 1000 : null,
    updatedAt: at,
    updatedBy: 'system',
    updatedByName: '자동전사',
    source: kind,
  };
  await db.set(historyKey(video.id, version), {
    version,
    kind,
    at,
    by: 'system',
    byName: '자동전사',
    memo: kind === 'auto' ? '자동전사 최초 생성' : '자동전사 재실행으로 대본 교체',
    changes: [],
    snapshot: { segments, speakers },
  });
  await db.set(`tx/${video.id}`, tx);
}
