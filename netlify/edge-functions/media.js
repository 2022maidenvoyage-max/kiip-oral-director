// 구글드라이브 영상 스트리밍/다운로드 프록시 (Range 요청 지원 → 모바일 재생·탐색 가능)
// URL: /media/{암호화 토큰}/{파일명}
import { openToken } from '../../lib/token.js';

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'etag', 'last-modified'];

export default async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
  const parts = new URL(req.url).pathname.split('/');
  const token = parts[2];
  const secret = Netlify.env.get('SESSION_SECRET');
  const p = token && secret ? await openToken(token, secret) : null;
  if (!p || !p.e || p.e < Date.now()) {
    return new Response('링크가 만료되었습니다. 페이지를 새로고침하세요.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  const headers = { authorization: `Bearer ${p.a}` };
  const range = req.headers.get('range');
  if (req.method === 'HEAD') headers.range = 'bytes=0-0';
  else if (range) headers.range = range;

  const upstream = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(p.f)}?alt=media&supportsAllDrives=true`,
    { headers },
  );
  if (!upstream.ok) {
    return new Response(`영상을 불러올 수 없습니다 (${upstream.status})`, {
      status: upstream.status === 416 ? 416 : 502,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const out = new Headers();
  for (const k of PASS_HEADERS) {
    const v = upstream.headers.get(k);
    if (v) out.set(k, v);
  }
  // iPhone .mov(video/quicktime) 등은 Chrome이 MIME 때문에 재생을 거부하므로
  // 재생(inline) 시에는 호환 컨테이너인 video/mp4로 제공 (다운로드는 원본 MIME 유지)
  const mime = !p.d && /^video\/(quicktime|x-m4v|3gpp)$/i.test(p.m || '') ? 'video/mp4' : p.m;
  if (mime) out.set('content-type', mime);
  out.set('accept-ranges', 'bytes');
  out.set('cache-control', 'private, no-store');
  out.set('content-disposition', `${p.d ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(p.n || 'video.mp4')}`);

  if (req.method === 'HEAD') {
    const total = upstream.headers.get('content-range')?.split('/')[1];
    out.delete('content-range');
    if (total && total !== '*') out.set('content-length', total);
    await upstream.body?.cancel();
    return new Response(null, { status: 200, headers: out });
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
};

export const config = { path: '/media/*' };
