import { get, post, setUnauthorizedHandler } from './api.js';
import { $, h, render, toast, errorBox } from './ui.js';
import { examsList, examEditor, examVideos, usersView, settingsView } from './master.js';
import { uploadView, myVideosView } from './supervisor.js';
import { videoView } from './video.js';

const ROLE_LABEL = { master: '마스터', supervisor: '현장 구술감독관', grader: '구술채점자' };
const ANY = ['master', 'supervisor', 'grader'];

const TABS = {
  master: [
    ['/exams', '📋', '시험회차'],
    ['/users', '👥', '계정 관리'],
    ['/settings', '⚙️', '설정'],
  ],
  supervisor: [
    ['/upload', '⬆️', '영상 업로드'],
    ['/my-videos', '🎞', '업로드 내역'],
    ['/account', '👤', '내 정보'],
  ],
  grader: [
    ['/exams', '📋', '채점 회차'],
    ['/account', '👤', '내 정보'],
  ],
};
const HOME = { master: '/exams', supervisor: '/upload', grader: '/exams' };

const ROUTES = [
  ['/exams/new', ['master'], examEditor],
  ['/exams/:id/edit', ['master'], examEditor],
  ['/exams/:id', ['master', 'grader'], examVideos],
  ['/exams', ['master', 'grader'], examsList],
  ['/users', ['master'], usersView],
  ['/settings', ['master'], settingsView],
  ['/upload', ['supervisor'], uploadView],
  ['/my-videos', ['supervisor'], myVideosView],
  ['/videos/:examId/:vid', ANY, videoView],
  ['/account', ['supervisor', 'grader'], accountView],
].map(([pattern, roles, view]) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  return { re, keys, roles, view };
});

const state = { user: null, cleanup: null, leaveGuard: null, lastHash: location.hash };

export const getUser = () => state.user;
export const navigate = (path) => {
  location.hash = '#' + path;
};
/** 업로드 중 이탈 방지 등: fn()이 false를 반환하면 이동 취소 */
export const setLeaveGuard = (fn) => (state.leaveGuard = fn);

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(qs || '') };
}

setUnauthorizedHandler(() => {
  if (state.user) {
    state.user = null;
    toast('로그인이 만료되었습니다. 다시 로그인하세요.', 'err');
    navigate('/login');
  }
});

async function boot() {
  try {
    const { user } = await get('/auth/me');
    state.user = user;
  } catch {
    state.user = null;
  }
  window.addEventListener('hashchange', onHashChange);
  route();
}

function onHashChange() {
  if (state.leaveGuard && !state.leaveGuard()) {
    history.replaceState(null, '', state.lastHash || '#/');
    return;
  }
  route();
}

async function route() {
  state.lastHash = location.hash;
  state.cleanup?.();
  state.cleanup = null;
  state.leaveGuard = null;
  window.scrollTo(0, 0);

  const { path, query } = parseHash();
  const app = $('#app');
  if (!state.user) {
    if (path !== '/login') return navigate('/login');
    return renderLogin(app);
  }
  if (path === '/login' || path === '/') return navigate(HOME[state.user.role]);

  for (const r of ROUTES) {
    const m = path.match(r.re);
    if (!m) continue;
    if (!r.roles.includes(state.user.role)) return navigate(HOME[state.user.role]);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const main = layout(app, path);
    const ctx = {
      main,
      params,
      query,
      user: state.user,
      setTitle: (title, back) => setTitle(title, back),
      wide: (on = true) => main.classList.toggle('wide', on),
    };
    try {
      state.cleanup = (await r.view(ctx)) || null;
    } catch (e) {
      render(main, errorBox(e));
    }
    return;
  }
  navigate(HOME[state.user.role]);
}

function layout(app, path) {
  const u = state.user;
  const tabs = TABS[u.role];
  render(
    app,
    h`<header class="topbar">
        <button class="back hidden" aria-label="뒤로">‹</button>
        <h1></h1>
        <div class="who">${u.name} · ${ROLE_LABEL[u.role]}${u.supervisorType ? `(${u.supervisorType})` : ''}<br /><button data-logout>로그아웃</button></div>
      </header>
      <main></main>
      <nav class="tabbar">
        ${tabs.map(([href, ic, label]) => h`<a href="#${href}" class="${path === href || path.startsWith(href + '/') ? 'on' : ''}"><span class="ic">${ic}</span>${label}</a>`)}
      </nav>`,
  );
  $('[data-logout]', app).onclick = async () => {
    if (state.leaveGuard && !state.leaveGuard()) return;
    await post('/auth/logout').catch(() => {});
    state.user = null;
    navigate('/login');
  };
  return $('main', app);
}

function setTitle(title, back) {
  document.title = `${title} · KIIP 구술평가`;
  $('.topbar h1').textContent = title;
  const b = $('.topbar .back');
  b.classList.toggle('hidden', !back);
  b.onclick = () => navigate(back);
}

function renderLogin(app) {
  document.title = '로그인 · KIIP 구술평가';
  render(
    app,
    h`<div class="login-wrap">
      <form class="login-card" autocomplete="on">
        <div class="logo"><img src="/icon.svg" alt="" /><h1>KIIP 구술평가</h1></div>
        <p class="sub">구술평가 영상 제출 · 채점 지원 시스템</p>
        <label class="field"><span>아이디</span><input type="text" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required /></label>
        <label class="field"><span>비밀번호</span><input type="password" name="password" autocomplete="current-password" required /></label>
        <div class="err-slot"></div>
        <button class="btn primary block lg" type="submit">로그인</button>
        <p class="hint" style="margin-top:14px;text-align:center">계정은 고사본부에서 발급합니다.</p>
      </form>
    </div>`,
  );
  const form = $('form', app);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', form);
    btn.disabled = true;
    $('.err-slot', form).innerHTML = '';
    try {
      const { user } = await post('/auth/login', { username: form.username.value, password: form.password.value });
      state.user = user;
      navigate(HOME[user.role]);
    } catch (err) {
      render($('.err-slot', form), errorBox(err));
    } finally {
      btn.disabled = false;
    }
  };
}

async function accountView({ main, user, setTitle }) {
  setTitle('내 정보');
  render(
    main,
    h`<div class="card">
        <dl class="kv">
          <dt>이름</dt><dd>${user.name}</dd>
          <dt>아이디</dt><dd>${user.username}</dd>
          <dt>구분</dt><dd>${ROLE_LABEL[user.role]}${user.supervisorType ? ` (${user.supervisorType}감독관)` : ''}</dd>
        </dl>
      </div>
      <form class="card">
        <h2>비밀번호 변경</h2>
        <label class="field"><span>현재 비밀번호</span><input type="password" name="current" autocomplete="current-password" required /></label>
        <label class="field"><span>새 비밀번호 (6자 이상)</span><input type="password" name="next" autocomplete="new-password" minlength="6" required /></label>
        <label class="field"><span>새 비밀번호 확인</span><input type="password" name="next2" autocomplete="new-password" required /></label>
        <button class="btn primary block" type="submit">변경</button>
      </form>`,
  );
  const form = $('form', main);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form.next.value !== form.next2.value) return toast('새 비밀번호가 일치하지 않습니다.', 'err');
    try {
      await post('/auth/password', { current: form.current.value, next: form.next.value });
      form.reset();
      toast('비밀번호가 변경되었습니다.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };
}

// Netlify 무료 요금제는 우측 하단에 숨길 수 없는 배지(iframe#nl-badge-frame)를 띄움 →
// 배지가 있으면 하단 탭·모달 버튼·저장 바를 배지 높이만큼 위로 올려 가리지 않게 함
function watchNetlifyBadge() {
  const apply = () => {
    const on = !!document.getElementById('nl-badge-frame');
    document.documentElement.style.setProperty('--nf-badge', on ? '60px' : '0px');
  };
  apply();
  new MutationObserver(apply).observe(document.body, { childList: true });
}

watchNetlifyBadge();
boot();
