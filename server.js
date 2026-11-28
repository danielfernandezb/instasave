'use strict';

/**
 * InstaSave — descargador local de videos de Instagram.
 * Servidor Node sin dependencias externas. Usa yt-dlp (se descarga solo).
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('node:stream/promises');

// ---------------------------------------------------------------- rutas
const ROOT = __dirname;
const BIN_DIR = path.join(ROOT, 'bin');
const YTDLP = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const DOWNLOADS = path.join(ROOT, 'descargas');
const TMP = path.join(ROOT, '.tmp');
const COOKIES_DIR = path.join(ROOT, '.cookies');
const COOKIES_FILE = path.join(ROOT, 'cookies.txt');
const PUBLIC = path.join(ROOT, 'public');

// ---------------------------------------------------------------- configuración
const IS_PUBLIC = process.env.PUBLIC_MODE === '1';
const HOST = process.env.HOST || (IS_PUBLIC ? '0.0.0.0' : '127.0.0.1');
const START_PORT = Number(process.env.PORT || 4321);
const FILE_TTL_HOURS = Number(process.env.FILE_TTL_HOURS || (IS_PUBLIC ? 3 : 0));
const MAX_JOBS = Math.max(1, Number(process.env.MAX_CONCURRENT_JOBS || (IS_PUBLIC ? 2 : 4)));
const RATE_LIMIT = Math.max(1, Number(process.env.RATE_LIMIT_PER_MIN || (IS_PUBLIC ? 12 : 120)));

const YTDLP_ASSET =
  process.platform === 'win32' ? 'yt-dlp.exe' :
  process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp_linux';
const YTDLP_URL = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YTDLP_ASSET}`;

// ---------------------------------------------------------------- estado
const engine = { state: 'checking', message: 'Comprobando motor…', version: null, progress: 0 };
let ffmpegOk = false;
const jobs = new Map();
const thumbCache = new Map();
const rateHits = new Map();
const MAX_THUMBS = 32;
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
let activeInfoRequests = 0;

// ---------------------------------------------------------------- helpers
const json = (res, code, obj) => {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

const text = (res, code, msg) => {
  const body = Buffer.from(msg);
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
};

const posix = (p) => p.split(path.sep).join('/');

// ---------------------------------------------------------------- clientes
const CLIENT_RE = /(?:^|;\s*)isid=([a-f0-9]{32})/;

function clientId(req, res) {
  const m = (req.headers.cookie || '').match(CLIENT_RE);
  if (m) return m[1];
  const id = crypto.randomBytes(16).toString('hex');
  res.setHeader('Set-Cookie', `isid=${id}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax`);
  return id;
}

function clientIp(req) {
  return req.socket.remoteAddress || 'desconocido';
}

function allowRequest(ip) {
  const now = Date.now();
  const arr = (rateHits.get(ip) || []).filter((t) => now - t < 60000);
  if (arr.length >= RATE_LIMIT) {
    rateHits.set(ip, arr);
    return false;
  }
  arr.push(now);
  rateHits.set(ip, arr);
  if (rateHits.size > 5000) rateHits.clear();
  return true;
}

/** Carpeta de descargas del visitante (aislada solo en modo público). */
function userDir(id) {
  return IS_PUBLIC ? path.join(DOWNLOADS, id) : DOWNLOADS;
}

/** cookies.txt del visitante. En local se usa el archivo de la raíz. */
function cookiesPath(id) {
  return IS_PUBLIC ? path.join(COOKIES_DIR, `${id}.txt`) : COOKIES_FILE;
}

function runningJobs() {
  let n = 0;
  for (const j of jobs.values()) if (j.status === 'running') n++;
  return n;
}

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      req.resume();
      return reject(requestError(415, 'Envía el cuerpo como application/json.'));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(requestError(413, 'Cuerpo de la petición demasiado grande.'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new Error('Se esperaba un objeto JSON');
        }
        resolve(body);
      } catch {
        reject(requestError(400, 'Se esperaba un objeto JSON válido.'));
      }
    });
    req.on('error', reject);
  });
}

function runCmd(cmd, args, { timeout = 120000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, out: '', err: e.message });
    }
    let out = '';
    let err = '';
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out, err });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      finish(-1);
    }, timeout);
    child.stdout.on('data', (d) => { if (out.length < maxBuffer) out += d.toString(); });
    child.stderr.on('data', (d) => { if (err.length < maxBuffer) err += d.toString(); });
    child.on('error', (e) => { err += '\n' + e.message; finish(-1); });
    child.on('close', (code) => finish(code == null ? -1 : code));
  });
}

function ytdlpCmd() {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  if (fs.existsSync(YTDLP)) return YTDLP;
  return 'yt-dlp';
}

const runYtdlp = (args, opts) => runCmd(ytdlpCmd(), args, opts);

// ---------------------------------------------------------------- motor
async function downloadEngine() {
  engine.state = 'downloading';
  engine.message = 'Descargando motor (yt-dlp)…';
  engine.progress = 0;
  console.log('→ Descargando yt-dlp…');
  await fsp.mkdir(BIN_DIR, { recursive: true });
  const res = await fetch(YTDLP_URL, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`No se pudo descargar yt-dlp (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length') || 0);
  const tmpFile = YTDLP + '.part';
  const handle = await fsp.open(tmpFile, 'w');
  let received = 0;
  try {
    for await (const chunk of res.body) {
      await handle.write(chunk);
      received += chunk.length;
      if (total) engine.progress = Math.round((received / total) * 100);
    }
  } finally {
    await handle.close();
  }
  await fsp.rename(tmpFile, YTDLP);
  if (process.platform !== 'win32') await fsp.chmod(YTDLP, 0o755);
  console.log(`✓ yt-dlp descargado (${(received / 1048576).toFixed(1)} MB)`);
}

async function ensureEngine(force = false) {
  if (engine.pending) return engine.pending;
  if (engine.state === 'ready' && !force) return;
  engine.pending = prepareEngine(force);
  try {
    await engine.pending;
  } finally {
    delete engine.pending;
  }
}

async function prepareEngine(force) {
  engine.state = 'checking';
  engine.message = 'Comprobando motor…';
  try {
    let v = force ? { code: -1 } : await runYtdlp(['--version'], { timeout: 30000 });
    if (v.code !== 0) {
      await downloadEngine();
      v = await runYtdlp(['--version'], { timeout: 30000 });
    }
    if (v.code !== 0) throw new Error((v.err || '').trim() || 'yt-dlp no responde');
    engine.version = v.out.trim().split(/\r?\n/)[0];
    engine.state = 'ready';
    engine.message = `Motor listo (${engine.version})`;
    engine.progress = 100;
    console.log(`✓ yt-dlp ${engine.version}`);
  } catch (e) {
    engine.state = 'error';
    engine.message = 'No se pudo preparar el motor: ' + e.message;
    console.error('✗', engine.message);
  }
}

async function checkFfmpeg() {
  const r = await runCmd('ffmpeg', ['-version'], { timeout: 15000, maxBuffer: 4096 });
  ffmpegOk = r.code === 0;
  if (!ffmpegOk) console.warn('⚠ ffmpeg no encontrado: la conversión a MP3 y el mezclado de audio no estarán disponibles.');
}

// ---------------------------------------------------------------- validación
const IG_HOSTS = new Set([
  'instagram.com', 'www.instagram.com', 'm.instagram.com', 'l.instagram.com',
  'instagr.am', 'www.instagr.am',
]);

function normalizeInstagramUrl(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  const m = s.match(/https?:\/\/[^\s<>"']+/i);
  if (m) s = m[0];
  else if (/^(www\.|m\.)?(instagram\.com|instagr\.am)\//i.test(s)) s = 'https://' + s;
  else return null;

  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!IG_HOSTS.has(u.hostname.toLowerCase()) || u.username || u.password || u.port) return null;
  return u.toString();
}

function cookiesArgs(cookies, id) {
  if (IS_PUBLIC || !cookies || cookies === 'none') return [];
  if (cookies === 'file') {
    const file = cookiesPath(id);
    return fs.existsSync(file) ? ['--cookies', file] : [];
  }
  const allowed = new Set(['chrome', 'edge', 'firefox', 'brave', 'opera', 'vivaldi', 'chromium', 'safari', 'whale']);
  if (allowed.has(cookies)) return ['--cookies-from-browser', cookies];
  return [];
}

// ---------------------------------------------------------------- errores amigables
function friendlyError(raw) {
  const s = String(raw || '');
  const l = s.toLowerCase();
  const pick = (re) => { const m = s.match(re); return m ? m[0].trim() : ''; };

  if (l.includes('rate-limit') || l.includes('rate limit') || l.includes('429') || l.includes('too many requests')) {
    return 'Instagram está limitando las peticiones desde tu red (rate-limit). Espera unos minutos e inténtalo de nuevo; si es constante, activa las cookies en Ajustes.';
  }
  if (l.includes('empty media response') || l.includes('logged-in') || l.includes('logged in') || l.includes('login required') ||
      l.includes('redirect to login') || l.includes('please log in') || l.includes('sign in') || l.includes('not available in your country')) {
    return 'Instagram no devolvió el video porque exige una sesión iniciada. Abre Ajustes → «Cookies de sesión», elige tu navegador (Firefox suele funcionar mejor) o carga un archivo cookies.txt, y vuelve a intentarlo.';
  }
  if (l.includes('private') || l.includes('not authorized') || l.includes('requested content is not available')) {
    return 'Este contenido no está disponible: la cuenta es privada, el enlace ya no existe o necesitas cookies de una sesión con acceso.';
  }
  if (l.includes('unsupported url') || l.includes('is not a valid url')) {
    return 'Ese enlace no parece ser de Instagram. Pega el enlace de una publicación, reel o IGTV.';
  }
  if (l.includes('unable to extract') || l.includes('no video formats found') || l.includes('no formats found')) {
    return 'No se pudo leer el video. Prueba con cookies activadas o actualiza el motor en Ajustes.';
  }
  if (l.includes('http error 404')) return 'El enlace ya no existe (404).';
  if (l.includes('timed out') || l.includes('timeout')) return 'La descarga tardó demasiado y se canceló. Inténtalo otra vez.';
  if (l.includes('ffmpeg') && (l.includes('not found') || l.includes('not installed'))) {
    return 'Falta ffmpeg para procesar el audio. Instálalo o descarga el video en lugar del MP3.';
  }
  const err = pick(/ERROR:\s*(.+)/i);
  const clean = (s) => String(s || '')
    .replace(/^ERROR:\s*/i, '')
    .split(/\s+See\s+https?:/i)[0]
    .split(/\s+please report/i)[0]
    .split(/\s+Confirm you are/i)[0]
    .trim();
  if (err) return clean(err) || 'Ocurrió un error inesperado.';
  const last = s.trim().split(/\r?\n/).filter(Boolean).pop();
  return clean(last) || 'Ocurrió un error inesperado.';
}

// ---------------------------------------------------------------- metadatos
function pickThumb(j) {
  if (Array.isArray(j.thumbnails) && j.thumbnails.length) {
    const list = j.thumbnails.filter((t) => t && t.url);
    list.sort((a, b) => (b.preference || 0) - (a.preference || 0) || (b.width || 0) - (a.width || 0));
    if (list[0]) return list[0].url;
  }
  return j.thumbnail || null;
}

function isVideoInfo(j) {
  if (j.ext === 'mp4' || j.ext === 'webm' || j.ext === 'mov') return true;
  if (j.vcodec && j.vcodec !== 'none') return true;
  return Array.isArray(j.formats) && j.formats.some((f) => f.vcodec && f.vcodec !== 'none');
}

function toItem(j, fallbackUrl) {
  return {
    id: j.id || null,
    url: j.webpage_url || fallbackUrl || null,
    title: j.title || j.description || '',
    author: j.uploader || j.channel || j.creator || '',
    thumbnail: pickThumb(j),
    duration: Number(j.duration) || 0,
    isVideo: isVideoInfo(j),
    ext: j.ext || null,
  };
}

async function extractInfo(url, cookies, cid) {
  const r = await runYtdlp(
    ['-J', '--no-warnings', '--no-colors', '--no-call-home', ...cookiesArgs(cookies, cid), '--', url],
    { timeout: 90000, maxBuffer: 48 * 1024 * 1024 }
  );
  if (r.code !== 0 || !r.out.trim()) throw new Error(friendlyError(r.err || r.out));
  let data;
  try { data = JSON.parse(r.out); } catch { throw new Error('Respuesta inesperada del motor de descarga.'); }

  const entries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : null;
  const isPlaylist = data._type === 'playlist' || (entries && entries.length > 0 && data._type !== 'url');

  if (!isPlaylist) {
    const item = toItem(data, url);
    return {
      type: item.isVideo ? 'video' : 'image',
      title: item.title,
      author: item.author,
      thumbnail: item.thumbnail,
      duration: item.duration,
      count: 1,
      url: item.url || url,
      items: [item],
    };
  }

  // Carrusel: resolver entradas "perezosas" para tener miniatura y tipo.
  const items = [];
  const list = (entries || []).slice(0, 12);
  for (const e of list) {
    let item = toItem(e, e.url);
    const needsResolve = !item.thumbnail || (!e.formats && (e._type === 'url' || e._type === 'playlist'));
    if (needsResolve && item.url && /^https?:/i.test(item.url)) {
      try {
        const sub = await runYtdlp(
          ['-J', '--no-warnings', '--no-colors', ...cookiesArgs(cookies, cid), '--', item.url],
          { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }
        );
        if (sub.code === 0 && sub.out.trim()) {
          const sj = JSON.parse(sub.out);
          const resolved = toItem(sj, item.url);
          item = { ...item, ...resolved, title: resolved.title || item.title };
        }
      } catch { /* se queda con lo que haya */ }
    }
    items.push(item);
  }

  return {
    type: items.length > 1 ? 'carousel' : (items[0] && items[0].isVideo ? 'video' : 'image'),
    title: data.title || (items[0] && items[0].title) || '',
    author: data.uploader || data.channel || data.creator || (items[0] && items[0].author) || '',
    thumbnail: pickThumb(data) || (items[0] && items[0].thumbnail) || null,
    duration: Number(data.duration) || 0,
    count: entries?.length || 0,
    url,
    items,
  };
}

// ---------------------------------------------------------------- descargas
function formatSelector(quality) {
  const q = { 1080: 1080, 720: 720, 480: 480 }[quality];
  if (!q) return 'bv*+ba/b';
  return `bv*[height<=${q}]+ba/b[height<=${q}]/b`;
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i++;
  }
  return candidate;
}

async function moveResults(tmpDir, outDir) {
  const files = [];
  await fsp.mkdir(outDir, { recursive: true });
  const entries = await fsp.readdir(tmpDir).catch(() => []);
  for (const name of entries) {
    if (/\.(part|ytdl|temp)$/i.test(name)) continue;
    const src = path.join(tmpDir, name);
    const st = await fsp.stat(src).catch(() => null);
    if (!st || !st.isFile()) continue;
    const dest = uniquePath(outDir, name);
    await fsp.rename(src, dest);
    files.push({ name: path.basename(dest), size: st.size, mtime: Date.now() });
  }
  return files;
}

function pruneJobs() {
  if (jobs.size <= 60) return;
  for (const [id, j] of jobs) {
    if (jobs.size <= 30) break;
    if (j.status !== 'running') jobs.delete(id);
  }
}

function startDownload({ url, mode, quality, cookies, cid }) {
  const id = crypto.randomUUID();
  const tmpDir = path.join(TMP, id);
  const outDir = userDir(cid);
  fs.mkdirSync(tmpDir, { recursive: true });

  const job = {
    id,
    cid,
    url,
    mode: mode === 'audio' ? 'audio' : 'video',
    quality: quality || 'best',
    status: 'running',
    phase: 'Iniciando…',
    percent: 0,
    total: '',
    speed: '',
    eta: '',
    files: [],
    error: null,
    createdAt: Date.now(),
    log: [],
  };
  jobs.set(id, job);

  const args = [
    '--no-colors',
    '--newline',
    '--no-warnings',
    '--progress',
    '--progress-template',
    'download:PROGRESS|%(progress._percent_str)s|%(progress._total_bytes_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--windows-filenames',
    '--no-mtime',
    '-o',
    posix(path.join(tmpDir, '%(uploader|instagram)s - %(id)s.%(ext)s')),
  ];

  if (job.mode === 'audio') {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    args.push('-f', formatSelector(job.quality), '--merge-output-format', 'mp4');
  }
  args.push(...cookiesArgs(cookies, cid));
  args.push('--', url);

  const child = spawn(ytdlpCmd(), args, { windowsHide: true });
  job._child = child;

  const pushLog = (line) => {
    const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!clean) return;
    job.log.push(clean);
    if (job.log.length > 60) job.log.shift();
  };

  const onData = (buf) => {
    const chunk = buf.toString();
    for (const line of chunk.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith('PROGRESS|')) {
        const [, pct, total, speed, eta] = line.split('|');
        const n = parseFloat(String(pct).replace('%', '').trim());
        if (Number.isFinite(n)) job.percent = Math.max(0, Math.min(100, n));
        job.total = (total || '').trim();
        job.speed = (speed || '').trim();
        job.eta = (eta || '').trim();
        job.phase = 'Descargando…';
        continue;
      }
      pushLog(line);
      if (/\[Merger\]|\[ExtractAudio\]|\[VideoConvertor\]/.test(line)) job.phase = 'Procesando archivo…';
      else if (/\[download\] Destination/.test(line)) job.phase = 'Descargando…';
      else if (/^\[Instagram\]/.test(line)) job.phase = 'Leyendo publicación…';
    }
  };

  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  const timeout = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch {}
  }, 15 * 60 * 1000);

  child.on('error', (e) => {
    clearTimeout(timeout);
    job.status = 'error';
    job.error = 'No se pudo ejecutar el motor de descarga: ' + e.message;
  });

  child.on('close', async (code) => {
    clearTimeout(timeout);
    delete job._child;
    if (job.status === 'cancelled') {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      return;
    }
    if (code !== 0) {
      job.status = 'error';
      job.error = friendlyError(job.log.join('\n'));
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      return;
    }
    try {
      job.phase = 'Guardando…';
      const files = await moveResults(tmpDir, outDir);
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      if (!files.length) {
        job.status = 'error';
        job.error = 'La descarga terminó pero no se generó ningún archivo.';
        return;
      }
      job.files = files;
      job.percent = 100;
      job.status = 'done';
      job.phase = 'Completado';
      pruneJobs();
    } catch (e) {
      job.status = 'error';
      job.error = 'No se pudo guardar el archivo: ' + e.message;
    }
  });

  return job;
}

const publicJob = (job) => ({
  id: job.id,
  status: job.status,
  phase: job.phase,
  percent: job.percent,
  total: job.total,
  speed: job.speed,
  eta: job.eta,
  files: job.files,
  error: job.error,
  log: job.log.slice(-12),
});

// ---------------------------------------------------------------- miniaturas
async function proxyThumb(res, rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return text(res, 400, 'URL inválida'); }
  const host = u.hostname.toLowerCase();
  const ok = ['cdninstagram.com', 'fbcdn.net', 'instagram.com']
    .some((domain) => host === domain || host.endsWith('.' + domain));
  if (!ok || u.protocol !== 'https:' || u.port || u.username || u.password) {
    return text(res, 403, 'URL de miniatura no permitida');
  }

  const key = rawUrl;
  if (thumbCache.has(key)) {
    const hit = thumbCache.get(key);
    res.writeHead(200, { 'Content-Type': hit.type, 'Content-Length': hit.data.length, 'Cache-Control': 'public, max-age=86400' });
    return res.end(hit.data);
  }

  try {
    const r = await fetch(rawUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        Referer: 'https://www.instagram.com/',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
      },
    });
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!r.ok || !r.body || !['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'].includes(type) ||
        Number(r.headers.get('content-length')) > MAX_THUMB_BYTES) {
      await r.body?.cancel();
      return text(res, 502, 'No se pudo cargar la miniatura');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > MAX_THUMB_BYTES) return text(res, 502, 'La miniatura es demasiado grande');
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks, size);
    if (thumbCache.size >= MAX_THUMBS) thumbCache.delete(thumbCache.keys().next().value);
    thumbCache.set(key, { data: buf, type });
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
    res.end(buf);
  } catch {
    text(res, 502, 'No se pudo cargar la miniatura');
  }
}

// ---------------------------------------------------------------- biblioteca
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mov': 'video/quicktime',
};

function safeLibraryPath(cid, name) {
  if (typeof name !== 'string' || !name) return null;
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return null;
  const dir = userDir(cid);
  const p = path.join(dir, name);
  if (!p.startsWith(dir)) return null;
  return p;
}

async function serveLibraryFile(req, res, cid, name, download) {
  const p = safeLibraryPath(cid, name);
  if (!p) return text(res, 400, 'Nombre inválido');
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isFile()) return text(res, 404, 'Archivo no encontrado');

  const ext = path.extname(p).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const encoded = encodeURIComponent(name);
  const disposition = `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encoded}`;
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': disposition,
    'Cache-Control': 'no-store',
  };

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : st.size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      end = Math.min(end, st.size - 1);
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return pipeline(fs.createReadStream(p, { start, end }), res);
    }
  }

  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  return pipeline(fs.createReadStream(p), res);
}

async function listLibrary(cid) {
  const dir = userDir(cid);
  const names = await fsp.readdir(dir).catch(() => []);
  const out = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!st || !st.isFile()) continue;
    out.push({ name, size: st.size, mtime: st.mtimeMs, ext: path.extname(name).slice(1).toLowerCase() });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, 200);
}

// ---------------------------------------------------------------- estáticos
async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try { rel = decodeURIComponent(rel); } catch { return text(res, 400, 'Ruta inválida'); }
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return text(res, 403, 'Prohibido');
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) return text(res, 404, 'No encontrado');
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  return pipeline(fs.createReadStream(file), res);
}

// ---------------------------------------------------------------- servidor
async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  const cid = clientId(req, res);
  const ip = clientIp(req);

  if (req.method === 'GET' && p === '/api/status') {
    return json(res, 200, {
      engine: { state: engine.state, message: engine.message, version: engine.version, progress: engine.progress },
      ffmpeg: ffmpegOk,
      hasCookiesFile: !IS_PUBLIC && fs.existsSync(cookiesPath(cid)),
      downloadsDir: IS_PUBLIC ? null : DOWNLOADS,
      platform: process.platform,
      publicMode: IS_PUBLIC,
      ttlHours: FILE_TTL_HOURS,
      maxConcurrent: MAX_JOBS,
    });
  }

  if (req.method === 'POST' && p === '/api/update') {
    if (IS_PUBLIC) return json(res, 403, { error: 'No disponible en la versión pública.' });
    ensureEngine(true).catch(() => {});
    return json(res, 202, { ok: true });
  }

  if (req.method === 'GET' && p === '/api/thumb') {
    if (!allowRequest(ip)) return text(res, 429, 'Demasiadas peticiones.');
    const target = u.searchParams.get('u');
    if (!target) return text(res, 400, 'Falta el parámetro u');
    return proxyThumb(res, target);
  }

  if (req.method === 'POST' && p === '/api/info') {
    if (engine.state !== 'ready') return json(res, 503, { error: 'El motor todavía se está preparando. Espera unos segundos.' });
    if (!allowRequest(ip)) return json(res, 429, { error: 'Demasiadas peticiones. Espera un minuto e inténtalo de nuevo.' });
    const body = await readBody(req);
    const url = normalizeInstagramUrl(body.url);
    if (!url) return json(res, 400, { error: 'Pega un enlace válido de Instagram (publicación, reel o IGTV).' });
    if (activeInfoRequests >= MAX_JOBS) {
      return json(res, 429, { error: 'Hay demasiados análisis en curso. Inténtalo en unos segundos.' });
    }
    activeInfoRequests++;
    try {
      const info = await extractInfo(url, body.cookies, cid);
      return json(res, 200, info);
    } catch (e) {
      return json(res, 422, { error: friendlyError(e.message) });
    } finally {
      activeInfoRequests--;
    }
  }

  if (req.method === 'POST' && p === '/api/download') {
    if (engine.state !== 'ready') return json(res, 503, { error: 'El motor todavía se está preparando. Espera unos segundos.' });
    if (!allowRequest(ip)) return json(res, 429, { error: 'Demasiadas peticiones. Espera un minuto e inténtalo de nuevo.' });
    const body = await readBody(req);
    const url = normalizeInstagramUrl(body.url);
    if (!url) return json(res, 400, { error: 'Enlace de Instagram inválido.' });
    if (body.mode === 'audio' && !ffmpegOk) {
      return json(res, 400, { error: 'Para descargar solo audio hace falta ffmpeg. Descarga el video o instala ffmpeg.' });
    }
    if (runningJobs() >= MAX_JOBS) {
      return json(res, 429, { error: 'El servidor está ocupado con otras descargas. Prueba en unos segundos.' });
    }
    const job = startDownload({ url, mode: body.mode, quality: body.quality, cookies: body.cookies, cid });
    return json(res, 202, { id: job.id });
  }

  if (req.method === 'GET' && p.startsWith('/api/job/')) {
    const id = p.slice('/api/job/'.length).split('/')[0];
    const job = jobs.get(id);
    if (!job || job.cid !== cid) return json(res, 404, { error: 'Descarga no encontrada.' });
    return json(res, 200, publicJob(job));
  }

  if (req.method === 'POST' && p.startsWith('/api/job/') && p.endsWith('/cancel')) {
    const id = p.slice('/api/job/'.length, -'/cancel'.length);
    const job = jobs.get(id);
    if (!job || job.cid !== cid) return json(res, 404, { error: 'Descarga no encontrada.' });
    if (job._child) {
      job.status = 'cancelled';
      job.phase = 'Cancelado';
      try { job._child.kill('SIGKILL'); } catch {}
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && p === '/api/library') {
    return json(res, 200, { dir: IS_PUBLIC ? null : DOWNLOADS, files: await listLibrary(cid) });
  }

  if (req.method === 'GET' && p === '/api/library/file') {
    const name = u.searchParams.get('name');
    return serveLibraryFile(req, res, cid, name, u.searchParams.get('dl') === '1');
  }

  if (req.method === 'POST' && p === '/api/library/delete') {
    const body = await readBody(req);
    const target = safeLibraryPath(cid, body.name);
    if (!target) return json(res, 400, { error: 'Nombre inválido.' });
    try {
      await fsp.unlink(target);
      return json(res, 200, { ok: true });
    } catch {
      return json(res, 404, { error: 'No se encontró el archivo.' });
    }
  }

  if (req.method === 'POST' && p === '/api/reveal') {
    if (IS_PUBLIC) return json(res, 403, { error: 'No disponible en la versión pública.' });
    const body = await readBody(req);
    const target = body.name ? safeLibraryPath(cid, body.name) : null;
    try {
      if (process.platform === 'win32') {
        if (target) spawn('explorer.exe', ['/select,', target], { detached: true }).unref();
        else spawn('explorer.exe', [DOWNLOADS], { detached: true }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [target ? path.dirname(target) : DOWNLOADS], { detached: true }).unref();
      } else {
        spawn('xdg-open', [target ? path.dirname(target) : DOWNLOADS], { detached: true }).unref();
      }
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/cookies') {
    if (IS_PUBLIC) return json(res, 403, { error: 'Las cookies solo están disponibles en modo local.' });
    const body = await readBody(req);
    const content = String(body.content || '');
    if (!content.trim()) return json(res, 400, { error: 'El archivo está vacío.' });
    const looksNetscape = /^#\s*(Netscape )?HTTP Cookie File/i.test(content) || content.split('\n').some((l) => l.split('\t').length >= 7);
    if (!looksNetscape) {
      return json(res, 400, { error: 'El archivo no tiene formato cookies.txt (Netscape). Exporta las cookies con una extensión como «Get cookies.txt LOCALLY».' });
    }
    const file = cookiesPath(cid);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, content.replace(/\r\n/g, '\n'), { encoding: 'utf8', mode: 0o600 });
    return json(res, 200, { ok: true });
  }

  if (req.method === 'DELETE' && p === '/api/cookies') {
    if (IS_PUBLIC) return json(res, 403, { error: 'Las cookies solo están disponibles en modo local.' });
    await fsp.rm(cookiesPath(cid), { force: true });
    return json(res, 200, { ok: true });
  }

  if (p.startsWith('/api/')) return json(res, 404, { error: 'Ruta no encontrada.' });

  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
  return text(res, 405, 'Método no permitido');
}

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  handle(req, res).catch((e) => {
    if (res.destroyed) return;
    if (e.status && !res.headersSent) return json(res, e.status, { error: e.message });
    console.error('Error en petición:', e);
    if (!res.headersSent) json(res, 500, { error: 'Error interno del servidor.' });
    else res.end();
  });
});
server.requestTimeout = 5 * 60 * 1000;
server.headersTimeout = 60 * 1000;

// ---------------------------------------------------------------- limpieza
async function cleanupOnce() {
  if (!FILE_TTL_HOURS) return;
  const cutoff = Date.now() - FILE_TTL_HOURS * 3600 * 1000;
  const dirs = [DOWNLOADS];
  if (IS_PUBLIC) {
    const subs = await fsp.readdir(DOWNLOADS).catch(() => []);
    for (const s of subs) dirs.push(path.join(DOWNLOADS, s));
  }
  for (const dir of dirs) {
    const names = await fsp.readdir(dir).catch(() => []);
    for (const name of names) {
      const p = path.join(dir, name);
      const st = await fsp.stat(p).catch(() => null);
      if (!st || !st.isFile()) continue;
      if (st.mtimeMs < cutoff) await fsp.rm(p, { force: true }).catch(() => {});
    }
    if (dir !== DOWNLOADS) {
      const left = await fsp.readdir(dir).catch(() => []);
      if (!left.length) await fsp.rmdir(dir).catch(() => {});
    }
  }
  // cookies de sesión caducadas
  const cookies = await fsp.readdir(COOKIES_DIR).catch(() => []);
  for (const name of cookies) {
    const p = path.join(COOKIES_DIR, name);
    const st = await fsp.stat(p).catch(() => null);
    if (st && st.mtimeMs < Date.now() - 24 * 3600 * 1000) await fsp.rm(p, { force: true }).catch(() => {});
  }
}

async function boot() {
  await fsp.mkdir(DOWNLOADS, { recursive: true });
  await fsp.mkdir(COOKIES_DIR, { recursive: true });
  await fsp.rm(TMP, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(TMP, { recursive: true });

  checkFfmpeg().catch(() => {});
  ensureEngine().catch(() => {});
  if (FILE_TTL_HOURS) {
    cleanupOnce().catch(() => {});
    setInterval(() => cleanupOnce().catch(() => {}), 10 * 60 * 1000).unref();
  }

  let port = START_PORT;
  if (!IS_PUBLIC) {
    for (let i = 0; i < 20; i++) {
      const free = await new Promise((resolve) => {
        const probe = http.createServer();
        probe.once('error', () => resolve(false));
        probe.once('listening', () => probe.close(() => resolve(true)));
        probe.listen(port, '127.0.0.1');
      });
      if (free) break;
      port++;
    }
  }

  server.listen(port, HOST, () => {
    const url = IS_PUBLIC ? `http://${HOST}:${port}` : `http://127.0.0.1:${port}`;
    console.log('');
    console.log('  InstaSave listo');
    console.log(`  ${url}${IS_PUBLIC ? '  (modo público)' : ''}`);
    console.log(`  Guardando en: ${DOWNLOADS}`);
    if (FILE_TTL_HOURS) console.log(`  Borrado automático: ${FILE_TTL_HOURS} h · descargas simultáneas: ${MAX_JOBS}`);
    console.log('');
    if (!IS_PUBLIC && process.env.NO_OPEN !== '1') {
      try {
        if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, detached: true }).unref();
        else if (process.platform === 'darwin') spawn('open', [url], { detached: true }).unref();
        else spawn('xdg-open', [url], { detached: true }).unref();
      } catch {}
    }
  });

  server.on('error', (e) => {
    console.error('No se pudo iniciar el servidor:', e.message);
    process.exit(1);
  });
}

if (require.main === module) {
  boot().catch((error) => {
    console.error('No se pudo iniciar InstaSave:', error.message);
    process.exitCode = 1;
  });
}

module.exports = server;
