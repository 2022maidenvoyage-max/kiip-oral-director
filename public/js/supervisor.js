import { get, post } from './api.js';
import { navigate, setLeaveGuard } from './app.js';
import { ResumableUpload, keepAwake } from './uploader.js';
import { $, $$, h, render, toast, modal, loading, errorBox, fmtBytes, fmtClock, fmtDate, fmtDateTime, todayYmd, txBadge, micBadge } from './ui.js';

function pickDefaultExam(exams) {
  const today = todayYmd();
  return (
    exams.find((e) => e.date === today) ||
    [...exams].filter((e) => e.date > today).sort((a, b) => a.date.localeCompare(b.date))[0] ||
    exams[0]
  );
}

/* ═════════════════ 영상 업로드 ═════════════════ */

export async function uploadView({ main, setTitle }) {
  setTitle('구술평가 영상 업로드');
  render(main, loading());
  const { exams } = await get('/exams');
  if (!exams.length) {
    render(main, h`<div class="empty"><div class="big">📭</div>배정된 시험회차 · 고사실이 없습니다.<br />고사본부에 문의하세요.</div>`);
    return;
  }

  const f = { examId: pickDefaultExam(exams).id, roomId: null, groupId: null, externalMic: null, file: null };
  let videos = [];
  let previewUrl = null;
  let cleanup = [];

  const exam = () => exams.find((e) => e.id === f.examId);
  const room = () => exam()?.rooms.find((r) => r.id === f.roomId);
  const group = () => room()?.groups.find((g) => g.id === f.groupId);
  const countFor = (gid) => videos.filter((v) => v.groupId === gid).length;

  async function selectExam(id) {
    f.examId = id;
    const rooms = exam().rooms;
    f.roomId = rooms.length === 1 ? rooms[0].id : null;
    f.groupId = null;
    videos = [];
    drawForm();
    try {
      videos = (await get(`/exams/${id}/videos`)).videos;
      if (f.examId === id) drawForm();
    } catch {}
  }

  function drawForm() {
    const e = exam();
    const r = room();
    const g = group();
    const ready = f.examId && f.roomId && f.groupId && f.externalMic !== null && f.file;
    render(
      main,
      h`<form class="card" data-form novalidate>
        <label class="field"><span class="req">시험회차</span>
          <select name="exam">${exams.map((x) => h`<option value="${x.id}" ${x.id === f.examId ? 'selected' : ''}>${x.date} ${x.name}</option>`)}</select>
          <div class="hint">${fmtDate(e.date)} · ${e.venue || ''}</div></label>

        <label class="field"><span class="req">고사실</span>
          <select name="room"><option value="">고사실 선택</option>
            ${e.rooms.map((x) => h`<option value="${x.id}" ${x.id === f.roomId ? 'selected' : ''}>${x.name}</option>`)}</select></label>

        <label class="field"><span class="req">구술평가 조</span>
          <select name="group" ${r ? '' : 'disabled'}><option value="">${r ? '조 선택' : '고사실을 먼저 선택하세요'}</option>
            ${(r?.groups || []).map((x) => {
              const n = countFor(x.id);
              return h`<option value="${x.id}" ${x.id === f.groupId ? 'selected' : ''}>${x.name} (${x.examinees.length}명)${n ? ` · 제출됨 ${n}건` : ''}</option>`;
            })}</select>
          ${g ? h`<div class="chips" style="margin-top:8px">${g.examinees.map((n) => h`<span class="chip">${n}</span>`)}</div>` : ''}
          ${g && countFor(g.id) ? h`<div class="alert warn" style="margin:8px 0 0">이 조는 이미 ${countFor(g.id)}건이 제출되었습니다. 추가 제출 시 별도 영상으로 저장됩니다.</div>` : ''}
        </label>

        <div class="field">
          <div class="field-label req">외장마이크 사용 여부</div>
          <div class="seg">
            <button type="button" data-mic="1" class="${f.externalMic === true ? 'on' : ''}">🎙 사용</button>
            <button type="button" data-mic="0" class="${f.externalMic === false ? 'on' : ''}">미사용</button>
          </div>
        </div>

        <div class="field">
          <div class="field-label req">영상 파일</div>
          <label class="filebox ${f.file ? 'has' : ''}">
            <input type="file" accept="video/*" name="file" />
            ${f.file
              ? h`<div class="row nowrap"><span style="font-size:26px">🎬</span><div class="grow">
                  <div class="ellipsis" style="font-weight:700">${f.file.name}</div>
                  <div class="small muted">${fmtBytes(f.file.size)} <span data-duration></span></div></div>
                  <span class="btn sm">변경</span></div>`
              : h`<div class="big">📁</div><div style="font-weight:700">영상 선택</div><div class="small muted">갤러리 또는 파일에서 녹화 영상을 선택하세요</div>`}
          </label>
          ${f.file ? h`<video class="preview-video" src="${previewUrl}" controls playsinline preload="metadata"></video>` : ''}
        </div>

        <button class="btn teal block lg" type="submit" ${ready ? '' : 'disabled'}>제출하기</button>
      </form>`,
    );
    const vid = $('.preview-video', main);
    if (vid)
      vid.onloadedmetadata = () => {
        const d = $('[data-duration]', main);
        if (d && isFinite(vid.duration)) d.textContent = `· ${fmtClock(vid.duration * 1000)}`;
      };
  }

  main.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'exam') return selectExam(t.value);
    if (t.name === 'room') {
      f.roomId = t.value || null;
      f.groupId = null;
    }
    if (t.name === 'group') f.groupId = t.value || null;
    if (t.name === 'file') {
      const file = t.files?.[0];
      if (!file) return;
      if (file.type && !file.type.startsWith('video/')) {
        toast('영상 파일만 업로드할 수 있습니다.', 'err');
        return;
      }
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      f.file = file;
      previewUrl = URL.createObjectURL(file);
    }
    drawForm();
  });
  main.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mic]');
    if (m) {
      f.externalMic = m.dataset.mic === '1';
      drawForm();
    }
  });
  main.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.matches('[data-form]')) return;
    const e1 = exam(), r = room(), g = group();
    const ok = await modal({
      title: '제출 내용 확인',
      body: h`<dl class="kv">
        <dt>시험회차</dt><dd>${e1.date} ${e1.name}</dd>
        <dt>고사실</dt><dd>${r.name}</dd>
        <dt>구술평가 조</dt><dd>${g.name} <span class="muted small">(${g.examinees.join(', ')})</span></dd>
        <dt>외장마이크</dt><dd>${f.externalMic ? '사용' : '미사용'}</dd>
        <dt>파일</dt><dd>${f.file.name} (${fmtBytes(f.file.size)})</dd>
      </dl>
      <div class="alert info" style="margin:14px 0 0">업로드가 끝날 때까지 화면을 끄거나 다른 앱으로 전환하지 마세요. Wi-Fi 환경을 권장합니다.</div>`,
      actions: [
        { label: '취소', value: false },
        { label: '업로드 시작', cls: 'teal', value: true },
      ],
    });
    if (ok) startUpload();
  });

  async function startUpload() {
    const meta = { exam: exam(), room: room(), group: group(), externalMic: f.externalMic, file: f.file };
    let up = null;
    let session = null;
    let release = keepAwake();
    let uploading = true;
    const beforeUnload = (e) => {
      if (uploading) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    setLeaveGuard(() => !uploading || confirm('업로드가 진행 중입니다. 이동하면 업로드가 중단됩니다. 이동할까요?'));
    const stopAll = () => {
      uploading = false;
      up?.abort();
      release?.();
      release = null;
      window.removeEventListener('beforeunload', beforeUnload);
    };
    cleanup.push(stopAll);

    const samples = [];
    function drawProgress(sent, total, note = '') {
      const pct = total ? Math.floor((sent / total) * 100) : 0;
      const now = Date.now();
      samples.push([now, sent]);
      while (samples.length > 2 && now - samples[0][0] > 8000) samples.shift();
      const [t0, s0] = samples[0];
      const speed = now > t0 ? ((sent - s0) / (now - t0)) * 1000 : 0;
      const eta = speed > 0 ? ((total - sent) / speed) * 1000 : null;
      const box = $('[data-progress]', main);
      if (!box) return;
      $('.big-pct', box).textContent = `${pct}%`;
      $('.progress > div', box).style.width = `${pct}%`;
      $('[data-sent]', box).textContent = `${fmtBytes(sent)} / ${fmtBytes(total)}`;
      $('[data-speed]', box).textContent = speed > 0 ? `${fmtBytes(speed)}/s · 남은 시간 약 ${fmtClock(eta)}` : '';
      $('[data-note]', box).textContent = note;
    }

    render(
      main,
      h`<div class="card" data-progress>
        <h2>업로드 중…</h2>
        <dl class="kv small" style="margin-bottom:16px">
          <dt>고사실 / 조</dt><dd>${meta.room.name} · ${meta.group.name}</dd>
          <dt>파일</dt><dd class="ellipsis">${meta.file.name}</dd>
        </dl>
        <div class="big-pct">0%</div>
        <div class="progress" style="margin:8px 0"><div></div></div>
        <div class="row small muted"><span data-sent class="grow"></span><span data-speed></span></div>
        <div class="small" data-note style="color:var(--warn);margin-top:6px"></div>
        <div class="alert warn" style="margin-top:14px">⚠️ 업로드가 끝날 때까지 이 화면을 유지하세요.</div>
        <div data-actions class="row nowrap"><button class="btn danger block" data-cancel>업로드 취소</button></div>
      </div>`,
    );

    const actions = () => $('[data-actions]', main);
    actions().addEventListener('click', async (e) => {
      if (e.target.closest('[data-cancel]')) {
        if (!confirm('업로드를 취소할까요?')) return;
        stopAll();
        toast('업로드가 취소되었습니다.');
        drawForm();
      }
      if (e.target.closest('[data-retry]')) run(true);
    });

    async function run(resume) {
      uploading = true;
      release ||= keepAwake();
      render(actions(), h`<button class="btn danger block" data-cancel>업로드 취소</button>`);
      try {
        if (!session) {
          drawProgress(0, meta.file.size, '업로드 준비 중…');
          session = await post('/uploads/init', {
            examId: meta.exam.id,
            roomId: meta.room.id,
            groupId: meta.group.id,
            externalMic: meta.externalMic,
            fileName: meta.file.name,
            size: meta.file.size,
            mimeType: meta.file.type,
          });
          up = new ResumableUpload(meta.file, session.uploadUrl, {
            onProgress: (s, t) => drawProgress(s, t),
            onRetry: (n) => drawProgress(up.offset, meta.file.size, `연결이 불안정합니다. 재시도 중… (${n})`),
          });
        }
        const result = await up.run(resume);
        drawProgress(meta.file.size, meta.file.size, '제출 확인 중…');
        const { video } = await post('/uploads/complete', { uploadId: session.uploadId, driveFileId: result?.id });
        stopAll();
        drawDone(video, meta);
      } catch (err) {
        if (!uploading) return; // 취소됨
        uploading = false;
        release?.();
        release = null;
        const box = $('[data-progress]', main);
        if (!box) return;
        $('h2', box).textContent = '업로드 중단됨';
        $('[data-note]', box).textContent = err.message;
        const canResume = !!up && !/만료|취소/.test(err.message);
        render(
          actions(),
          h`<button class="btn" data-cancel>${canResume ? '포기' : '돌아가기'}</button>
            ${canResume ? h`<button class="btn primary grow" data-retry>이어서 업로드</button>` : ''}`,
        );
        if (!canResume) session = null;
      }
    }
    run(false);
  }

  function drawDone(video, meta) {
    videos.push(video);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    f.file = null;
    f.groupId = null;
    f.externalMic = null;
    render(
      main,
      h`<div class="card">
        <div class="done-icon">✅</div>
        <h2 style="text-align:center">제출 완료</h2>
        <dl class="kv small">
          <dt>시험회차</dt><dd>${meta.exam.name}</dd>
          <dt>고사실 / 조</dt><dd>${meta.room.name} · ${meta.group.name}</dd>
          <dt>외장마이크</dt><dd>${meta.externalMic ? '사용' : '미사용'}</dd>
          <dt>파일</dt><dd>${video.driveName}</dd>
          <dt>자동전사</dt><dd>${txBadge(video.transcript?.status)}</dd>
        </dl>
        <div class="row nowrap" style="margin-top:18px">
          <a class="btn grow" href="#/my-videos">업로드 내역</a>
          <button class="btn teal grow" data-next>다음 조 업로드</button>
        </div>
      </div>`,
    );
    $('[data-next]', main).onclick = () => drawForm();
  }

  await selectExam(f.examId);
  return () => {
    cleanup.forEach((fn) => fn());
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  };
}

/* ═════════════════ 업로드 내역 (같은 회차 · 같은 고사실) ═════════════════ */

export async function myVideosView({ main, setTitle, query }) {
  setTitle('업로드 내역');
  render(main, loading());
  const { exams } = await get('/exams');
  if (!exams.length) {
    render(main, h`<div class="empty"><div class="big">📭</div>배정된 시험회차가 없습니다.</div>`);
    return;
  }
  let examId = query.get('exam') || pickDefaultExam(exams).id;
  let timer;

  async function load() {
    clearTimeout(timer);
    render(main, h`${header()}${loading()}`);
    wire();
    try {
      const { exam, videos } = await get(`/exams/${examId}/videos`);
      const byGroup = {};
      for (const v of videos) (byGroup[v.groupId] ||= []).push(v);
      render(
        main,
        h`${header()}
        <div class="alert info small">같은 시험회차 · 같은 고사실에 제출된 영상을 조회할 수 있습니다. (삭제·수정 불가)</div>
        ${exam.rooms.map(
          (r) => h`<div class="section-title">🏫 ${r.name}</div>
          <div class="submission-grid">
            ${r.groups.map((g) => {
              const vs = byGroup[g.id] || [];
              return h`<div class="group-block">
                <div class="gh"><b class="grow">${g.name}</b>${vs.length ? h`<span class="badge ok">제출 ${vs.length}</span>` : h`<span class="badge gray">미제출</span>`}</div>
                <div class="chips" style="margin-top:6px">${g.examinees.map((n) => h`<span class="chip">${n}</span>`)}</div>
                ${vs.map(
                  (v) => h`<a class="vid-row" href="#/videos/${exam.id}/${v.id}">
                    <span class="ic">🎬</span>
                    <div class="grow"><div class="row">${micBadge(v.externalMic)} ${txBadge(v.transcript?.status)}</div>
                      <div class="xs muted" style="margin-top:2px">${fmtDateTime(v.uploadedAt)} · ${v.uploadedByName}</div></div>
                    <span class="chev">›</span></a>`,
                )}
              </div>`;
            })}
          </div>`,
        )}`,
      );
      wire();
      if (videos.some((v) => ['queued', 'processing'].includes(v.transcript?.status))) timer = setTimeout(load, 30000);
    } catch (e) {
      render(main, h`${header()}${errorBox(e)}`);
      wire();
    }
  }

  const header = () =>
    exams.length > 1
      ? h`<select data-exam style="margin-bottom:12px">${exams.map((x) => h`<option value="${x.id}" ${x.id === examId ? 'selected' : ''}>${x.date} ${x.name}</option>`)}</select>`
      : h`<div class="small muted" style="margin-bottom:8px">${fmtDate(exams[0].date)} · ${exams[0].name}</div>`;

  function wire() {
    const sel = $('[data-exam]', main);
    if (sel)
      sel.onchange = () => {
        examId = sel.value;
        history.replaceState(null, '', `#/my-videos?exam=${examId}`);
        load();
      };
  }

  await load();
  return () => clearTimeout(timer);
}
