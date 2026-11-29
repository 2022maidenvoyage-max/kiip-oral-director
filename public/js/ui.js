// 공통 UI 유틸
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

/** 안전한 HTML 템플릿: 보간값은 자동 이스케이프, raw()/h`` 결과는 그대로 */
export const raw = (s) => ({ __html: String(s) });
const fmt = (v) => {
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(fmt).join('');
  if (typeof v === 'object' && '__html' in v) return v.__html;
  return esc(v);
};
export const h = (strings, ...vals) => raw(strings.reduce((acc, s, i) => acc + s + (i < vals.length ? fmt(vals[i]) : ''), ''));
export const render = (el, tpl) => {
  el.innerHTML = fmt(tpl);
};

export function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toast-root').appendChild(el);
  setTimeout(() => el.remove(), type === 'err' ? 5000 : 2800);
}

/**
 * 모달. body: h`` 템플릿. actions: [{label, cls, value, onClick?(modalEl) → false면 닫지 않음}]
 * 반환: Promise<value | null>
 */
export function modal({ title, body, actions = [{ label: '닫기', value: null }], onOpen, dismissible = true }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    render(
      back,
      h`<div class="modal" role="dialog" aria-modal="true">
        ${title ? h`<h3>${title}</h3>` : ''}
        <div class="modal-body">${body || ''}</div>
        <div class="actions">${actions.map((a, i) => h`<button class="btn ${a.cls || ''}" data-i="${i}">${a.label}</button>`)}</div>
      </div>`,
    );
    const close = (v) => {
      back.remove();
      resolve(v);
    };
    back.addEventListener('click', async (e) => {
      if (e.target === back && dismissible) return close(null);
      const b = e.target.closest('[data-i]');
      if (!b || !b.parentElement.classList.contains('actions')) return;
      const a = actions[Number(b.dataset.i)];
      if (a.onClick) {
        b.disabled = true;
        try {
          const r = await a.onClick(back);
          if (r === false) return;
          return close(r === undefined ? a.value : r);
        } catch (err) {
          toast(err.message, 'err');
          return;
        } finally {
          b.disabled = false;
        }
      }
      close(a.value);
    });
    $('#modal-root').appendChild(back);
    onOpen?.(back);
  });
}

export const confirmDialog = (message, { ok = '확인', cls = 'primary', title = '확인' } = {}) =>
  modal({ title, body: h`<p style="white-space:pre-wrap;margin:0">${message}</p>`, actions: [{ label: '취소', value: false }, { label: ok, cls, value: true }] });

export function fmtBytes(n) {
  if (!n && n !== 0) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i >= 2 ? 1 : 0)}${u[i]}`;
}

export function fmtClock(ms, withHour = false) {
  const t = Math.max(0, Math.floor((ms || 0) / 1000));
  const hh = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh || withHour ? `${p(hh)}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtDate(ymd) {
  if (!ymd) return '';
  const d = new Date(ymd + 'T00:00:00');
  const w = '일월화수목금토'[d.getDay()];
  return `${ymd.replace(/-/g, '.')} (${w})`;
}

export const todayYmd = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const TX_STATUS = {
  pending: { label: '자동전사 실시 전', cls: 'gray' },
  queued: { label: '자동전사 대기 중', cls: 'info' },
  processing: { label: '자동전사 진행 중', cls: 'warn' },
  completed: { label: '자동전사 완료', cls: 'ok' },
  error: { label: '자동전사 오류', cls: 'err' },
};

export function txBadge(status) {
  const s = TX_STATUS[status] || TX_STATUS.pending;
  return h`<span class="badge ${s.cls}"><span class="dot"></span>${s.label}</span>`;
}

export const micBadge = (ext) => (ext ? h`<span class="badge navy">🎙 외장마이크</span>` : h`<span class="badge gray">내장마이크</span>`);

const SPK_COLORS = [
  ['#e0eaff', '#3538cd'],
  ['#dcfae6', '#067647'],
  ['#fef0c7', '#b54708'],
  ['#fce7f6', '#c11574'],
  ['#d1e9ff', '#175cd3'],
  ['#ebe9fe', '#5925dc'],
  ['#fee4e2', '#b42318'],
  ['#e6f4f1', '#107569'],
];
export function speakerStyle(key, keys) {
  const i = Math.max(0, keys.indexOf(key)) % SPK_COLORS.length;
  return `background:${SPK_COLORS[i][0]};color:${SPK_COLORS[i][1]}`;
}

export function downloadText(filename, text) {
  const blob = new Blob(['﻿' + text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  downloadText(filename, csv);
}

export const loading = (msg = '불러오는 중…') => h`<div class="empty"><div class="muted">${msg}</div></div>`;
export const errorBox = (e) => h`<div class="alert err">${e.message || e}</div>`;
