'use strict';

/* ---------------------------------------------------------------- utilidades */
const $ = (sel, root = document) => root.querySelector(sel);

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fmtBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};

const fmtDuration = (s) => {
  const n = Math.round(Number(s) || 0);
  if (!n) return null;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

const fmtDate = (ms) => {
  const d = new Date(ms);
  const now = Date.now();
  const diff = (now - ms) / 1000;
  if (diff < 60) return 'ahora mismo';
  if (diff < 3600) return `hace ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)} h`;
  if (diff < 604800) return `hace ${Math.floor(diff / 86400)} d`;
  return d.toLocaleDateString('es', { day: 'numeric', month: 'short' });
};

const thumbUrl = (u) => (u ? `/api/thumb?u=${encodeURIComponent(u)}` : '');

const hide = (sel) => { const el = $(sel); if (el) el.classList.add('hidden'); };

const ICON = {
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="14" height="14" rx="3"/><path d="M16.5 10l4-2.5v9l-4-2.5"/></svg>',
  photo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 16l-4.5-4.5L7 20"/></svg>',
  audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5l12 7.5-12 7.5z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
};

/* ---------------------------------------------------------------- estado */
const state = {
  settings: Object.assign({ cookies: 'none', quality: 'best' }, JSON.parse(localStorage.getItem('instasave') || '{}')),
  info: null,
  busy: false,
  jobId: null,
  pollTimer: null,
  statusTimer: null,
  lastUrl: '',
  downloadsDir: '',
  publicMode: false,
  ttlHours: 0,
};

function saveSettings() {
  localStorage.setItem('instasave', JSON.stringify(state.settings));
  const names = { none: 'no', firefox: 'Firefox', chrome: 'Chrome', edge: 'Edge', brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi', file: 'archivo' };
  const q = { best: 'mejor', 1080: '1080p', 720: '720p', 480: '480p' };
  $('#settingsSub').textContent = `Cookies: ${names[state.settings.cookies] || 'no'} · Calidad: ${q[state.settings.quality] || 'mejor'}`;
  $('#cookies').value = state.settings.cookies;
  $('#quality').value = state.settings.quality;
  $('#cookieFileField').hidden = state.settings.cookies !== 'file';
}

/* ---------------------------------------------------------------- toasts */
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }, kind === 'bad' ? 7000 : 4200);
}

/* ---------------------------------------------------------------- API */
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  let data = null;
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  if (!res.ok) throw new Error((data && data.error) || `Error ${res.status}`);
  return data;
}

/* ---------------------------------------------------------------- modo público */
let publicUiApplied = false;

function applyPublicUi() {
  if (publicUiApplied) return;
  publicUiApplied = true;

  const sel = $('#cookies');
  [...sel.querySelectorAll('option')].forEach((o) => {
    if (o.value !== 'none' && o.value !== 'file') o.remove();
  });
  if (!['none', 'file'].includes(state.settings.cookies)) {
    state.settings.cookies = 'none';
    saveSettings();
  }
  const hint = sel.closest('.field').querySelector('.field-hint');
  if (hint) {
    hint.textContent = 'En la versión pública no se pueden leer las cookies de tu navegador: exporta un cookies.txt y súbelo aquí. Se guarda aislado para tu sesión y se borra a las 24 h.';
  }
  $('#footerNote').innerHTML = state.ttlHours
    ? `Servicio público · los archivos se borran del servidor a las ${state.ttlHours} h`
    : 'Servicio público';
}

/* ---------------------------------------------------------------- estado del motor */
async function refreshStatus() {
  try {
    const s = await api('/api/status');
    const box = $('#engine');
    const txt = $('#engineText');
    box.classList.remove('ready', 'busy', 'error');

    if (s.engine.state === 'ready') {
      box.classList.add('ready');
      txt.textContent = `Listo · yt-dlp ${s.engine.version || ''}`.trim();
    } else if (s.engine.state === 'downloading') {
      box.classList.add('busy');
      txt.textContent = `Preparando motor… ${s.engine.progress || 0}%`;
    } else if (s.engine.state === 'error') {
      box.classList.add('error');
      txt.textContent = 'Motor no disponible';
    } else {
      box.classList.add('busy');
      txt.textContent = s.engine.message || 'Comprobando…';
    }

    state.downloadsDir = s.downloadsDir;
    state.publicMode = !!s.publicMode;
    state.ttlHours = s.ttlHours || 0;
    document.body.classList.toggle('public', state.publicMode);
    if (s.downloadsDir) $('#downloadsDir').textContent = s.downloadsDir;
    if (state.publicMode) applyPublicUi();

    const note = $('#libNote');
    if (state.publicMode && state.ttlHours) {
      note.textContent = `Se borran del servidor a las ${state.ttlHours} h`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }
    $('#engineInfo').textContent = s.engine.version ? `yt-dlp ${s.engine.version}${s.ffmpeg ? ' · ffmpeg OK' : ' · sin ffmpeg'}` : (s.engine.message || '…');
    $('#updateEngine').disabled = s.engine.state === 'downloading';

    const hasFile = s.hasCookiesFile;
    $('#clearCookies').hidden = !hasFile;
    if (state.settings.cookies === 'file' && !hasFile) {
      setCookieHint('No hay cookies.txt cargado todavía.', 'bad');
    } else if (hasFile) {
      setCookieHint('cookies.txt cargado y listo para usar.', 'ok');
    }

    if (s.engine.state === 'ready' || s.engine.state === 'error') {
      clearInterval(state.statusTimer);
      state.statusTimer = null;
    }
  } catch {
    const box = $('#engine');
    box.classList.remove('ready', 'busy');
    box.classList.add('error');
    $('#engineText').textContent = 'Servidor desconectado';
  }
}

function setCookieHint(msg, kind = '') {
  const el = $('#cookieFileStatus');
  el.textContent = msg;
  el.classList.remove('ok', 'bad');
  if (kind) el.classList.add(kind);
}

/* ---------------------------------------------------------------- analizar */
async function analyze() {
  if (state.busy) return;
  const raw = $('#url').value.trim();
  if (!raw) {
    toast('Pega primero un enlace de Instagram.', 'bad');
    $('#url').focus();
    return;
  }
  if (!/instagram\.com|instagr\.am/i.test(raw)) {
    toast('Ese enlace no es de Instagram.', 'bad');
    return;
  }

  state.busy = true;
  state.lastUrl = raw;
  setBusy(true);
  showSkeleton();

  try {
    const info = await api('/api/info', {
      method: 'POST',
      body: JSON.stringify({ url: raw, cookies: state.settings.cookies }),
    });
    state.info = info;
    renderPreview(info);
  } catch (e) {
    hide('#preview');
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
    setBusy(false);
  }
}

function setBusy(busy) {
  const btn = $('#analyze');
  btn.disabled = busy;
  btn.querySelector('span').textContent = busy ? 'Analizando…' : 'Analizar';
}

function showSkeleton() {
  const el = $('#preview');
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="skeleton">
      <div class="sk thumb"></div>
      <div class="sk lines">
        <div class="sk line w40"></div>
        <div class="sk line w85"></div>
        <div class="sk line w60"></div>
        <div class="sk line w40" style="margin-top:auto"></div>
      </div>
    </div>`;
}

function renderPreview(info) {
  const el = $('#preview');
  el.classList.remove('hidden');

  const isCarousel = info.type === 'carousel' && info.items.length > 1;
  const first = info.items[0] || {};
  const badge = isCarousel ? `Carrusel · ${info.count}` : (first.isVideo ? 'Video' : 'Foto');
  const duration = fmtDuration(info.duration || first.duration);
  const author = info.author || first.author || '';
  const title = (info.title || first.title || 'Publicación de Instagram').slice(0, 400);
  const initial = (author || 'I').replace(/^@/, '').charAt(0).toUpperCase();

  const thumbInner = `
    <span class="ph">${ICON.photo}</span>
    ${info.thumbnail ? `<img src="${esc(thumbUrl(info.thumbnail))}" alt="" loading="lazy" onerror="this.remove()">` : ''}`;

  const itemsHtml = isCarousel
    ? `<div class="pv-items">${info.items.map((it, i) => `
        <button class="pv-item" type="button" data-item="${i}" title="Descargar elemento ${i + 1}">
          <span class="ph">${ICON.photo}</span>
          ${it.thumbnail ? `<img src="${esc(thumbUrl(it.thumbnail))}" alt="" loading="lazy" onerror="this.remove()">` : ''}
          <span class="num">${i + 1}</span>
          <span class="dl">Descargar</span>
        </button>`).join('')}</div>`
    : '';

  el.innerHTML = `
    <div class="pv-top">
      <div class="pv-thumb">
        ${thumbInner}
        <span class="pv-badge ${first.isVideo ? 'live' : ''}">${esc(badge)}</span>
      </div>
      <div class="pv-body">
        <div class="pv-author">
          <span class="pv-avatar">${esc(initial)}</span>
          <span>${esc(author ? '@' + author.replace(/^@/, '') : 'Instagram')}</span>
        </div>
        <h2 class="pv-title">${esc(title)}</h2>
        <div class="pv-meta">
          ${duration ? `<span>${esc(duration)}</span>` : ''}
          ${isCarousel ? `<span>${info.count} elementos</span>` : ''}
          ${!first.isVideo ? '<span>Solo imagen</span>' : ''}
        </div>
        <div class="pv-actions" style="margin-top:auto">
          <button class="primary" id="dlVideo" type="button">${ICON.download}<span>${isCarousel ? 'Descargar todo' : (first.isVideo ? 'Descargar video' : 'Descargar imagen')}</span></button>
          <button class="ghost" id="dlAudio" type="button" ${first.isVideo ? '' : 'disabled'}>${ICON.audio}<span>Solo audio</span></button>
        </div>
      </div>
    </div>
    ${itemsHtml}`;

  $('#dlVideo').addEventListener('click', () => startDownload(info.url || state.lastUrl, 'video'));
  $('#dlAudio').addEventListener('click', () => startDownload(info.url || state.lastUrl, 'audio'));
  el.querySelectorAll('.pv-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = info.items[Number(btn.dataset.item)];
      if (item && item.url) startDownload(item.url, 'video');
      else toast('No se pudo obtener el enlace de ese elemento.', 'bad');
    });
  });
}

/* ---------------------------------------------------------------- descargar */
async function startDownload(url, mode) {
  if (state.jobId) {
    toast('Espera a que termine la descarga actual.');
    return;
  }
  const card = $('#progressCard');
  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="pg-head">
      <div class="pg-title"><span class="spinner"></span> Preparando descarga…</div>
      <div class="pg-pct">0%</div>
    </div>
    <div class="bar indet"><i></i></div>
    <div class="pg-meta"><span id="pgPhase">Conectando con Instagram…</span><span id="pgSpeed"></span></div>`;
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const { id } = await api('/api/download', {
      method: 'POST',
      body: JSON.stringify({ url, mode, quality: state.settings.quality, cookies: state.settings.cookies }),
    });
    state.jobId = id;
    pollJob(id);
  } catch (e) {
    card.innerHTML = `<div class="pg-error">${esc(e.message)}</div>`;
  }
}

function pollJob(id) {
  clearTimeout(state.pollTimer);
  const tick = async () => {
    try {
      const job = await api(`/api/job/${id}`);
      renderJob(job);
      if (job.status === 'running') {
        state.pollTimer = setTimeout(tick, 600);
        return;
      }
      state.jobId = null;
      if (job.status === 'done') {
        toast('Descarga completada.', 'ok');
        loadLibrary();
      }
    } catch (e) {
      state.jobId = null;
      $('#progressCard').innerHTML = `<div class="pg-error">${esc(e.message)}</div>`;
    }
  };
  tick();
}

function renderJob(job) {
  const card = $('#progressCard');
  card.classList.remove('hidden');

  if (job.status === 'done') {
    const files = job.files || [];
    card.innerHTML = `
      <div class="pg-ok">${ICON.check} Listo: ${files.length} archivo${files.length === 1 ? '' : 's'} guardado${files.length === 1 ? '' : 's'}</div>
      <div class="pg-meta"><span>${files.map((f) => esc(f.name)).join(' · ')}</span><span>${fmtBytes(files.reduce((a, f) => a + (f.size || 0), 0))}</span></div>
      <div class="pv-actions">
        ${files.map((f) => `<a class="btn-link" href="/api/library/file?name=${encodeURIComponent(f.name)}&dl=1">${ICON.download}<span>${esc(f.name.length > 34 ? f.name.slice(0, 31) + '…' : f.name)}</span></a>`).join('')}
        ${state.publicMode ? '' : `<button class="ghost" id="revealBtn" type="button">${ICON.folder} Ver en carpeta</button>`}
      </div>`;
    const rb = $('#revealBtn');
    if (rb) rb.addEventListener('click', () => revealFile(files[0] ? files[0].name : null));
    return;
  }

  if (job.status === 'error') {
    card.innerHTML = `
      <div class="pg-head"><div class="pg-title">No se pudo descargar</div></div>
      <div class="pg-error">${esc(job.error || 'Error desconocido.')}</div>
      <div class="pv-actions"><button class="ghost small" id="retryBtn" type="button">Reintentar</button></div>`;
    const r = $('#retryBtn');
    if (r) r.addEventListener('click', () => {
      card.classList.add('hidden');
      if (state.info) startDownload(state.info.url || state.lastUrl, 'video');
    });
    return;
  }

  if (job.status === 'cancelled') {
    card.innerHTML = `<div class="pg-head"><div class="pg-title">Descarga cancelada</div></div>`;
    return;
  }

  const pct = Math.round(job.percent || 0);
  const indeterminate = !job.percent || job.percent <= 0;
  const parts = [];
  if (job.total) parts.push(job.total);
  if (job.speed && job.speed !== 'Unknown') parts.push(job.speed);
  if (job.eta && job.eta !== 'Unknown') parts.push(`quedan ${job.eta}`);

  card.innerHTML = `
    <div class="pg-head">
      <div class="pg-title"><span class="spinner"></span> ${esc(job.phase || 'Descargando…')}</div>
      <div class="pg-pct">${indeterminate ? '' : pct + '%'}</div>
    </div>
    <div class="bar ${indeterminate ? 'indet' : ''}"><i style="width:${indeterminate ? 0 : pct}%"></i></div>
    <div class="pg-meta">
      <span>${esc(parts.join(' · ') || 'Trabajando…')}</span>
      <button class="ghost small" id="cancelBtn" type="button">Cancelar</button>
    </div>`;
  const c = $('#cancelBtn');
  if (c) c.addEventListener('click', async () => {
    try { await api(`/api/job/${job.id}/cancel`, { method: 'POST' }); } catch { /* ignorar */ }
    clearTimeout(state.pollTimer);
    state.jobId = null;
    card.innerHTML = `<div class="pg-head"><div class="pg-title">Descarga cancelada</div></div>`;
  });
}

/* ---------------------------------------------------------------- biblioteca */
async function loadLibrary() {
  const list = $('#libraryList');
  try {
    const { files } = await api('/api/library');
    if (!files.length) {
      list.innerHTML = '<li class="empty">Todavía no has descargado nada.</li>';
      return;
    }
    list.innerHTML = files.map((f) => {
      const isAudio = /^(mp3|m4a|opus|wav)$/i.test(f.ext);
      const isImg = /^(jpg|jpeg|png|webp)$/i.test(f.ext);
      return `
        <li class="lib-item">
          <span class="lib-icon ${isAudio ? 'audio' : ''}">${isAudio ? ICON.audio : isImg ? ICON.photo : ICON.video}</span>
          <div class="lib-main">
            <div class="lib-name" title="${esc(f.name)}">${esc(f.name)}</div>
            <div class="lib-sub">${fmtBytes(f.size)} · ${fmtDate(f.mtime)}</div>
          </div>
          <div class="lib-actions">
            <a class="icon-btn" href="/api/library/file?name=${encodeURIComponent(f.name)}" target="_blank" rel="noopener" title="Reproducir">${ICON.play}</a>
            <a class="icon-btn" href="/api/library/file?name=${encodeURIComponent(f.name)}&dl=1" title="Descargar">${ICON.download}</a>
            ${state.publicMode ? '' : `<button class="icon-btn" data-reveal="${esc(f.name)}" title="Ver en carpeta">${ICON.folder}</button>`}
            <button class="icon-btn" data-del="${esc(f.name)}" title="Eliminar">${ICON.trash}</button>
          </div>
        </li>`;
    }).join('');

    list.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.del;
        if (!confirm(`¿Eliminar «${name}» de la carpeta de descargas?`)) return;
        try {
          await api('/api/library/delete', { method: 'POST', body: JSON.stringify({ name }) });
          toast('Archivo eliminado.');
          loadLibrary();
        } catch (e) { toast(e.message, 'bad'); }
      });
    });
    list.querySelectorAll('[data-reveal]').forEach((btn) => {
      btn.addEventListener('click', () => revealFile(btn.dataset.reveal));
    });
  } catch {
    list.innerHTML = '<li class="empty">No se pudo leer la carpeta de descargas.</li>';
  }
}

async function revealFile(name) {
  if (state.publicMode) return;
  try {
    await api('/api/reveal', { method: 'POST', body: JSON.stringify({ name: name || null }) });
  } catch (e) { toast(e.message, 'bad'); }
}

/* ---------------------------------------------------------------- eventos */
function bind() {
  $('#analyze').addEventListener('click', analyze);

  $('#url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); analyze(); }
  });

  $('#paste').addEventListener('click', async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) {
        $('#url').value = t.trim();
        analyze();
      } else {
        toast('El portapapeles está vacío.');
      }
    } catch {
      toast('No se pudo leer el portapapeles. Pega con Ctrl+V.', 'bad');
      $('#url').focus();
    }
  });

  $('#settingsToggle').addEventListener('click', () => {
    const open = $('#settingsToggle').getAttribute('aria-expanded') === 'true';
    $('#settingsToggle').setAttribute('aria-expanded', String(!open));
    $('#settingsBody').classList.toggle('hidden', open);
  });

  $('#cookies').addEventListener('change', (e) => {
    state.settings.cookies = e.target.value;
    saveSettings();
    if (e.target.value === 'file') {
      setCookieHint('Elige tu archivo cookies.txt.');
    }
  });

  $('#quality').addEventListener('change', (e) => {
    state.settings.quality = e.target.value;
    saveSettings();
  });

  $('#cookieFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setCookieHint('El archivo es demasiado grande.', 'bad'); return; }
    try {
      const content = await file.text();
      await api('/api/cookies', { method: 'POST', body: JSON.stringify({ content }) });
      setCookieHint('cookies.txt cargado y listo para usar.', 'ok');
      toast('Cookies cargadas.', 'ok');
      refreshStatus();
    } catch (err) {
      setCookieHint(err.message, 'bad');
    }
  });

  $('#clearCookies').addEventListener('click', async () => {
    try {
      await api('/api/cookies', { method: 'DELETE' });
      setCookieHint('cookies.txt eliminado.');
      $('#cookieFile').value = '';
      refreshStatus();
    } catch (e) { toast(e.message, 'bad'); }
  });

  $('#openFolder').addEventListener('click', () => revealFile(null));
  $('#refreshLibrary').addEventListener('click', loadLibrary);

  $('#updateEngine').addEventListener('click', async () => {
    try {
      await api('/api/update', { method: 'POST' });
      toast('Actualizando el motor…');
      state.statusTimer = setInterval(refreshStatus, 1200);
    } catch (e) { toast(e.message, 'bad'); }
  });

  document.addEventListener('paste', (e) => {
    const t = (e.clipboardData || window.clipboardData).getData('text');
    if (!t || !/instagram\.com|instagr\.am/i.test(t)) return;
    if (document.activeElement !== $('#url')) {
      $('#url').value = t.trim();
      toast('Enlace pegado.');
    }
  });
}

/* ---------------------------------------------------------------- arranque */
function init() {
  bind();
  saveSettings();
  refreshStatus();
  state.statusTimer = setInterval(refreshStatus, 1500);
  loadLibrary();
  setTimeout(() => $('#url').focus(), 250);
}

init();
