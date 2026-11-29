import { getStore } from '@netlify/blobs';

// 키 구조
//  user/{id}, uname/{username} -> {id}
//  exam/{id}
//  folder/{examId}, folder/{examId}/{roomId}      (구글드라이브 폴더 캐시)
//  video/{examId}/{videoId}
//  upload/{id}                                   (진행 중 업로드 세션)
//  job/{transcriptJobId} -> {examId, videoId}
//  tx/{videoId}                                  (현재 대본)
//  txh/{videoId}/{version}                       (대본 편집 이력)
//  settings/google, settings/gtoken

// 주의: 스토어를 모듈 전역에 캐시하면 안 됨.
// Netlify는 함수 인스턴스를 재사용하는데, Blobs 접근 토큰은 요청마다 새로 발급되고 만료되므로
// 캐시된 스토어는 "Failed to decode token: Token expired" 오류를 냄 → 매번 현재 요청 컨텍스트로 생성.
// globalThis.__kiipTestStore: 로컬 테스트용 메모리 스토어 주입
const store = () => globalThis.__kiipTestStore || getStore({ name: 'kiip-oral', consistency: 'strong' });

export async function get(key) {
  return store().get(key, { type: 'json' });
}

export async function set(key, value) {
  await store().setJSON(key, value);
  return value;
}

export async function del(key) {
  await store().delete(key);
}

export async function keys(prefix) {
  const { blobs } = await store().list({ prefix });
  return blobs.map((b) => b.key);
}

export async function list(prefix) {
  const ks = await keys(prefix);
  const out = [];
  for (let i = 0; i < ks.length; i += 20) {
    const chunk = await Promise.all(ks.slice(i, i + 20).map((k) => get(k)));
    out.push(...chunk.filter(Boolean));
  }
  return out;
}
