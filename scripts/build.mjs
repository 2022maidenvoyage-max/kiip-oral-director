// 배포용 빌드: public/ → dist/
//  - JS: 하나로 묶고 구형 브라우저용 문법으로 변환 (?. ?? ||= 등 → Chrome 61+/Safari 12+ 에서 실행)
//  - CSS: inset 등 최신 속성을 구형 표기로 변환
//  - 그 외 정적 파일은 그대로 복사
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'dist');
// Android 9 기본 Chrome(79), iOS 12 Safari 등까지 지원
const TARGET = ['chrome61', 'safari12', 'firefox60', 'edge79'];

await fs.rm(OUT, { recursive: true, force: true });
await fs.cp(SRC, OUT, { recursive: true, filter: (p) => !p.endsWith('.DS_Store') && (!p.startsWith(path.join(SRC, 'js')) || p === path.join(SRC, 'js')) });

const version = Date.now().toString(36);
await build({
  entryPoints: [path.join(SRC, 'js/app.js')],
  bundle: true,
  format: 'esm',
  target: TARGET,
  minify: true,
  sourcemap: true,
  outfile: path.join(OUT, 'js/app.js'),
  logLevel: 'warning',
});
await build({
  entryPoints: [path.join(SRC, 'css/app.css')],
  bundle: true,
  target: TARGET,
  minify: true,
  outfile: path.join(OUT, 'css/app.css'),
  logLevel: 'warning',
});

// 캐시 무효화용 버전 쿼리
const htmlPath = path.join(OUT, 'index.html');
const html = (await fs.readFile(htmlPath, 'utf8'))
  .replace('/css/app.css"', `/css/app.css?v=${version}"`)
  .replace('/js/app.js"', `/js/app.js?v=${version}"`);
await fs.writeFile(htmlPath, html);

console.log(`빌드 완료 → dist/ (target: ${TARGET.join(', ')}, v=${version})`);
