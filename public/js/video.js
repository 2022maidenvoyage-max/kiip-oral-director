import { get, post, put, del } from './api.js';
import { setLeaveGuard, navigate } from './app.js';
import {
  $, $$, h, render, toast, modal, confirmDialog, loading, errorBox,
  fmtBytes, fmtClock, fmtDate, fmtDateTime, txBadge, micBadge, speakerStyle, downloadText,
} from './ui.js';

export async function videoView({ main, params, user, setTitle, wide }) {
  const { examId, vid } = params;
  const canTx = user.role === 'master' || user.role === 'grader';
  const canDownload = canTx;
  setTitle('영상 조회', user.role === 'supervisor' ? `/my-videos?exam=${examId}` : `/exams/${examId}`);
  wide();
  render(main, loading());

  let { exam, video, transcriptionEnabled } = await get(`/exams/${examId}/videos/${vid}`);
  const room = exam.rooms.find((r) => r.id === video.roomId);
  const group = room?.groups.find((g) => g.id === video.groupId);
  setTitle(`${room?.name || ''} · ${group?.name || ''}`, user.role === 'supervisor' ? `/my-videos?exam=${examId}` : `/exams/${examId}`);

  let pollTimer = null;
  let tx = null; // 현재 대본
  let mode = 'view'; // view | edit
  let draft = null;
  let mediaExp = 0;
  const disposers = [];

  render(
    main,
    h`<div class="video-layout">
      <div>
        <div class="player-wrap"><video class="player" controls playsinline preload="metadata"></video></div>
        <div class="card">
          <dl class="kv">
            <dt>시험회차</dt><dd>${exam.name} <span class="muted small">${fmtDate(exam.date)}</span></dd>
            <dt>고사실</dt><dd>${room?.name || '-'}</dd>
            <dt>구술평가 조</dt><dd>${group?.name || '-'}<div class="chips" style="margin-top:4px">${(group?.examinees || []).map((n) => h`<span class="chip">${n}</span>`)}</div></dd>
            <dt>외장마이크</dt><dd>${micBadge(video.externalMic)}</dd>
            <dt>업로드</dt><dd>${fmtDateTime(video.uploadedAt)}<br /><span class="small muted">${video.uploadedByName}</span></dd>
            <dt>파일</dt><dd class="small">${video.driveName}<br /><span class="muted">${fmtBytes(video.size)} · 원본명 ${video.fileName}</span></dd>
            <dt>자동전사</dt><dd data-status>${txBadge(video.transcript?.status)}</dd>
          </dl>
          ${canDownload ? h`<button class="btn block" style="margin-top:14px" data-dl-video>⬇ 영상 다운로드</button>` : ''}
          ${user.role === 'master' ? h`<button class="btn danger block" style="margin-top:8px" data-del-video>🗑 영상 삭제</button>` : ''}
          ${!canTx ? h`<div class="hint" style="margin-top:10px">감독관은 영상 조회만 가능합니다 (삭제·수정 불가).</div>` : ''}
        </div>
      </div>
      ${canTx ? h`<div data-tx></div>` : ''}
    </div>`,
  );

  /* ── 영상 재생 ── */
  const player = $('.player', main);
  async function loadMedia(keepTime = false) {
    const t = keepTime ? player.currentTime : 0;
    const wasPlaying = keepTime && !player.paused;
    try {
      const m = await get(`/exams/${examId}/videos/${vid}/media`);
      mediaExp = m.expiresAt;
      player.src = m.url;
      if (keepTime) {
        player.addEventListener('loadedmetadata', () => {
          player.currentTime = t;
          if (wasPlaying) player.play().catch(() => {});
        }, { once: true });
      }
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  let retried = 0;
  const errBox = document.createElement('div');
  $('.player-wrap', main).appendChild(errBox);
  player.addEventListener('error', () => {
    if (retried++ < 2) return loadMedia(true); // 링크 만료 등 → 새 링크로 이어 재생
    const code = player.error?.code;
    const why =
      code === 4
        ? '이 브라우저가 지원하지 않는 영상 형식(코덱)입니다. iPhone의 HEVC(고효율) 영상은 일부 PC·Android 브라우저에서 재생되지 않을 수 있습니다.'
        : code === 2
          ? '네트워크 오류로 영상을 불러오지 못했습니다.'
          : '영상을 재생할 수 없습니다.';
    render(
      errBox,
      h`<div class="alert err" style="margin:8px 0 0">${why} (오류 코드 ${code ?? '-'})
        <div class="row" style="margin-top:8px">
          <button class="btn sm" data-replay>다시 시도</button>
          ${canDownload ? h`<span class="small">또는 아래 [영상 다운로드] 후 기기의 동영상 앱으로 재생하세요.</span>` : ''}
        </div></div>`,
    );
    // 진단: 서버가 구간(Range) 요청에 어떻게 응답하는지 표시
    const diag = document.createElement('div');
    diag.className = 'xs muted';
    diag.style.marginTop = '6px';
    $('.alert', errBox).appendChild(diag);
    diag.textContent = '진단 중…';
    fetch(player.currentSrc || player.src, { headers: { range: 'bytes=0-1' } })
      .then(async (r) => {
        const body = r.status >= 400 ? ` · ${(await r.text()).slice(0, 80)}` : (r.body?.cancel(), '');
        diag.textContent = `진단: 응답 ${r.status} · ${r.headers.get('content-type') || '-'} · range ${r.headers.get('content-range') || '없음'} · ${navigator.userAgent.match(/(iPhone|iPad|Android|Mac OS X|Windows)[^;)]*/)?.[0] || ''}${body}`;
      })
      .catch((e) => (diag.textContent = `진단: 요청 실패 (${e.message})`));
    $('[data-replay]', errBox).onclick = () => {
      retried = 0;
      errBox.innerHTML = '';
      loadMedia(true);
    };
  });
  player.addEventListener('playing', () => {
    retried = 0;
    errBox.innerHTML = '';
  });
  // 링크 만료 전에 미리 갱신
  const refresher = setInterval(() => {
    if (mediaExp && mediaExp - Date.now() < 3 * 60e3) loadMedia(true);
  }, 60e3);
  disposers.push(() => clearInterval(refresher));
  loadMedia();

  $('[data-dl-video]', main)?.addEventListener('click', async () => {
    try {
      const m = await get(`/exams/${examId}/videos/${vid}/media?download=1`);
      const a = document.createElement('a');
      a.href = m.url;
      a.download = video.driveName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  $('[data-del-video]', main)?.addEventListener('click', async () => {
    const ok = await confirmDialog(
      `${room?.name || ''} ${group?.name || ''} 영상을 삭제할까요?\n\n` +
        `• 구글드라이브 원본은 휴지통으로 이동합니다 (30일 안에 드라이브에서 복구 가능)\n` +
        `• 자동전사 대본과 편집 이력은 앱에서 영구 삭제됩니다\n\n파일: ${video.driveName}`,
      { ok: '삭제', cls: 'danger', title: '영상 삭제' },
    );
    if (!ok) return;
    try {
      const r = await del(`/exams/${examId}/videos/${vid}`);
      setLeaveGuard(null);
      toast(r.driveTrashed ? '삭제했습니다. 드라이브 원본은 휴지통으로 이동했습니다.' : '삭제했습니다. (드라이브 원본은 이미 없었습니다)', 'ok');
      navigate(`/exams/${examId}`);
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  if (!canTx) return () => disposers.forEach((f) => f());

  /* ── 대본 ── */
  const box = $('[data-tx]', main);
  const keysOf = () => Object.keys(tx?.speakers || {}).sort();
  const spkName = (k, speakers = tx.speakers) => speakers?.[k] || `화자 ${k}`;
  const spkTag = (k, speakers) => h`<span class="spk" style="${speakerStyle(k, keysOf())}">${spkName(k, speakers)}</span>`;

  async function refreshStatus() {
    clearTimeout(pollTimer);
    try {
      ({ video } = await get(`/exams/${examId}/videos/${vid}`));
      $('[data-status]', main).innerHTML = txBadge(video.transcript?.status).__html;
    } catch {}
    await drawTx();
  }

  async function drawTx() {
    clearTimeout(pollTimer);
    const st = video.transcript?.status || 'pending';
    if (st !== 'completed') {
      const msg = {
        pending: transcriptionEnabled ? '아직 자동전사가 실시되지 않았습니다.' : '자동전사 서비스가 설정되지 않았습니다. 고사본부에 문의하세요.',
        queued: '자동전사 대기 중입니다. 완료되면 이 화면에 대본이 자동으로 표시됩니다.',
        processing: '자동전사가 진행 중입니다. 완료되면 이 화면에 대본이 자동으로 표시됩니다.',
        error: `자동전사 중 오류가 발생했습니다: ${video.transcript?.error || ''}`,
      }[st];
      render(
        box,
        h`<div class="section-title" style="margin-top:0"><span class="grow">📝 자동전사 대본</span>${txBadge(st)}</div>
        <div class="card">
          <div class="alert ${st === 'error' ? 'err' : st === 'pending' ? 'warn' : 'info'}" style="margin:0 0 12px">${msg}</div>
          <p class="small muted" style="margin:0 0 12px">자동전사가 완료되지 않아도 영상은 바로 시청할 수 있습니다.</p>
          <div class="row">
            ${['pending', 'error'].includes(st) && transcriptionEnabled ? h`<button class="btn primary" data-start>${st === 'error' ? '자동전사 다시 시도' : '자동전사 시작'}</button>` : ''}
            ${['queued', 'processing'].includes(st) ? h`<button class="btn" data-refresh>상태 새로고침</button>` : ''}
          </div>
          ${video.transcript?.requestedAt ? h`<div class="hint" style="margin-top:10px">요청 시각 ${fmtDateTime(video.transcript.requestedAt)}</div>` : ''}
        </div>`,
      );
      $('[data-refresh]', box)?.addEventListener('click', refreshStatus);
      $('[data-start]', box)?.addEventListener('click', () => startTx(false));
      if (['queued', 'processing'].includes(st)) pollTimer = setTimeout(refreshStatus, 15000);
      return;
    }
    if (!tx) {
      render(box, loading('대본 불러오는 중…'));
      try {
        tx = (await get(`/exams/${examId}/videos/${vid}/transcript`)).transcript;
      } catch (e) {
        return render(box, errorBox(e));
      }
      if (!tx) return render(box, h`<div class="alert warn">대본 데이터를 찾을 수 없습니다.</div>`);
    }
    mode === 'edit' ? drawEdit() : drawView();
  }

  async function startTx(force) {
    if (force && !(await confirmDialog('자동전사를 다시 실행할까요?\n완료되면 현재 대본이 새 결과로 교체됩니다 (이전 버전은 편집 이력에 보관).', { ok: '재실행' }))) return;
    try {
      ({ video } = await post(`/exams/${examId}/videos/${vid}/transcribe`, { force }));
      tx = null;
      toast('자동전사를 요청했습니다.', 'ok');
      $('[data-status]', main).innerHTML = txBadge(video.transcript?.status).__html;
      drawTx();
    } catch (e) {
      toast(e.message, 'err');
      refreshStatus();
    }
  }

  function drawView() {
    const keys = keysOf();
    render(
      box,
      h`<div class="section-title" style="margin-top:0"><span class="grow">📝 자동전사 대본 <span class="badge gray">v${tx.version}</span></span>${txBadge('completed')}</div>
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <button class="btn sm primary" data-edit>✏️ 편집</button>
          <button class="btn sm" data-dl-tx>⬇ 대본 다운로드</button>
          <button class="btn sm" data-history>🕘 편집 이력</button>
          ${user.role === 'master' ? h`<button class="btn sm ghost" data-rerun>다시 자동전사</button>` : ''}
        </div>
        <div class="xs muted">최종 수정 ${fmtDateTime(tx.updatedAt)} · ${tx.updatedByName}</div>
        <div class="row" style="margin:10px 0 4px">${keys.map((k) => spkTag(k))}</div>
        <hr />
        ${tx.segments.length
          ? h`<div class="seg-list">${tx.segments.map(
              (s) => h`<div class="seg-line" data-start="${s.start}" data-end="${s.end}">
                <button class="seg-time" data-seek="${s.start}">${fmtClock(s.start)}</button>
                <div>${spkTag(s.speaker)}<span class="seg-text">${s.text}</span></div>
              </div>`,
            )}</div>`
          : h`<div class="muted">인식된 발화가 없습니다.</div>`}
      </div>`,
    );
    $('[data-edit]', box).onclick = () => {
      mode = 'edit';
      draft = { segments: tx.segments.map((s) => ({ ...s })), speakers: { ...tx.speakers } };
      setLeaveGuard(() => !isDirty() || confirm('저장하지 않은 편집 내용이 있습니다. 이동할까요?'));
      drawEdit();
    };
    $('[data-dl-tx]', box).onclick = downloadTranscript;
    $('[data-history]', box).onclick = showHistory;
    $('[data-rerun]', box)?.addEventListener('click', () => startTx(true));
  }

  const isDirty = () =>
    draft &&
    (draft.segments.some((s, i) => s.text !== tx.segments[i].text || s.speaker !== tx.segments[i].speaker) ||
      Object.keys(draft.speakers).some((k) => (draft.speakers[k] || '') !== (tx.speakers[k] || '')));

  function drawEdit() {
    const keys = keysOf();
    render(
      box,
      h`<div class="section-title" style="margin-top:0"><span class="grow">✏️ 대본 편집 <span class="badge gray">v${tx.version} 기준</span></span></div>
      <div class="card">
        <div class="field-label">화자 이름 지정</div>
        ${keys.map(
          (k) => h`<div class="row nowrap" style="margin-bottom:6px">
            <span class="spk" style="${speakerStyle(k, keys)};min-width:52px;text-align:center">화자 ${k}</span>
            <input type="text" class="grow" data-spkname="${k}" value="${draft.speakers[k] || ''}" placeholder="예: 감독관, 응시자 ${k}" />
          </div>`,
        )}
        <div class="hint">발화 구간의 화자가 잘못 인식된 경우 각 구간에서 화자를 변경하세요.</div>
      </div>
      <div class="stack">
        ${draft.segments.map(
          (s, i) => h`<div class="seg-edit" data-i="${i}">
            <div class="row nowrap">
              <button class="seg-time" data-seek="${s.start}">▶ ${fmtClock(s.start)}</button>
              <select data-spk>${keys.map((k) => h`<option value="${k}" ${k === s.speaker ? 'selected' : ''}>${draft.speakers[k] || `화자 ${k}`}</option>`)}</select>
            </div>
            <textarea data-text rows="2">${s.text}</textarea>
          </div>`,
        )}
      </div>
      <div class="sticky-bar row nowrap">
        <button class="btn" data-cancel>취소</button>
        <button class="btn primary grow" data-save>저장 (v${tx.version + 1})</button>
      </div>`,
    );
    $$('textarea[data-text]', box).forEach(autoGrow);
  }

  function autoGrow(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 2 + 'px';
  }

  box.addEventListener('input', (e) => {
    if (mode !== 'edit') return;
    const t = e.target;
    if (t.dataset.spkname !== undefined) {
      draft.speakers[t.dataset.spkname] = t.value;
      return;
    }
    const wrap = t.closest('[data-i]');
    if (!wrap) return;
    const i = Number(wrap.dataset.i);
    if (t.matches('[data-text]')) {
      draft.segments[i].text = t.value;
      autoGrow(t);
    }
    markChanged(wrap, i);
  });
  box.addEventListener('change', (e) => {
    if (mode !== 'edit') return;
    const t = e.target;
    if (t.dataset.spkname !== undefined) {
      // 화자 이름 변경 → 선택 목록 라벨 갱신
      $$('select[data-spk]', box).forEach((sel) =>
        [...sel.options].forEach((o) => (o.textContent = draft.speakers[o.value] || `화자 ${o.value}`)),
      );
      return;
    }
    const wrap = t.closest('[data-i]');
    if (wrap && t.matches('[data-spk]')) {
      const i = Number(wrap.dataset.i);
      draft.segments[i].speaker = t.value;
      markChanged(wrap, i);
    }
  });
  function markChanged(wrap, i) {
    const a = draft.segments[i];
    const b = tx.segments[i];
    wrap.classList.toggle('changed', a.text !== b.text || a.speaker !== b.speaker);
  }

  box.addEventListener('click', async (e) => {
    const seek = e.target.closest('[data-seek]');
    if (seek) {
      player.currentTime = Number(seek.dataset.seek) / 1000;
      player.play().catch(() => {});
      if (window.innerWidth < 900) player.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (e.target.closest('[data-cancel]')) {
      if (isDirty() && !(await confirmDialog('편집 내용을 버리고 취소할까요?', { ok: '버리기', cls: 'danger' }))) return;
      mode = 'view';
      draft = null;
      setLeaveGuard(null);
      drawView();
    }
    if (e.target.closest('[data-save]')) save();
  });

  async function save() {
    if (!isDirty()) return toast('변경된 내용이 없습니다.');
    const memo = await modal({
      title: '대본 저장',
      body: h`<label class="field"><span>수정 사유 (선택)</span><input type="text" name="memo" placeholder="예: 응시자 발화 오인식 수정" /></label>
        <div class="hint">저장 시 새 버전(v${tx.version + 1})이 생성되며, 수정자·시각·변경 내용이 이력에 기록됩니다.</div>`,
      actions: [
        { label: '취소', value: null },
        { label: '저장', cls: 'primary', onClick: (m) => ({ memo: $('[name=memo]', m).value }) },
      ],
    });
    if (!memo) return;
    try {
      const changed = draft.segments.filter((s, i) => s.text !== tx.segments[i].text || s.speaker !== tx.segments[i].speaker);
      const r = await put(`/exams/${examId}/videos/${vid}/transcript`, {
        baseVersion: tx.version,
        segments: changed.map(({ id, text, speaker }) => ({ id, text, speaker })),
        speakers: draft.speakers,
        memo: memo.memo,
      });
      tx = r.transcript;
      mode = 'view';
      draft = null;
      setLeaveGuard(null);
      toast(`저장되었습니다 (v${tx.version}).`, 'ok');
      drawView();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  // 재생 위치에 해당하는 발화 강조
  player.addEventListener('timeupdate', () => {
    if (mode !== 'view') return;
    const ms = player.currentTime * 1000;
    $$('.seg-line', box).forEach((el) => el.classList.toggle('active', ms >= Number(el.dataset.start) && ms < Number(el.dataset.end)));
  });

  function transcriptText(t = tx, version = tx.version, at = tx.updatedAt, by = tx.updatedByName) {
    const lines = [
      'KIIP 구술평가 자동전사 대본',
      `시험회차: ${exam.date} ${exam.name}`,
      `고사실: ${room?.name || ''} / 조: ${group?.name || ''} (수험번호: ${(group?.examinees || []).join(', ')})`,
      `외장마이크: ${video.externalMic ? '사용' : '미사용'}`,
      `영상: ${video.driveName}`,
      `대본 버전: v${version} (수정 ${fmtDateTime(at)} · ${by})`,
      '─'.repeat(40),
      '',
      ...t.segments.map((s) => `[${fmtClock(s.start, true)}] ${spkName(s.speaker, t.speakers)}: ${s.text}`),
    ];
    return lines.join('\r\n');
  }

  function downloadTranscript() {
    downloadText(`${video.driveName.replace(/\.[^.]+$/, '')}_대본_v${tx.version}.txt`, transcriptText());
  }

  async function showHistory() {
    let history;
    try {
      ({ history } = await get(`/exams/${examId}/videos/${vid}/history`));
    } catch (e) {
      return toast(e.message, 'err');
    }
    const kindLabel = { auto: '자동전사', retranscribe: '자동전사 재실행', edit: '편집' };
    const pick = await modal({
      title: '대본 편집 이력',
      body: h`<div class="list">${history.map(
        (it) => h`<button class="item" data-ver="${it.version}">
          <div class="grow">
            <div class="row"><b>v${it.version}</b><span class="badge ${it.kind === 'edit' ? 'navy' : 'gray'}">${kindLabel[it.kind] || it.kind}</span>
              ${it.kind === 'edit' ? h`<span class="xs muted">변경 ${it.changes.length}건</span>` : ''}</div>
            <div class="xs muted">${fmtDateTime(it.at)} · ${it.byName}</div>
            ${it.memo ? h`<div class="small">${it.memo}</div>` : ''}
          </div><span class="chev">›</span>
        </button>`,
      )}</div>`,
      onOpen: (m) => $$('[data-ver]', m).forEach((b) => b.addEventListener('click', () => { m.remove(); showHistoryEntry(Number(b.dataset.ver)); })),
      actions: [{ label: '닫기', value: null }],
    });
    return pick;
  }

  async function showHistoryEntry(ver) {
    let entry;
    try {
      ({ entry } = await get(`/exams/${examId}/videos/${vid}/history/${ver}`));
    } catch (e) {
      return toast(e.message, 'err');
    }
    const sp = entry.snapshot.speakers;
    const fieldLabel = { text: '발화 내용', speaker: '화자', speakerName: '화자 이름' };
    await modal({
      title: `v${entry.version} 상세`,
      body: h`<div class="xs muted">${fmtDateTime(entry.at)} · ${entry.byName}</div>
        ${entry.memo ? h`<div class="small" style="margin-top:4px">사유: ${entry.memo}</div>` : ''}
        ${entry.changes.length
          ? h`<div class="field-label" style="margin-top:14px">변경 내용 (${entry.changes.length}건)</div>
            ${entry.changes.map(
              (c) => h`<div class="hist-change">
                <div class="xs muted">${c.start !== undefined ? `[${fmtClock(c.start)}] ` : ''}${fieldLabel[c.field] || c.field}${c.speaker ? ` (화자 ${c.speaker})` : ''}</div>
                <div><span class="diff-del">${c.field === 'speaker' ? `화자 ${c.before}` : c.before || '(빈칸)'}</span></div>
                <div><span class="diff-add">${c.field === 'speaker' ? `화자 ${c.after}` : c.after || '(빈칸)'}</span></div>
              </div>`,
            )}`
          : ''}
        <details style="margin-top:14px"><summary class="small">이 버전 전체 대본 보기</summary>
          <div class="seg-list" style="margin-top:8px">${entry.snapshot.segments.map(
            (s) => h`<div class="seg-line"><span class="seg-time">${fmtClock(s.start)}</span><div><b class="small">${sp[s.speaker] || `화자 ${s.speaker}`}</b> <span class="seg-text">${s.text}</span></div></div>`,
          )}</div>
        </details>`,
      actions: [
        {
          label: '이 버전 다운로드',
          onClick: () => {
            downloadText(`${video.driveName.replace(/\.[^.]+$/, '')}_대본_v${entry.version}.txt`, transcriptText(entry.snapshot, entry.version, entry.at, entry.byName));
            return false;
          },
        },
        { label: '닫기', cls: 'primary', value: null },
      ],
    });
  }

  await drawTx();
  return () => {
    clearTimeout(pollTimer);
    disposers.forEach((f) => f());
  };
}
