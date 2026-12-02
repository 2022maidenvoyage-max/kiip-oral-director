import { get, post, put, del } from './api.js';
import { navigate } from './app.js';
import {
  $, $$, h, render, toast, modal, confirmDialog, loading, errorBox,
  fmtDate, fmtDateTime, todayYmd, txBadge, micBadge, downloadCsv,
} from './ui.js';

/* ═════════════════ 시험회차 목록 (마스터/채점자) ═════════════════ */

export async function examsList({ main, user, setTitle }) {
  const isMaster = user.role === 'master';
  setTitle(isMaster ? '시험회차 관리' : '채점 회차');
  render(main, loading());
  const { exams } = await get('/exams');
  const today = todayYmd();
  const upcoming = exams.filter((e) => e.date >= today).reverse();
  const past = exams.filter((e) => e.date < today);

  const examItem = (e) => {
    const groups = e.rooms.reduce((n, r) => n + r.groups.length, 0);
    const examinees = e.rooms.reduce((n, r) => n + r.groups.reduce((m, g) => m + g.examinees.length, 0), 0);
    const unassigned = e.rooms.filter((r) => !r.mainSupervisorId).length;
    return h`<a class="item" href="#/exams/${e.id}">
      <div class="grow">
        <div class="title">${e.name}</div>
        <div class="small muted">${fmtDate(e.date)} · ${e.venue || '장소 미정'}</div>
        <div class="row xs muted" style="margin-top:4px">
          <span>고사실 ${e.rooms.length}</span><span>· 조 ${groups}</span><span>· 응시생 ${examinees}명</span>
          ${isMaster && !e.graderIds?.length ? h`<span class="badge warn">채점자 미지정</span>` : ''}
          ${isMaster && unassigned ? h`<span class="badge warn">정감독관 미배정 ${unassigned}</span>` : ''}
        </div>
      </div>
      <span class="chev">›</span>
    </a>`;
  };

  render(
    main,
    h`${isMaster ? h`<a class="btn primary block lg" href="#/exams/new">+ 새 시험회차 만들기</a>` : ''}
    ${!exams.length
      ? h`<div class="empty"><div class="big">📋</div>${isMaster ? '등록된 시험회차가 없습니다.' : '채점이 배정된 시험회차가 없습니다.'}</div>`
      : h`
        ${upcoming.length ? h`<div class="section-title">예정 · 오늘</div><div class="list">${upcoming.map(examItem)}</div>` : ''}
        ${past.length ? h`<div class="section-title">지난 회차</div><div class="list">${past.map(examItem)}</div>` : ''}`}`,
  );
}

/* ═════════════════ 시험회차 생성/편집 (마스터) ═════════════════ */

export async function examEditor({ main, params, setTitle }) {
  const editing = !!params.id;
  setTitle(editing ? '시험회차 편집' : '새 시험회차', editing ? `/exams/${params.id}` : '/exams');
  render(main, loading());

  const [{ users }, examRes] = await Promise.all([get('/users'), editing ? get(`/exams/${params.id}`) : Promise.resolve(null)]);
  const sup = (type) => users.filter((u) => u.role === 'supervisor' && u.supervisorType === type && u.active);
  const graders = users.filter((u) => u.role === 'grader' && u.active);
  const userName = (id) => {
    const u = users.find((x) => x.id === id);
    return u ? `${u.name} (${u.username})` : '(삭제된 계정)';
  };

  const ex = examRes?.exam
    ? JSON.parse(JSON.stringify(examRes.exam))
    : { name: '', date: todayYmd(), venue: '', memo: '', rooms: [], graderIds: [] };
  for (const r of ex.rooms) for (const g of r.groups) g.text = g.examinees.join('\n');

  const countNos = (t) => (t || '').split(/[\s,;]+/).filter(Boolean).length;
  const nextGroupNo = (r) => r.groups.length + 1;

  const supSelect = (r, type, field) => {
    const list = sup(type);
    const cur = r[field];
    const extra = cur && !list.some((u) => u.id === cur) ? [{ id: cur, label: userName(cur) + ' - 비활성' }] : [];
    return h`<select data-bind="${field}" data-room>
      <option value="">— ${type}감독관 미배정 —</option>
      ${[...list.map((u) => ({ id: u.id, label: `${u.name} (${u.username})` })), ...extra].map(
        (o) => h`<option value="${o.id}" ${o.id === cur ? 'selected' : ''}>${o.label}</option>`,
      )}
    </select>`;
  };

  function draw() {
    const y = window.scrollY;
    render(
      main,
      h`<form class="stack" novalidate>
        <div class="card">
          <h2>기본 정보</h2>
          <label class="field"><span class="req">회차명</span><input type="text" data-bind="name" value="${ex.name}" placeholder="예: 2026년 12월 KIIP 종합평가 구술" /></label>
          <label class="field"><span class="req">시험일자</span><input type="date" data-bind="date" value="${ex.date}" /></label>
          <label class="field"><span>장소</span><input type="text" data-bind="venue" value="${ex.venue}" placeholder="예: OO대학교 국제관" /></label>
          <label class="field" style="margin-bottom:0"><span>메모</span><input type="text" data-bind="memo" value="${ex.memo || ''}" /></label>
        </div>

        <div class="section-title"><span class="grow">고사실 · 구술평가 조 (${ex.rooms.length})</span>
          <button type="button" class="btn sm" data-act="add-room">+ 고사실 추가</button></div>
        ${!ex.rooms.length ? h`<div class="card muted small">고사실을 추가하세요. 고사실마다 정/부 감독관을 배정하고 수험번호를 조로 묶어 구술평가 조를 정의합니다.</div>` : ''}
        ${ex.rooms.map(
          (r, ri) => h`<div class="room-card" data-ri="${ri}">
            <div class="room-head">
              <input type="text" data-bind="name" data-room value="${r.name}" placeholder="고사실명 (예: 301호)" class="grow" />
              <button type="button" class="btn sm danger" data-act="del-room">삭제</button>
            </div>
            <label class="field"><span>정감독관</span>${supSelect(r, '정', 'mainSupervisorId')}</label>
            <label class="field"><span>부감독관</span>${supSelect(r, '부', 'subSupervisorId')}</label>
            <div class="row" style="margin:6px 0 8px"><b class="grow small">구술평가 조 (${r.groups.length})</b>
              <button type="button" class="btn sm" data-act="auto-groups">수험번호로 자동 편성</button>
              <button type="button" class="btn sm" data-act="add-group">+ 조</button></div>
            ${r.groups.map(
              (g, gi) => h`<div class="group-row" data-gi="${gi}">
                <div class="row nowrap">
                  <input type="text" data-bind="name" data-group value="${g.name}" placeholder="조 이름" style="max-width:140px" />
                  <span class="xs muted grow" data-count>${countNos(g.text)}명</span>
                  <button type="button" class="btn sm ghost danger" data-act="del-group">✕</button>
                </div>
                <textarea data-bind="text" data-group placeholder="수험번호 (줄바꿈 또는 쉼표로 구분)">${g.text || ''}</textarea>
              </div>`,
            )}
          </div>`,
        )}

        <div class="section-title">구술채점자 지정 (<span data-gcount>${ex.graderIds.length}</span>명)</div>
        <div class="card check-list">
          ${!graders.length ? h`<div class="muted small">등록된 구술채점자 계정이 없습니다. [계정 관리]에서 먼저 생성하세요.</div>` : ''}
          ${graders.map(
            (u) => h`<label><input type="checkbox" data-grader="${u.id}" ${ex.graderIds.includes(u.id) ? 'checked' : ''} />
              <span class="grow">${u.name} <span class="muted small">(${u.username})</span></span></label>`,
          )}
        </div>

        <div class="sticky-bar row nowrap">
          ${editing ? h`<button type="button" class="btn danger" data-act="del-exam">회차 삭제</button>` : ''}
          <button type="submit" class="btn primary grow lg">${editing ? '저장' : '시험회차 생성'}</button>
        </div>
      </form>`,
    );
    window.scrollTo(0, y);
  }

  const ctxOf = (el) => {
    const ri = el.closest('[data-ri]')?.dataset.ri;
    const gi = el.closest('[data-gi]')?.dataset.gi;
    const room = ri !== undefined ? ex.rooms[ri] : null;
    const group = room && gi !== undefined ? room.groups[gi] : null;
    return { ri: Number(ri), gi: Number(gi), room, group };
  };

  main.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.grader) return;
    const key = el.dataset.bind;
    if (!key) return;
    const { room, group } = ctxOf(el);
    const target = el.hasAttribute('data-group') ? group : el.hasAttribute('data-room') ? room : ex;
    target[key] = el.value;
    if (key === 'text') el.closest('.group-row').querySelector('[data-count]').textContent = `${countNos(el.value)}명`;
  });
  main.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.grader) {
      const id = el.dataset.grader;
      ex.graderIds = el.checked ? [...new Set([...ex.graderIds, id])] : ex.graderIds.filter((x) => x !== id);
      $('[data-gcount]', main).textContent = ex.graderIds.length;
      return;
    }
    if (el.tagName === 'SELECT') {
      const { room } = ctxOf(el);
      room[el.dataset.bind] = el.value || null;
    }
  });

  main.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const { ri, gi, room } = ctxOf(b);
    switch (b.dataset.act) {
      case 'add-room':
        ex.rooms.push({ name: '', mainSupervisorId: null, subSupervisorId: null, groups: [] });
        draw();
        $$('.room-card', main).slice(-1)[0]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      case 'del-room':
        if (room.groups.length && !(await confirmDialog(`고사실 "${room.name || '이름 없음'}"과(와) 포함된 조 ${room.groups.length}개를 삭제할까요?`, { ok: '삭제', cls: 'danger' }))) return;
        ex.rooms.splice(ri, 1);
        draw();
        break;
      case 'add-group':
        room.groups.push({ name: `${nextGroupNo(room)}조`, text: '' });
        draw();
        break;
      case 'del-group':
        ex.rooms[ri].groups.splice(gi, 1);
        draw();
        break;
      case 'auto-groups': {
        const res = await modal({
          title: `${room.name || '고사실'} · 조 자동 편성`,
          body: h`<label class="field"><span>수험번호 목록</span><textarea name="nos" rows="6" placeholder="수험번호를 붙여넣으세요 (줄바꿈/쉼표/공백 구분)"></textarea></label>
            <div class="row nowrap">
              <label class="field grow"><span>조당 인원</span><input type="number" name="size" value="4" min="1" max="30" /></label>
              <label class="field grow"><span>시작 조 번호</span><input type="number" name="start" value="${nextGroupNo(room)}" min="1" /></label>
            </div>
            <div class="hint">입력 순서대로 묶어 "N조"를 기존 조 뒤에 추가합니다.</div>`,
          actions: [
            { label: '취소', value: null },
            {
              label: '조 생성',
              cls: 'primary',
              onClick: (m) => {
                const nos = $('[name=nos]', m).value.split(/[\s,;]+/).filter(Boolean);
                const size = Number($('[name=size]', m).value);
                const start = Number($('[name=start]', m).value);
                if (!nos.length) throw new Error('수험번호를 입력하세요.');
                if (!(size >= 1)) throw new Error('조당 인원을 확인하세요.');
                return { nos, size, start };
              },
            },
          ],
        });
        if (!res) return;
        for (let i = 0, n = res.start; i < res.nos.length; i += res.size, n++) {
          room.groups.push({ name: `${n}조`, text: res.nos.slice(i, i + res.size).join('\n') });
        }
        draw();
        toast(`${Math.ceil(res.nos.length / res.size)}개 조를 추가했습니다.`, 'ok');
        break;
      }
      case 'del-exam':
        if (!(await confirmDialog('이 시험회차를 삭제할까요?\n(업로드된 영상이 있으면 삭제할 수 없습니다.)', { ok: '삭제', cls: 'danger' }))) return;
        try {
          await del(`/exams/${params.id}`);
          toast('삭제되었습니다.', 'ok');
          navigate('/exams');
        } catch (err) {
          toast(err.message, 'err');
        }
        break;
    }
  });

  main.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', main);
    const payload = {
      name: ex.name,
      date: ex.date,
      venue: ex.venue,
      memo: ex.memo,
      graderIds: ex.graderIds,
      rooms: ex.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        mainSupervisorId: r.mainSupervisorId || null,
        subSupervisorId: r.subSupervisorId || null,
        groups: r.groups.map((g) => ({ id: g.id, name: g.name, examinees: (g.text || '').split(/[\s,;]+/).filter(Boolean) })),
      })),
    };
    btn.disabled = true;
    try {
      const { exam } = editing ? await put(`/exams/${params.id}`, payload) : await post('/exams', payload);
      toast('저장되었습니다.', 'ok');
      navigate(`/exams/${exam.id}`);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  draw();
}

/* ═════════════════ 회차별 제출 영상 현황 (마스터/채점자) ═════════════════ */

export async function examVideos({ main, params, user, setTitle, query }) {
  const isMaster = user.role === 'master';
  setTitle('제출 영상', '/exams');
  render(main, loading());
  let roomFilter = query.get('room') || 'all';
  let timer = null;
  let users = [];
  if (isMaster) users = (await get('/users')).users;
  const uname = (id) => {
    const u = users.find((x) => x.id === id);
    return u ? u.name : '미배정';
  };

  async function load() {
    const data = await get(`/exams/${params.id}/videos`);
    draw(data);
    clearTimeout(timer);
    if (data.videos.some((v) => ['queued', 'processing'].includes(v.transcript?.status))) timer = setTimeout(load, 20000);
  }

  function draw({ exam, videos, transcriptionEnabled }) {
    setTitle(exam.name, '/exams');
    const byGroup = {};
    for (const v of videos) (byGroup[v.groupId] ||= []).push(v);
    const allGroups = exam.rooms.flatMap((r) => r.groups);
    const submitted = allGroups.filter((g) => byGroup[g.id]?.length).length;
    const done = videos.filter((v) => v.transcript?.status === 'completed').length;
    const rooms = roomFilter === 'all' ? exam.rooms : exam.rooms.filter((r) => r.id === roomFilter);

    render(
      main,
      h`<div class="card">
          <div class="row"><div class="grow">
            <div class="title" style="font-weight:800;font-size:17px">${exam.name}</div>
            <div class="small muted">${fmtDate(exam.date)} · ${exam.venue || '장소 미정'}</div>
          </div>
          ${isMaster ? h`<a class="btn sm" href="#/exams/${exam.id}/edit">편집</a>` : ''}</div>
          <hr />
          <div class="row small">
            <span class="badge navy">제출 ${submitted} / ${allGroups.length}조</span>
            <span class="badge gray">영상 ${videos.length}건</span>
            <span class="badge ok">전사 완료 ${done}건</span>
          </div>
          ${isMaster && !transcriptionEnabled ? h`<div class="alert warn" style="margin:12px 0 0">자동전사 서비스가 설정되지 않았습니다. [설정]을 확인하세요.</div>` : ''}
        </div>
        ${exam.rooms.length > 1
          ? h`<div class="tabs">
              <button data-room="all" class="${roomFilter === 'all' ? 'on' : ''}">전체</button>
              ${exam.rooms.map((r) => h`<button data-room="${r.id}" class="${roomFilter === r.id ? 'on' : ''}">${r.name}</button>`)}
            </div>`
          : ''}
        ${!exam.rooms.length ? h`<div class="empty">고사실이 정의되지 않았습니다.</div>` : ''}
        ${rooms.map(
          (r) => h`<div class="section-title"><span class="grow">🏫 ${r.name}</span>
            ${isMaster ? h`<span class="xs muted">정 ${uname(r.mainSupervisorId)} · 부 ${uname(r.subSupervisorId)}</span>` : ''}</div>
            <div class="submission-grid">
            ${r.groups.map((g) => {
              const vs = byGroup[g.id] || [];
              return h`<div class="group-block">
                <div class="gh"><b class="grow">${g.name}</b>
                  ${vs.length ? h`<span class="badge ok">제출 ${vs.length}</span>` : h`<span class="badge gray">미제출</span>`}</div>
                <div class="chips" style="margin-top:6px">${g.examinees.map((n) => h`<span class="chip">${n}</span>`)}</div>
                ${vs.map(
                  (v) => h`<a class="vid-row" href="#/videos/${exam.id}/${v.id}">
                    <span class="ic">🎬</span>
                    <div class="grow">
                      <div class="row">${txBadge(v.transcript?.status)} ${micBadge(v.externalMic)}</div>
                      <div class="xs muted" style="margin-top:2px">${fmtDateTime(v.uploadedAt)} · ${v.uploadedByName}</div>
                    </div>
                    <span class="chev">›</span>
                  </a>`,
                )}
              </div>`;
            })}
            ${!r.groups.length ? h`<div class="muted small">정의된 조가 없습니다.</div>` : ''}
            </div>`,
        )}`,
    );
    $$('[data-room]', main).forEach((b) =>
      b.addEventListener('click', () => {
        roomFilter = b.dataset.room;
        draw({ exam, videos, transcriptionEnabled });
      }),
    );
  }

  await load();
  return () => clearTimeout(timer);
}

/* ═════════════════ 계정 관리 (마스터) ═════════════════ */

const roleText = (u) => (u.role === 'supervisor' ? `${u.supervisorType}감독관` : '구술채점자');

export async function usersView({ main, setTitle }) {
  setTitle('계정 관리');
  render(main, loading());
  let tab = 'supervisor';
  let q = '';
  let users = [];

  async function load() {
    users = (await get('/users')).users;
    draw();
  }

  function draw() {
    const list = users
      .filter((u) => u.role === tab)
      .filter((u) => !q || `${u.name} ${u.username} ${u.memo || ''}`.toLowerCase().includes(q.toLowerCase()));
    render(
      main,
      h`<div class="tabs">
          <button data-tab="supervisor" class="${tab === 'supervisor' ? 'on' : ''}">현장 구술감독관 (${users.filter((u) => u.role === 'supervisor').length})</button>
          <button data-tab="grader" class="${tab === 'grader' ? 'on' : ''}">구술채점자 (${users.filter((u) => u.role === 'grader').length})</button>
        </div>
        <div class="row nowrap" style="margin-bottom:12px">
          <button class="btn primary grow" data-act="bulk">일괄 생성</button>
          <button class="btn grow" data-act="add">+ 개별 추가</button>
        </div>
        <input type="search" placeholder="이름 · 아이디 검색" value="${q}" data-q style="margin-bottom:12px" />
        ${list.length
          ? h`<div class="list">${list.map(
              (u) => h`<button class="item" data-id="${u.id}">
                <div class="grow">
                  <div class="row"><span class="title">${u.name}</span>
                    ${u.role === 'supervisor' ? h`<span class="badge ${u.supervisorType === '정' ? 'navy' : 'info'}">${u.supervisorType}</span>` : ''}
                    ${!u.active ? h`<span class="badge err">비활성</span>` : ''}</div>
                  <div class="small muted">${u.username}${u.memo ? ` · ${u.memo}` : ''}</div>
                </div><span class="chev">›</span>
              </button>`,
            )}</div>`
          : h`<div class="empty"><div class="big">👥</div>계정이 없습니다.</div>`}`,
    );
  }

  main.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) {
      tab = t.dataset.tab;
      return draw();
    }
    const a = e.target.closest('[data-act]');
    if (a?.dataset.act === 'add') return addUser();
    if (a?.dataset.act === 'bulk') return bulkCreate();
    const item = e.target.closest('[data-id]');
    if (item) return editUser(users.find((u) => u.id === item.dataset.id));
  });
  main.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) {
      q = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const inp = $('[data-q]', main);
      inp.focus();
      inp.setSelectionRange(pos, pos);
    }
  });

  const typeField = (cur = '정') => h`<div class="field-label">감독관 구분</div>
    <div class="seg" style="margin-bottom:14px">
      <button type="button" data-type="정" class="${cur === '정' ? 'on' : ''}">정감독관</button>
      <button type="button" data-type="부" class="${cur === '부' ? 'on' : ''}">부감독관</button>
    </div>`;
  const wireType = (m) =>
    $$('[data-type]', m).forEach((b) =>
      b.addEventListener('click', () => {
        $$('[data-type]', m).forEach((x) => x.classList.toggle('on', x === b));
      }),
    );
  const pickedType = (m) => $('[data-type].on', m)?.dataset.type;

  async function addUser() {
    const created = await modal({
      title: `${tab === 'supervisor' ? '현장 구술감독관' : '구술채점자'} 계정 추가`,
      body: h`${tab === 'supervisor' ? typeField() : ''}
        <label class="field"><span class="req">아이디</span><input type="text" name="username" autocapitalize="none" placeholder="영문 소문자/숫자" /></label>
        <label class="field"><span>이름</span><input type="text" name="name" /></label>
        <label class="field"><span class="req">초기 비밀번호 (6자 이상)</span><input type="text" name="password" autocapitalize="none" /></label>
        <label class="field"><span>메모</span><input type="text" name="memo" placeholder="소속, 연락처 등" /></label>`,
      onOpen: wireType,
      actions: [
        { label: '취소', value: null },
        {
          label: '생성',
          cls: 'primary',
          onClick: async (m) =>
            (
              await post('/users', {
                role: tab,
                supervisorType: pickedType(m),
                username: $('[name=username]', m).value,
                name: $('[name=name]', m).value,
                password: $('[name=password]', m).value,
                memo: $('[name=memo]', m).value,
              })
            ).user,
        },
      ],
    });
    if (created) {
      toast('계정이 생성되었습니다.', 'ok');
      load();
    }
  }

  async function bulkCreate() {
    const isSup = tab === 'supervisor';
    const res = await modal({
      title: `${isSup ? '현장 구술감독관' : '구술채점자'} 계정 일괄 생성`,
      body: h`${isSup ? typeField() : ''}
        <div class="row nowrap">
          <label class="field grow"><span class="req">아이디 접두어</span><input type="text" name="prefix" value="${isSup ? 'sup' : 'grader'}" autocapitalize="none" /></label>
          <label class="field" style="width:90px"><span>자릿수</span><input type="number" name="digits" value="2" min="1" max="5" /></label>
        </div>
        <div class="row nowrap">
          <label class="field grow"><span>시작 번호</span><input type="number" name="start" value="1" min="0" /></label>
          <label class="field grow"><span class="req">생성 수 (최대 50)</span><input type="number" name="count" value="10" min="1" max="50" /></label>
        </div>
        <label class="field"><span>이름 접두어</span><input type="text" name="namePrefix" value="${isSup ? '감독관' : '채점자'}" /></label>
        <div class="field-label">비밀번호</div>
        <div class="seg" style="margin-bottom:10px">
          <button type="button" data-pw="random" class="on">계정별 무작위</button>
          <button type="button" data-pw="common">공통 비밀번호</button>
        </div>
        <label class="field hidden" data-common><span>공통 비밀번호 (6자 이상)</span><input type="text" name="password" autocapitalize="none" /></label>
        <div class="hint" data-preview></div>`,
      onOpen: (m) => {
        wireType(m);
        const preview = () => {
          const p = $('[name=prefix]', m).value.toLowerCase();
          const d = Number($('[name=digits]', m).value) || 2;
          const s = Number($('[name=start]', m).value) || 0;
          const c = Number($('[name=count]', m).value) || 0;
          $('[data-preview]', m).textContent = c ? `생성될 아이디: ${p}${String(s).padStart(d, '0')} ~ ${p}${String(s + c - 1).padStart(d, '0')}` : '';
        };
        m.addEventListener('input', preview);
        preview();
        $$('[data-pw]', m).forEach((b) =>
          b.addEventListener('click', () => {
            $$('[data-pw]', m).forEach((x) => x.classList.toggle('on', x === b));
            $('[data-common]', m).classList.toggle('hidden', b.dataset.pw !== 'common');
          }),
        );
      },
      actions: [
        { label: '취소', value: null },
        {
          label: '생성',
          cls: 'primary',
          onClick: async (m) =>
            (
              await post('/users/bulk', {
                role: tab,
                supervisorType: pickedType(m),
                prefix: $('[name=prefix]', m).value,
                digits: Number($('[name=digits]', m).value),
                start: Number($('[name=start]', m).value),
                count: Number($('[name=count]', m).value),
                namePrefix: $('[name=namePrefix]', m).value,
                passwordMode: $('[data-pw].on', m).dataset.pw,
                password: $('[name=password]', m).value,
              })
            ).created,
        },
      ],
    });
    if (!res) return;
    await load();
    showCredentials(res, '계정 생성 완료');
  }

  function showCredentials(list, title) {
    const rows = [['구분', '이름', '아이디', '비밀번호'], ...list.map((u) => [roleText(u), u.name, u.username, u.password])];
    modal({
      title,
      body: h`<div class="alert warn">비밀번호는 지금만 확인할 수 있습니다. CSV로 저장하거나 복사해 두세요.</div>
        <div class="tbl-wrap"><table class="tbl">
          <tr><th>이름</th><th>아이디</th><th>비밀번호</th></tr>
          ${list.map((u) => h`<tr><td>${u.name}</td><td>${u.username}</td><td><code>${u.password}</code></td></tr>`)}
        </table></div>`,
      actions: [
        {
          label: '복사',
          onClick: async () => {
            await navigator.clipboard.writeText(rows.map((r) => r.join('\t')).join('\n'));
            toast('클립보드에 복사했습니다.', 'ok');
            return false;
          },
        },
        {
          label: 'CSV 저장',
          onClick: () => {
            downloadCsv(`계정목록_${todayYmd()}.csv`, rows);
            return false;
          },
        },
        { label: '닫기', cls: 'primary', value: null },
      ],
    });
  }

  async function editUser(u) {
    const res = await modal({
      title: '계정 정보',
      body: h`<dl class="kv" style="margin-bottom:14px"><dt>아이디</dt><dd>${u.username}</dd><dt>구분</dt><dd>${roleText(u)}</dd><dt>생성일</dt><dd>${fmtDateTime(u.createdAt)}</dd></dl>
        ${u.role === 'supervisor' ? typeField(u.supervisorType) : ''}
        <label class="field"><span>이름</span><input type="text" name="name" value="${u.name}" /></label>
        <label class="field"><span>메모</span><input type="text" name="memo" value="${u.memo || ''}" /></label>
        <label class="row" style="margin-bottom:14px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''} style="width:20px;height:20px" /> 로그인 허용 (활성)</label>
        <div class="row">
          <button type="button" class="btn sm" data-reset>비밀번호 초기화</button>
          <button type="button" class="btn sm danger" data-delete>계정 삭제</button>
        </div>`,
      onOpen: (m) => {
        wireType(m);
        $('[data-reset]', m).onclick = async () => {
          if (!(await confirmDialog(`${u.name}(${u.username})의 비밀번호를 무작위로 초기화할까요?`))) return;
          try {
            const r = await put(`/users/${u.id}`, { resetPassword: true });
            m.remove();
            showCredentials([{ ...r.user, password: r.password }], '비밀번호 초기화 완료');
          } catch (err) {
            toast(err.message, 'err');
          }
        };
        $('[data-delete]', m).onclick = async () => {
          if (!(await confirmDialog(`${u.name}(${u.username}) 계정을 삭제할까요?`, { ok: '삭제', cls: 'danger' }))) return;
          try {
            await del(`/users/${u.id}`);
            m.remove();
            toast('삭제되었습니다.', 'ok');
            load();
          } catch (err) {
            toast(err.message, 'err');
          }
        };
      },
      actions: [
        { label: '취소', value: null },
        {
          label: '저장',
          cls: 'primary',
          onClick: async (m) =>
            put(`/users/${u.id}`, {
              name: $('[name=name]', m).value,
              memo: $('[name=memo]', m).value,
              active: $('[name=active]', m).checked,
              ...(u.role === 'supervisor' ? { supervisorType: pickedType(m) } : {}),
            }),
        },
      ],
    });
    if (res) {
      toast('저장되었습니다.', 'ok');
      load();
    }
  }

  await load();
}

/* ═════════════════ 설정 (마스터) ═════════════════ */

export async function settingsView({ main, setTitle, query }) {
  setTitle('설정');
  render(main, loading());
  const flash =
    query.get('google') === 'connected'
      ? h`<div class="alert ok">구글 계정이 연결되었습니다. 이제 영상 저장 폴더를 지정하세요.</div>`
      : query.get('google') === 'error'
        ? h`<div class="alert err">구글 연결 실패: ${query.get('msg') || ''}</div>`
        : '';

  async function load() {
    const s = await get('/settings');
    const g = s.google;
    render(
      main,
      h`${flash}
      <div class="card">
        <h2>① 구글드라이브 계정 연결</h2>
        ${!g.oauthConfigured
          ? h`<div class="alert err">GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 환경변수가 설정되지 않았습니다. README의 설정 가이드를 참고하세요.</div>`
          : g.connected
            ? h`<div class="row"><span class="badge ok">연결됨</span><b class="grow">${g.email}</b></div>
                <div class="xs muted" style="margin-top:4px">연결일시 ${fmtDateTime(g.connectedAt)}</div>
                <div class="row" style="margin-top:12px"><a class="btn sm" href="/api/google/connect">다른 계정으로 재연결</a><button class="btn sm danger" data-disconnect>연결 해제</button></div>`
            : h`<p class="small muted" style="margin-top:0">업로드 영상이 저장될 구글 계정을 연결합니다. 연결된 계정의 드라이브 용량을 사용합니다.</p>
                <a class="btn primary block" href="/api/google/connect">구글 계정 연결하기</a>`}
        <div class="hint" style="margin-top:10px">OAuth 승인된 리디렉션 URI: <code>${g.redirectUri}</code></div>
      </div>

      <div class="card">
        <h2>② 영상 저장 폴더</h2>
        ${g.rootFolderId
          ? h`<div class="row" style="margin-bottom:10px"><span class="badge ok">지정됨</span><b class="grow ellipsis">📁 ${g.rootFolderName}</b>
              <a class="btn sm" target="_blank" rel="noopener" href="https://drive.google.com/drive/folders/${g.rootFolderId}">열기</a></div>`
          : h`<div class="alert warn">저장 폴더가 지정되지 않으면 감독관이 영상을 업로드할 수 없습니다.</div>`}
        <form class="row nowrap" data-folder>
          <input type="text" name="folder" class="grow" placeholder="구글드라이브 폴더 URL 또는 ID" ${g.connected ? '' : 'disabled'} />
          <button class="btn primary" ${g.connected ? '' : 'disabled'}>지정</button>
        </form>
        ${g.connected ? h`<div class="hint">연결된 계정 <b>${g.email}</b>의 드라이브 폴더(또는 이 계정에 편집자로 공유된 폴더)여야 합니다.</div>` : ''}
        <div class="hint">폴더 구조: 지정 폴더 / [시험일자 회차명] / [고사실] / 영상파일 — 하위 폴더는 자동 생성됩니다.</div>
      </div>

      <div class="card">
        <h2>③ 자동전사 (화자 분리)</h2>
        <div class="row"><span class="badge ${s.transcription.enabled ? 'ok' : 'err'}">${s.transcription.enabled ? '사용 가능' : '미설정'}</span>
          <span class="grow small">${s.transcription.provider} · 한국어 · 화자 구분</span></div>
        ${!s.transcription.enabled ? h`<div class="hint">ASSEMBLYAI_API_KEY 환경변수를 설정하면 업로드 즉시 자동전사가 시작됩니다.</div>` : ''}
      </div>`,
    );
    $('[data-folder]', main)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await put('/settings/google-folder', { folder: e.target.folder.value });
        toast(`저장 폴더: ${r.rootFolderName}`, 'ok');
        load();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('[data-disconnect]', main)?.addEventListener('click', async () => {
      if (!(await confirmDialog('구글 계정 연결을 해제할까요?\n해제하면 업로드·영상 재생이 중단됩니다.', { ok: '해제', cls: 'danger' }))) return;
      await post('/google/disconnect');
      toast('연결이 해제되었습니다.');
      load();
    });
  }
  await load();
}
