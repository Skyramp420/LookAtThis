const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, Notification, nativeImage, globalShortcut, screen, nativeTheme, powerMonitor, powerSaveBlocker } = require('electron');
const U = require('./updater');
const Calib = require('./calib');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const net = require('net');
const os = require('os');
const { Engine, toSdr, thumbnail, probe, trim, extractTracks, trackLevels, exportSequence, compressClip, detectBars, videoEncArgs, targetEncArgs } = require('./engine');
const { Obs, findObs, findObsDeep, killStaleOurs } = require('./obs');
const { Perf } = require('./perf');
const { mergeObsWithTracks } = require('./obs-merge');
const { exportProject, prepOverlays } = require('./project-export');
const { Proxies } = require('./proxy');
const ObsConfig = require('./obs-config');
const Compress = require('../shared/compress');
const GameScan = require('./games-scan');
const Store = require('./store');
const Partial = require('./partial');
const Strip = require('./strip');
const { Converter, vcodec, LABEL: CODEC } = require('./convert');
const Disk = require('./diskguard');
const { ThumbGate } = require('./thumb-gate');
const Games = require('../shared/games');

app.setAppUserModelId('sk.shapefx.lookatthis');
// v prehrávači chceme prepínať zvukové stopy (video.audioTracks)
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const ROOT = path.join(__dirname, '..', '..');
const unpacked = p => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const FFMPEG = unpacked(require('ffmpeg-static'));
const FXAUDIO = unpacked(path.join(ROOT, 'native', 'fxaudio.exe'));
const FXKEYS = unpacked(path.join(ROOT, 'native', 'fxkeys.exe'));
// novšia verzia pomocníka, ktorá sa nedala prepísať, kým appka bežala → vymeň ju pri štarte
try { const nw = FXAUDIO.replace(/fxaudio\.exe$/, 'fxaudio.new.exe'); if (fs.existsSync(nw)) fs.renameSync(nw, FXAUDIO); } catch (e) { }
const ICON = unpacked(path.join(ROOT, 'assets', 'icon.png'));
const TRAY = unpacked(path.join(ROOT, 'assets', 'tray.png'));
const TRAY_REC = unpacked(path.join(ROOT, 'assets', 'tray-rec.png'));
const HIDDEN = process.argv.includes('--hidden');

const USER = app.getPath('userData');
const THUMBS = path.join(USER, 'thumbs');
const GAMES_FILE = path.join(USER, 'games.json');
const ENC_FILE = path.join(USER, 'encoders.json');
const GAME_ICONS = path.join(USER, 'gameicons');
const TMP = path.join(app.getPath('temp'), 'LookAtThis-buffer');
const LOGF = path.join(USER, 'lookatthis.log');
const EDIT = path.join(app.getPath('temp'), 'LookAtThis-edit');      // dočasné súbory exportov (pri štarte sa maže)
// cache editorov: náhľadové kópie (proxy) a vytiahnuté zvukové stopy. Pri štarte sa NEMAŽE (inak sa po každom
// reštarte PC všetko kódovalo znova), stráži sa veľkosťou.
const CACHE = path.join(app.getPath('temp'), 'LookAtThis-cache');
/* drž priečinok pod limitom: najdlhšie nepoužité preč (podpriečinky stôp sa počítajú ako celok) */
function pruneDir(dir, limit) {
  try {
    const items = fs.readdirSync(dir).map(n => {
      const p = path.join(dir, n), st = fs.statSync(p);
      let size = st.size, t = st.mtimeMs;
      if (st.isDirectory()) { size = 0; for (const f of fs.readdirSync(p)) { try { const s2 = fs.statSync(path.join(p, f)); size += s2.size; t = Math.max(t, s2.mtimeMs); } catch (e) { } } }
      return { p, size, t };
    }).sort((a, b) => b.t - a.t);
    let sum = 0;
    for (const it of items) { sum += it.size; if (sum > limit) try { fs.rmSync(it.p, { recursive: true, force: true }); } catch (e) { } }
  } catch (e) { }
}
const PROJ = path.join(USER, 'projects');
const STRIPS = path.join(USER, 'strips'); // pásy náhľadov pre časovú os advanced editora
const stripKey = file => { const st = fs.statSync(file); return crypto.createHash('sha1').update(file + '|' + st.mtimeMs + '|' + st.size).digest('hex').slice(0, 16); };
/* export advanced editora na cieľovú veľkosť jedným prechodom: s HW enkodérom sa časová os kóduje rovno na
   vypočítaný dátový tok (predtým: plná kvalita a potom ešte raz kompresia = dvojnásobný čas).
   Keď to vyjde nad limit, výsledok sa ešte dokomprimuje. Vráti false, ak sa to takto nedá (procesor, chyba). */
async function exportToSize(p, overlays, out, tmp, target, enc, ctl) {
  const OD = Math.max(0.2, (Number(p.duration) || 0) - (Number(p.from) || 0));
  return sizePass({ OD, W: p.W, H: p.H, fps: p.fps, audio: (p.audio || []).length > 0 }, out, tmp, target, enc, ctl, (one, extra, encFn, prog) =>
    exportProject(FFMPEG, { ...p, out: one, overlays, keepTracks: false, ...extra, fixedEnc: true }, enc, encFn, prog, ctl));
}
/* jeden prechod na cieľový tok (oba editory); run(out, { fps, outH, abr }, encArgs, onProgress) vyrenderuje časovú os */
async function sizePass(o, out, tmp, target, enc, ctl, run) {
  if (!enc || enc.fam === 'x264') return false;
  const OD = o.OD;
  const plan = Compress.plan({ duration: OD, width: o.W, height: o.H, fps: o.fps, targetMB: target, audio: o.audio });
  if (!plan.ok) throw new Error(`Video je na ${target} MB pridlhé (max ${Math.floor(plan.maxSeconds / 60)} min ${plan.maxSeconds % 60} s). Exportuj v pôvodnej kvalite alebo ho skráť.`);
  const limit = target * 1e6, one = path.join(tmp, 'jeden.mp4');
  const vk = Math.max(Compress.MIN_VKBPS, Math.floor(plan.vkbps * 0.96)); // HW enkodéry radšej mierne pod cieľ
  const t0 = Date.now();
  try {
    await run(one, { fps: plan.fps, outH: plan.height, abr: plan.akbps }, e => targetEncArgs(e, vk, plan.fps), f => send('event', { type: 'exportProgress', value: f * 0.94 }));
  } catch (e) {
    if (ctl.cancelled) throw e;
    log.warn('Export na MB jedným prechodom zlyhal, skúšam po starom: ' + e.message);
    return false;
  }
  const got = fs.statSync(one).size;
  log.info(`Export na ${target} MB jedným prechodom: ${(got / 1e6).toFixed(1)} MB za ${((Date.now() - t0) / 1000).toFixed(1)} s (${enc.name}, ${plan.height}p${plan.fps})`);
  if (got > 0 && got <= limit) { moveFile(one, out); return true; }
  // trochu nad limitom: dokomprimuj hotový súbor (jeden vstup, ide to rýchlo)
  const fix = { ...plan, vkbps: Math.max(Compress.MIN_VKBPS, Math.floor(vk * (limit / got) * 0.93)) };
  await compressClip(FFMPEG, { file: one, out, targetMB: target, plan: fix, tmpDir: path.join(tmp, 'pass'), ctl }, enc, f => send('event', { type: 'exportProgress', value: 0.94 + f * 0.06 }));
  return true;
}
/* premenovanie, keď súbor ešte chvíľu drží iný proces (náhľadová kópia, čítanie stôp, prehrávač):
   rozbehnutú kópiu z neho zrušíme a skúsime to ešte pár razy */
async function renameRetry(from, to) {
  if (proxies) proxies.cancel(from);
  if (conv) await conv.release(from);
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= 8 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e.code === 'EBUSY' || e.code === 'EPERM' ? new Error('Súbor má otvorený iný program, skús to o chvíľu') : e;
      await new Promise(r => setTimeout(r, 150 + i * 100));
    }
  }
}
/* presun aj medzi diskami (dočasný priečinok býva na C:, knižnica inde) */
function moveFile(a, b) {
  try { fs.renameSync(a, b); } catch (e) { fs.copyFileSync(a, b); try { fs.unlinkSync(a); } catch (x) { } }
}
/* enkodér pre exporty, orez a zmenšenie: keď sa nahráva v AV1, hotové videá idú v kodeku, ktorý prehrá aj Discord */
const outCodec = s => s.codec !== 'av1' ? s.codec : s.av1To === 'off' ? 'av1' : s.av1To === 'hevc' ? 'hevc' : 'h264';
const outEncoder = () => { const s = store.get(); return engine.pickEncoder({ ...s, codec: outCodec(s) }); };
/* prevod klipov (AV1 → H.264/HEVC) na pozadí */
let conv = null;
function makeConverter() {
  return new Converter({
    ffmpeg: FFMPEG, log, pick: codec => engine.pickEncoder({ ...store.get(), codec }),
    meta: () => store.meta(), setMeta: (p, m) => store.setMeta(p, m),
    event: o => send('event', { type: 'conv', ...o }),
    // ručný prevod je úloha ako export (pri ukončení sa appka opýta); automatický sa dokončí pri ďalšom spustení
    task: j => j.copy ? taskCtl() : bgCtl(),
    inUse: async file => {
      if (tasks.size) return true; // práve sa niečo exportuje, môže čítať tento klip
      if (!win || win.isDestroyed()) return false;
      try {
        const open = await Promise.race([win.webContents.executeJavaScript("[...document.querySelectorAll('video')].flatMap(v => [v.currentSrc || v.src, v._orig || ''])"), sleep(2000)]);
        return (open || ['?']).some(u => u === '?' || (u && samePath(u.startsWith('file:') ? require('url').fileURLToPath(u) : u, file)));
      } catch (e) { return false; }
    },
    done: (j, r) => {
      log.info(`prevod na ${r.codec}: ${path.basename(j.file)}, ${(r.from / 1e6).toFixed(0)} → ${(r.size / 1e6).toFixed(0)} MB za ${r.secs.toFixed(1)} s (${r.encoder})`);
      if (j.copy) { const m = store.meta()[j.file] || {}; store.setMeta(r.out, { game: m.game, duration: m.duration, kind: m.kind, win: m.win, marks: m.marks, fg: m.fg }); toast('ok', `Prevedené na ${CODEC[r.codec]}`, path.basename(r.out), { path: r.out }); }
      invalidateClips(); pushState();
    },
    fail: (j, e) => { log.warn(`prevod zlyhal: ${path.basename(j.file)}: ${e.message}`); toast('warn', `Prevod na ${CODEC[j.codec]} sa nepodaril`, `${path.basename(j.file)}: ${e.message}. Pôvodný súbor ostal, ako bol.`); pushState(); }
  });
}
function bgCtl() {
  const procs = new Set();
  const ctl = { cancelled: false, track(p) { procs.add(p); p.on('close', () => procs.delete(p)); if (ctl.cancelled) killProc(p); }, cancel() { ctl.cancelled = true; for (const p of procs) killProc(p); }, done() { } };
  return ctl;
}
/* po uložení klipu alebo nahrávky: AV1 zaraď na prevod */
async function convertSaved(file) {
  try {
    const s = store.get(), to = s.av1To === 'hevc' ? 'hevc' : 'h264';
    if (!conv || s.av1To === 'off' || await vcodec(file) !== 'av1') return;
    store.setMeta(file, { conv: to }); conv.add(file, to);
  } catch (e) { log.warn('prevod', e.message); }
}
/* práve bežiaci export advanced editora: drží jeho ffmpeg procesy, aby sa dal zrušiť */
let curExport = null;
/* všetko, čo práve vyrába video (exporty, zmenšovanie, prevod HDR): pri ukončení appky sa na to opýtame a zrušíme to */
const tasks = new Set();
function exportCtl() { return curExport = taskCtl(); }
function taskCtl() {
  const procs = new Set();
  let end; const finished = new Promise(r => { end = r; });
  const ctl = {
    cancelled: false,
    track(p) { procs.add(p); p.on('close', () => procs.delete(p)); if (ctl.cancelled) killProc(p); },
    cancel() { ctl.cancelled = true; for (const p of procs) killProc(p); },
    finished,
    done() { tasks.delete(ctl); if (curExport === ctl) curExport = null; updateAwake(); end(); }
  };
  tasks.add(ctl); updateAwake();
  return ctl;
}
/* kým sa nahráva alebo exportuje, Windows nesmie PC uspať (obrazovka zhasnúť môže) */
let awakeId = null;
function updateAwake() {
  const want = tasks.size > 0 || !!(engine && (engine.recording || engine.stopping));
  if (want && awakeId == null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && awakeId != null) { try { powerSaveBlocker.stop(awakeId); } catch (e) { } awakeId = null; }
}
function killProc(p) {
  // na Windows /T zabije aj prípadné podprocesy, /F hneď (ffmpeg pri zrušení nič zachraňovať nemusí)
  if (process.platform === 'win32' && p.pid) execFile('taskkill.exe', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => { });
  else try { p.kill('SIGKILL'); } catch (e) { }
}
const tracksDir = file => { const st = fs.statSync(file); return path.join(CACHE, 'tracks', crypto.createHash('sha1').update(file + '|' + st.mtimeMs).digest('hex').slice(0, 16)); };
const projFile = id => { if (!/^[a-z0-9]{4,40}$/i.test(String(id))) throw new Error('Neplatný projekt'); return path.join(PROJ, id + '.json'); };

/* ---------- log ---------- */
function logw(level, args) {
  const line = `${new Date().toISOString()} [${level}] ${args.map(a => (a instanceof Error ? a.stack : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  try { fs.mkdirSync(USER, { recursive: true }); fs.appendFileSync(LOGF, line); } catch (e) { }
  if (!app.isPackaged) process.stdout.write(line);
}
const log = { info: (...a) => logw('info', a), warn: (...a) => logw('warn', a), error: (...a) => logw('error', a) };
try { if (fs.statSync(LOGF).size > 2e6) fs.renameSync(LOGF, LOGF + '.old'); } catch (e) { }

process.on('uncaughtException', err => { log.error('uncaught', err); });
process.on('unhandledRejection', err => { log.error('unhandledRejection', err instanceof Error ? err : new Error(String(err))); });
app.on('render-process-gone', (e, wc, d) => log.error('render-process-gone', d));
app.on('child-process-gone', (e, d) => log.error('child-process-gone', d));
let store, engine, obs, proxies, win, tray, quitting = false;
let devices = { render: [], capture: [] }, sessions = [], hotkeyErrors = [];

/* ---------- pomocník fxaudio ---------- */
function fx(cmd) {
  return new Promise(resolve => {
    execFile(FXAUDIO, [cmd], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, out) => {
      if (err) { log.warn('fxaudio ' + cmd, err.message); return resolve(null); }
      try { resolve(JSON.parse(out)); } catch (e) { log.warn('fxaudio json', out); resolve(null); }
    });
  });
}
async function refreshDevices() {
  const [d, s] = await Promise.all([fx('list'), fx('sessions')]);
  if (d) devices = d;
  if (s) sessions = s.filter(x => x.exe && !/^(LookAtThis|ClipIt|electron|audiodg|svchost)\.exe$/i.test(x.exe));
  return { devices, sessions };
}

/* ---------- knižnica klipov ---------- */
const VIDEO = /\.(mp4|mkv|mov)$/i;
const isClip = f => VIDEO.test(f) && !Partial.isPart(f); // rozpracované exporty do knižnice nepatria
let thumbQueue = [], thumbBusy = false, thumbRetryT = null;
const thumbGate = new ThumbGate(); // súbory bez náhľadu (poškodené, ešte sa kopírujú) sa neskúšajú stále dokola
function thumbFile(p, mtime) { return path.join(THUMBS, crypto.createHash('sha1').update(p + '|' + mtime).digest('hex').slice(0, 20) + '.jpg'); }
/* priečinky = skutočné podpriečinky v priečinku s klipmi (jedna úroveň) */
const cleanName = n => String(n || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 80);
function listFolders() {
  const dir = store.get().clipsDir;
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('$')).map(d => d.name).sort((a, b) => a.localeCompare(b, 'sk')); } catch (e) { return []; }
}
function folderDir(name) {
  const dir = store.get().clipsDir;
  if (!name) return dir;
  const n = cleanName(name); if (!n) throw new Error('Neplatný názov priečinka');
  return path.join(dir, n);
}
function uniquePath(dir, base) {
  const ext = path.extname(base), stem = base.slice(0, -ext.length || undefined);
  let out = path.join(dir, base), k = 2;
  while (fs.existsSync(out)) out = path.join(dir, `${stem} (${k++})${ext}`);
  return out;
}
/* presun súboru klipu aj s metadátami a náhľadom */
function moveClipFile(from, toDir) {
  if (path.dirname(from) === toDir) return from;
  fs.mkdirSync(toDir, { recursive: true });
  const to = uniquePath(toDir, path.basename(from));
  const st = fs.statSync(from);
  fs.renameSync(from, to);
  const m = store.meta()[from]; store.setMeta(from, null); if (m) store.setMeta(to, m);
  try { const a = thumbFile(from, st.mtimeMs), b = thumbFile(to, fs.statSync(to).mtimeMs); if (fs.existsSync(a)) fs.renameSync(a, b); } catch (e) { }
  return to;
}
/* zoznam klipov je v pamäti: pri tisíckach súborov by čítanie disku pri každej zmene stavu brzdilo appku.
   Obnoví sa, keď sa niečo zmení (akcia, uložený clip, nový náhľad, zmena v priečinku na disku). */
let clipCache = null, clipRev = 0, queued = new Set();
const invalidateClips = () => { clipCache = null; };
function listClips() {
  if (clipCache && clipCache.dir === store.get().clipsDir) return clipCache.list;
  const list = scanClips();
  clipCache = { dir: store.get().clipsDir, list }; clipRev++;
  watchClips();
  return list;
}
function scanClips() {
  const dir = store.get().clipsDir;
  let files = [];
  try { files = fs.readdirSync(dir).filter(isClip).map(f => ['', f]); } catch (e) { return []; }
  for (const fo of listFolders()) { try { fs.readdirSync(path.join(dir, fo)).filter(isClip).forEach(f => files.push([fo, f])); } catch (e) { } }
  const meta = store.meta();
  return files.map(([folder, f]) => {
    const p = path.join(dir, folder, f);
    let st; try { st = fs.statSync(p); } catch (e) { return null; }
    const th = thumbFile(p, st.mtimeMs);
    const hasThumb = fs.existsSync(th);
    if (!hasThumb && !queued.has(p) && thumbGate.allow(p, st)) { queued.add(p); thumbQueue.push(p); }
    const m = meta[p] || {};
    const name = f.replace(VIDEO, '');
    // hru a typ vieme odvodiť aj z názvu súboru (klipy zo starších verzií alebo bez záznamu)
    const kind = m.kind || (/\(\d+ MB\)/.test(name) ? 'small' : /\(strih/.test(name) ? 'cut' : /\(upraven/.test(name) ? 'edit' : /\(orez/.test(name) ? 'trim' : /^nahrávka /i.test(name) ? 'rec' : '');
    return { path: p, folder, name, ext: path.extname(f).slice(1), size: st.size, mtime: st.mtimeMs, thumb: hasThumb ? th : null, duration: m.duration || 0, game: m.game === '-' ? '' : m.game ? m.game : Games.fromFileName(name), kind, fav: !!m.fav, win: m.win || null, marks: m.marks || null, fg: m.fg || null, bad: !hasThumb && !m.duration && thumbGate.broken(p, st) };
  }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
}
/* ---------- záložka Prehrávač: cudzie videá a priečinky (len odkazy, súbory ostávajú tam, kde sú) ---------- */
const PLAY_VIDEO = /\.(mp4|m4v|mov|mkv|webm)$/i;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function videoInfo(p) {
  let st; try { st = fs.statSync(p); } catch (e) { return null; }
  if (!st.isFile()) return null;
  const th = thumbFile(p, st.mtimeMs), hasThumb = fs.existsSync(th), m = store.meta()[p] || {};
  if (!hasThumb && !queued.has(p) && thumbGate.allow(p, st)) { queued.add(p); thumbQueue.push(p); }
  return { path: p, name: path.basename(p).replace(/\.[^.]+$/, ''), ext: path.extname(p).slice(1).toLowerCase(), size: st.size, mtime: st.mtimeMs, thumb: hasThumb ? th : null, duration: m.duration || 0, external: true };
}
function playerList() {
  const out = [];
  for (const src of store.get().playerSources || []) {
    if (src.type === 'folder') {
      let names = [], missing = false;
      try { names = fs.readdirSync(src.path).filter(f => PLAY_VIDEO.test(f) && !Partial.isPart(f)); } catch (e) { missing = true; }
      const items = names.map(f => videoInfo(path.join(src.path, f))).filter(Boolean).sort((a, b) => b.mtime - a.mtime).slice(0, 500);
      out.push({ type: 'folder', path: src.path, name: path.basename(src.path) || src.path, missing, items, more: Math.max(0, names.length - 500) });
    } else {
      const it = videoInfo(src.path);
      out.push({ type: 'file', path: src.path, name: path.basename(src.path).replace(/\.[^.]+$/, ''), missing: !it, items: it ? [it] : [] });
    }
  }
  setTimeout(pumpThumbs, 50);
  return out;
}
/* pridaj súbory a priečinky (pretiahnuté alebo vybraté); vráti, čo pribudlo */
function playerAdd(paths) {
  const list = (store.get().playerSources || []).slice();
  const files = [], folders = [], skipped = [];
  for (const raw of paths || []) {
    const p = String(raw || ''); if (!p) continue;
    let st; try { st = fs.statSync(p); } catch (e) { skipped.push(path.basename(p)); continue; }
    const type = st.isDirectory() ? 'folder' : PLAY_VIDEO.test(p) ? 'file' : null;
    if (!type) { skipped.push(path.basename(p)); continue; }
    (type === 'file' ? files : folders).push(p);
    if (list.some(x => samePath(x.path, p))) continue;
    // súbor z už pridaného priečinka netreba pridávať zvlášť
    if (type === 'file' && list.some(x => x.type === 'folder' && samePath(x.path, path.dirname(p)))) continue;
    list.unshift({ type, path: p });
  }
  store.set({ playerSources: list });
  return { files, folders, skipped };
}
/* premenovaný alebo zmazaný súbor: oprav odkaz v Prehrávači */
function playerRenamed(from, to) {
  const list = store.get().playerSources || [];
  if (!list.some(x => x.type === 'file' && samePath(x.path, from))) return;
  store.set({ playerSources: list.map(x => x.type === 'file' && samePath(x.path, from) ? { ...x, path: to } : x) });
}
async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  let did = 0, lastPush = Date.now();
  // najnovšie klipy prvé (tie uvidíš hore), náhľady priebežne po dávkach
  const mt = new Map(thumbQueue.map(f => { try { return [f, fs.statSync(f).mtimeMs]; } catch (e) { return [f, 0]; } }));
  thumbQueue.sort((a, b) => mt.get(b) - mt.get(a));
  while (thumbQueue.length) {
    const p = thumbQueue.shift();
    try {
      const st = fs.statSync(p);
      fs.mkdirSync(THUMBS, { recursive: true });
      const ok = await thumbnail(FFMPEG, p, thumbFile(p, st.mtimeMs));
      if (!store.meta()[p] || !store.meta()[p].duration) { const pr = await probe(FFMPEG, p); if (pr.duration) store.setMeta(p, { duration: pr.duration }); }
      if (ok) { thumbGate.ok(p); did++; }
      else {
        // okno obnov len pri prvom neúspechu; keby sa obnovovalo pri každom, súbor by sa hneď zaradil znova (nekonečná slučka)
        if (!thumbGate.bad.has(p)) { did++; log.warn('náhľad sa nedá vyrobiť: ' + p); }
        if (thumbGate.fail(p, st)) { clearTimeout(thumbRetryT); thumbRetryT = setTimeout(() => { invalidateClips(); pushState(); }, 6000); }
      }
    } catch (e) { }
    queued.delete(p);
    if (did && Date.now() - lastPush > 2500) { lastPush = Date.now(); invalidateClips(); send('state', fullState()); send('event', { type: 'thumbs' }); }
  }
  thumbBusy = false;
  if (did) { invalidateClips(); pushState(); send('event', { type: 'thumbs' }); }
}

/* ---------- stav pre okno ---------- */
/* ---------- nainštalované hry ---------- */
let installed = { at: 0, games: [] }, scanning = false;
try { installed = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8')); } catch (e) { }
function applyInstalled() {
  const map = {};
  for (const g of installed.games || []) for (const e of g.exes || []) if (!map[e]) map[e] = g.name;
  engine.detectedMap = map;
  engine.detectedExes = Object.keys(map);
}
async function scanGames() {
  if (scanning) return installed;
  scanning = true; pushState();
  try {
    const games = await GameScan.scanAll(GAME_ICONS, p => app.getFileIcon(p, { size: 'large' }));
    installed = { at: Date.now(), games: games.map(({ id, name, source, exes, icon }) => ({ id, name, source, exes, icon })) };
    fs.writeFileSync(GAMES_FILE, JSON.stringify(installed, null, 1));
    const before = (engine.detectedExes || []).join();
    applyInstalled();
    log.info(`nájdené hry: ${installed.games.length}`);
    // nové exe pre stopu Hra → reštart buffra, aby ich pomocník poznal (len keď sa nenahráva)
    if (before !== engine.detectedExes.join() && engine.proc && !engine.recording) engine.restart(store.get());
  } catch (e) { log.warn('hľadanie hier', e.message); }
  scanning = false; pushState();
  return installed;
}

/* ikonky hier zo spusteného procesu: hra, ktorú launcher nepozná (alebo jej ikonka chýba, napr. Fortnite z Epicu),
   dostane ikonku z vlastného .exe, keď je prvýkrát v popredí. exe (malými) → súbor s ikonkou */
const RUN_ICONS_FILE = path.join(USER, 'run-icons.json');
let runIcons = {}; try { runIcons = JSON.parse(fs.readFileSync(RUN_ICONS_FILE, 'utf8')) || {}; } catch (e) { }
const iconTried = new Set();
async function iconFromRunning(exe, full) {
  if (!full || iconTried.has(exe) || (runIcons[exe] && fs.existsSync(runIcons[exe]))) return;
  iconTried.add(exe);
  const n = exe.replace(/\.exe$/i, '');
  const g = (installed.games || []).find(x => (x.exes || []).map(y => String(y).toLowerCase()).includes(n));
  if (g && g.icon && fs.existsSync(g.icon)) return; // launcher ikonku dodal
  try {
    const img = await app.getFileIcon(full, { size: 'large' });
    if (!img || img.isEmpty()) return;
    fs.mkdirSync(GAME_ICONS, { recursive: true });
    const dst = path.join(GAME_ICONS, 'run-' + n.replace(/[^a-z0-9_-]/gi, '_') + '.png');
    fs.writeFileSync(dst, img.toPNG());
    runIcons[exe] = dst;
    fs.writeFileSync(RUN_ICONS_FILE, JSON.stringify(runIcons, null, 1));
    log.info(`ikonka hry z bežiaceho procesu: ${exe}`);
    pushState();
  } catch (e) { log.warn('ikonka hry', exe, e.message); }
}
/* ---------- informácie o PC (pre úsporný režim a sprievodcu) ---------- */
let system = { cores: os.cpus().length, ram: Math.round(os.totalmem() / 1e9), gpu: '', weak: false };
async function readSystem() {
  try {
    const info = await app.getGPUInfo('basic');
    const dev = (info.gpuDevice || []).find(d => d.active) || (info.gpuDevice || [])[0];
    const vendors = { 4318: 'NVIDIA', 4098: 'AMD', 32902: 'Intel' };
    if (dev) system.gpu = vendors[dev.vendorId] || '';
  } catch (e) { }
  updateWeak();
}
/* slabší PC: bez HW enkodéra, ≤ 4 jadrá alebo < 8 GB RAM */
function updateWeak() {
  system.hw = engine.hasHW();
  system.weak = (engine.available != null && !system.hw) || system.cores <= 4 || system.ram < 8;
  engine.weak = system.cores <= 4 || system.ram < 8;
}
/* výsledok testu enkodérov si pamätáme (test pri každom štarte zbytočne zaťaží PC pri štarte Windowsu) */
function encKey() { try { const st = fs.statSync(FFMPEG); return `${st.size}-${Math.round(st.mtimeMs)}`; } catch (e) { return ''; } }
function loadEncCache() {
  try {
    const c = JSON.parse(fs.readFileSync(ENC_FILE, 'utf8'));
    if (c.key === encKey() && Date.now() - c.at < 30 * 864e5) engine.available = c.result;
  } catch (e) { }
}
function wrapDetect() {
  const orig = engine.detectEncoders.bind(engine);
  engine.detectEncoders = async () => {
    const r = await orig();
    try { fs.writeFileSync(ENC_FILE, JSON.stringify({ key: encKey(), at: Date.now(), result: r })); } catch (e) { }
    updateWeak(); pushState();
    return r;
  };
}

/* ---------- iné nahrávacie programy na pozadí (dva naraz zbytočne zaťažujú grafiku a disk) ---------- */
const RECORDERS = [
  { id: 'obs', name: 'OBS Studio', exes: ['obs64.exe', 'obs32.exe', 'obs.exe'], how: 'Ak v ňom beží replay buffer alebo nahrávanie, zastav ho, alebo OBS zavri.' },
  { id: 'slobs', name: 'Streamlabs Desktop', exes: ['streamlabs obs.exe', 'streamlabs desktop.exe'], how: 'Zastav v ňom replay buffer, alebo ho zavri.' },
  { id: 'medal', name: 'Medal', exes: ['medal.exe', 'medalencoder.exe'], how: 'Medal nahráva na pozadí stále. Zavri ho, alebo v ňom vypni nahrávanie.' },
  { id: 'outplayed', name: 'Outplayed', exes: ['outplayed.exe'], how: 'Outplayed nahráva hry automaticky. Zavri ho, alebo v ňom vypni nahrávanie.' },
  { id: 'xsplit', name: 'XSplit', exes: ['xsplit.core.exe', 'xsplit.broadcaster.exe'], how: 'Zavri ho, ak práve nestreamuješ.' },
  { id: 'bandicam', name: 'Bandicam', exes: ['bdcam.exe'], how: 'Zavri ho, ak ho práve nepoužívaš.' },
  { id: 'nvidia', name: 'NVIDIA Okamžitý záznam', exes: ['nvsphelper64.exe'], soft: true, how: 'Ak máš v NVIDIA overlayi (Alt+Z) zapnutý Okamžitý záznam / Instant Replay, vypni ho. Ak ho nemáš zapnutý, toto upozornenie skry.' }
];
let otherRecorders = [];
function listProcesses() {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve(new Set());
    execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000, maxBuffer: 8e6 }, (err, out) => {
      if (err) return resolve(new Set());
      const set = new Set();
      for (const line of String(out).split(/\r?\n/)) { const m = /^"([^"]+)"/.exec(line); if (m) set.add(m[1].toLowerCase()); }
      resolve(set);
    });
  });
}
function gameBarRecording() {
  // Xbox Game Bar: „Nahrávať, čo sa stalo“ (nahrávanie na pozadí) = HistoricalCaptureEnabled
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve(false);
    execFile('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', '/v', 'HistoricalCaptureEnabled'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      resolve(!err && /HistoricalCaptureEnabled\s+REG_DWORD\s+0x1\b/i.test(String(out)));
    });
  });
}
async function detectRecorders() {
  try {
    const [procs, bar] = await Promise.all([listProcesses(), gameBarRecording()]);
    const ign = store.get().ignoreRecorders || [];
    const found = RECORDERS.filter(r => r.exes.some(e => procs.has(e))).map(r => ({ id: r.id, name: r.name, how: r.how, soft: !!r.soft, canClose: !r.soft }));
    if (bar) found.push({ id: 'gamebar', name: 'Xbox Game Bar (nahrávanie na pozadí)', how: 'Vo Windows nastaveniach vypni „Nahrávať, čo sa stalo“. Nahráva to isté čo LookAtThis.', settings: true });
    const bridgeObs = obs && (obs.connected || obs.proc || obsStarting);
    const list = found.filter(r => !ign.includes(r.id) && !(r.id === 'obs' && bridgeObs));
    const before = otherRecorders.map(r => r.id).join(','), now = list.map(r => r.id).join(',');
    const fresh = list.filter(r => !otherRecorders.some(o => o.id === r.id));
    otherRecorders = list;
    if (before !== now) {
      pushState();
      if (fresh.length) {
        log.info('iný nahrávací program: ' + fresh.map(r => r.name).join(', '));
        toast('warn', `Beží aj ${fresh.map(r => r.name).join(', ')}`, 'Dva nahrávacie programy naraz zbytočne zaťažujú grafiku a disk. Detaily nájdeš hore v okne.');
      }
    }
  } catch (e) { log.warn('detekcia nahrávačov', e.message); }
}

/* je OBS nainštalované? (zapamätané; hlbšie sa overuje len pri otvorení Nastavení) */
let obsInst = { installed: false, root: '', checked: false };
async function checkObs() {
  let info = null;
  try { info = await findObsDeep(store.get().obsPath); } catch (e) { }
  const next = { installed: !!info, root: info ? info.root : '', checked: true };
  const changed = next.installed !== obsInst.installed || next.root !== obsInst.root || !obsInst.checked;
  obsInst = next;
  if (changed) pushState();
  return next;
}

/* meranie výkonu (beží len kým je otvorená karta Výkon v Nastaveniach) */
let perf = null;
function getPerf() {
  if (perf) return perf;
  perf = new Perf({
    log,
    metrics: () => app.getAppMetrics(),
    children: () => {
      const out = [];
      if (engine.proc && engine.proc.pid) out.push({ pid: engine.proc.pid, role: 'enc' });
      for (const h of engine.helpers || []) if (h && h.pid && h.exitCode === null) out.push({ pid: h.pid, role: 'audio' });
      if (keysProc && keysProc.pid) out.push({ pid: keysProc.pid, role: 'keys' });
      return out;
    },
    disk: () => {
      // zápis buffra: veľkosť posledného dokončeného 2-s segmentu / 2 s
      const sg = engine.segments();
      if (sg.length < 2) return null;
      try { return fs.statSync(path.join(engine.dir, sg[sg.length - 2].f)).size / 2; } catch (e) { return null; }
    }
  });
  perf.on('sample', d => send('event', { type: 'perf', ...d, recording: !!engine.proc, state: engine.state }));
  return perf;
}

function fullState() {
  return {
    system, otherRecorders,
    installed: installed.games || [], runIcons, scanningGames: scanning, folders: listFolders(), update: U.status(),
    settings: store.get(), engine: engine.status(), clips: listClips(), clipsRev: clipRev, conv: conv ? conv.list() : [], devices, sessions,
    encoders: engine.available, obs: obsInst, hotkeyErrors, monitors: monitors(), version: app.getVersion(), userData: USER
  };
}
function monitors() {
  // poradie v ddagrab = poradie výstupov DXGI; Electron dáva displeje, primárny býva prvý
  const prim = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().sort((a, b) => (b.id === prim) - (a.id === prim) || a.bounds.x - b.bounds.x)
    .map((d, i) => {
      const w = Math.round(d.size.width * d.scaleFactor), h = Math.round(d.size.height * d.scaleFactor);
      return { idx: i, w, h, label: `${i + 1}: ${w}×${h}${d.id === prim ? ' (hlavný)' : ''}` };
    });
}
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }
let pushT = null;
function pushState() { clearTimeout(pushT); pushT = setTimeout(() => { send('state', fullState()); refreshTray(); setTimeout(pumpThumbs, 50); }, 60); }
function toast(kind, title, body, extra) { send('event', { type: 'toast', kind, title, body, ...extra }); }

/* ---------- akcie ---------- */
const CAPTURE_KEYS = ['powerSave', 'monitor', 'fps', 'resolution', 'quality', 'encoder', 'codec', 'cursor', 'tracks', 'games', 'exclude', 'sysNoVoice', 'fullVolume', 'hdrMode'];
/* treba kvôli zmene nastavení reštartovať buffer? */
function captureChanged(a, b) {
  const diff = k => JSON.stringify(a[k]) !== JSON.stringify(b[k]);
  return CAPTURE_KEYS.some(diff) || (b.quality === 'custom' && diff('qualityMbps')) || (!!engine.hdrInfo && diff('hdrBright'));
}
let restartT = null;

/* okno (z fxkeys) → výrez 0–1 vzhľadom na nahrávaný monitor; null pri celej obrazovke / inom monitore */
function regionFrom(r) {
  if (!r || !r.w || !r.h || !r.mw || !r.mh) return null;
  const mon = monitors().find(m => m.idx === (Number(store.get().monitor) || 0));
  if (mon && (Math.abs(mon.w - r.mw) > 2 || Math.abs(mon.h - r.mh) > 2)) return null;
  const c = v => Math.max(0, Math.min(1, v));
  const x = c((r.x - r.mx) / r.mw), y = c((r.y - r.my) / r.mh);
  const w = c(Math.min(r.w / r.mw, 1 - x)), h = c(Math.min(r.h / r.mh, 1 - y));
  if ((w > 0.97 && h > 0.97) || w < 0.15 || h < 0.15) return null;
  return { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) };
}
/* história okna v popredí (prepnutia hier, alt-tab na plochu); hlási ju fxkeys pri každej zmene */
let fgLog = [], lastBlockedExe = '', lastFgKey = '';
const APP_START = Date.now(); let blockedSince = 0; let lastHiddenNonGame = '';
function onForeground(r) {
  const exe = String(r.exe || '').toLowerCase();
  if (!exe || exe === 'lookatthis.exe') return;
  const now = Date.now();
  fgLog.push({ t: now, exe, r: { ...r, path: undefined } });
  if (r.path && isGameExe(exe)) iconFromRunning(exe, r.path);
  // hra sa schováva pred snímaním obrazovky (vo videu by bolo vidieť len to, čo je za ňou).
  // fxkeys pošle novú správu aj keď sa zmení len aff, takže tu vidíme presný čas, kedy sa hra skryla / znova ukázala.
  const game = isGameExe(exe), key = exe + ':' + (r.aff === 0x11 ? 1 : 0);
  if (game && key !== lastFgKey) {
    // podrobný záznam pre diagnostiku: kedy hra vznikla oproti štartu appky a či je skrytá
    const rel = r.pst ? Math.round((r.pst - APP_START) / 1000) : null;
    log.info(`popredie ${exe} aff=${r.aff}` + (rel == null ? '' : `, hra spustená ${rel >= 0 ? rel + ' s po' : -rel + ' s pred'} štarte appky`));
  }
  lastFgKey = game ? key : '';
  if (game && store.get().obsBridge && (store.get().hidingGames || []).includes(exe) && !obs.connected) obsWarmup(exe);
  if (r.aff !== 0x11 && exe === lastBlockedExe) { lastBlockedExe = ''; log.info(`${exe} sa znova dá nahrať (aff=${r.aff}), skrytá bola ${Math.round((now - blockedSince) / 1000)} s`); obsOnShown(exe, 'shown'); }
  // len hry: aj iné appky (napr. Claude, správcovia hesiel, Teams) vedia skryť okno pred snímaním, kvôli nim OBS spúšťať nechceme
  if (r.aff === 0x11 && !game && key !== lastHiddenNonGame) { lastHiddenNonGame = key; log.info(`${exe} skryl okno pred snímaním, nie je to hra → ignorujem`); }
  if (r.aff === 0x11 && game && exe !== lastBlockedExe) {
    lastBlockedExe = exe; blockedSince = now;
    { const hg = store.get().hidingGames || []; if (!hg.includes(exe)) store.set({ hidingGames: [...hg, exe].slice(-20) }); }
    log.warn(`${exe} blokuje snímanie obrazovky (WDA_EXCLUDEFROMCAPTURE), appka beží ${Math.round((now - APP_START) / 60000)} min`);
    if (store.get().obsBridge) obsOnHidden(exeName(exe)); // nahrávanie preberie OBS, žiadne strašenie
    else {
      toast('warn', `${exeName(exe)} sa skrýva pred nahrávaním`, 'Hra práve zakázala snímanie obrazovky, v klipe bude vidieť len to, čo je za ňou. Rozhoduje o tom hra, nie LookAtThis.');
      showOverlay({ kind: 'error', title: `${exeName(exe)} sa nenahráva`, sub: 'Hra sa skryla, v klipe bude len plocha', ms: 4500 });
    }
  }
  // kontrolka v rohu: „cez OBS“ keď je most zapnutý, inak „sa nenahráva“
  setBadge(r.aff === 0x11 ? exeName(exe) : '', store.get().obsBridge);
  if (fgLog.length > 3000 || now - fgLog[0].t > 4 * 3600e3) fgLog = fgLog.filter(e => now - e.t < 3 * 3600e3).slice(-2000);
}
function isGameExe(exe) {
  const n = exe.replace(/\.exe$/i, ''), s = store.get();
  if ((s.exclude || []).some(x => String(x).toLowerCase() === exe)) return false;
  if ((s.games || []).some(x => String(x).toLowerCase() === exe)) return true;
  if (Games.KNOWN[n]) return true;
  return (installed.games || []).some(g => (g.exes || []).map(x => String(x).toLowerCase()).includes(n));
}
function exeName(exe) {
  const n = exe.replace(/\.exe$/i, '');
  const g = (installed.games || []).find(x => (x.exes || []).map(y => String(y).toLowerCase()).includes(n));
  if (g) return g.name;
  if (n === 'explorer') return 'Plocha';
  return Games.pretty(n, store.get().gameNames);
}
/* čo bolo v popredí počas [from, to] (ms): prepnutia pre editor + okno hry, ktoré tam bolo najdlhšie (na výrez) */
function fgDuring(from, to) {
  const ev = [];
  let start = null;
  for (const e of fgLog) { if (e.t <= from) start = e; else if (e.t <= to) ev.push(e); }
  const all = start ? [{ ...start, t: from }, ...ev] : ev;
  const list = [], dur = new Map();
  all.forEach((e, i) => {
    const end = i + 1 < all.length ? all[i + 1].t : to;
    const game = isGameExe(e.exe), rg = game ? regionFrom(e.r) : null;
    if (game) { const k = JSON.stringify(rg); dur.set(k, (dur.get(k) || 0) + (end - e.t)); }
    const last = list[list.length - 1];
    if (!last || last.exe !== e.exe) list.push({ t: +((e.t - from) / 1000).toFixed(2), exe: e.exe, kind: game ? 'game' : e.exe === 'explorer.exe' ? 'desktop' : 'app', name: exeName(e.exe) });
  });
  let best = null, bestD = 0;
  for (const [k, d] of dur) if (d > bestD) { bestD = d; best = JSON.parse(k); }
  return { list, win: best };
}
/* poloha okna v popredí (okno hry) vzhľadom na nahrávaný monitor: editor z nej vie vyrezať len hru */
function windowRegion() {
  return new Promise(resolve => {
    if (process.platform !== 'win32' || !fs.existsSync(FXKEYS)) return resolve(null);
    execFile(FXKEYS, ['--rect'], { windowsHide: true, timeout: 1500 }, (err, out) => {
      if (err) return resolve(null);
      try {
        const r = JSON.parse(String(out).trim());
        if (!r.w || !r.h || !r.mw || !r.mh || /^(lookatthis|explorer)\.exe$/i.test(r.exe || '')) return resolve(null);
        const mon = monitors().find(m => m.idx === (Number(store.get().monitor) || 0));
        if (mon && (Math.abs(mon.w - r.mw) > 2 || Math.abs(mon.h - r.mh) > 2)) return resolve(null); // okno je na inom monitore
        const c = v => Math.max(0, Math.min(1, v));
        const x = c((r.x - r.mx) / r.mw), y = c((r.y - r.my) / r.mh);
        const w = c(Math.min(r.w / r.mw, 1 - x)), h = c(Math.min(r.h / r.mh, 1 - y));
        // celá obrazovka alebo maličké okno: nič na výrez
        if ((w > 0.97 && h > 0.97) || w < 0.15 || h < 0.15) return resolve(null);
        resolve({ x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4), exe: r.exe || '' });
      } catch (e) { resolve(null); }
    });
  });
}
/* ---------- most do OBS (pre hry, ktoré sa skrývajú pred snímaním obrazovky) ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
let obsStarting = false, obsShownOverlay = false;
function obsOn() { return store.get().obsBridge && obs && obs.connected; }
/* nastavenie pre OBS odvodené z LookAtThis: monitor, fps, enkodér, zvukové zariadenia */
function obsTempDir() { const d = path.join(app.getPath('temp'), 'LookAtThis-obs'); try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} return d; }
function obsSetup() {
  const s = store.get();
  const mon = monitors().find(m => m.idx === (Number(s.monitor) || 0)) || monitors()[0] || { w: 1920, h: 1080 };
  const fam = engine && engine.pickEncoder ? engine.pickEncoder(s).fam : 'nvenc';
  const tr = id => (s.tracks || []).find(t => t.id === id) || {};
  // OBS dáva len obraz; zvuk (všetky stopy) berieme z LookAtThis. Zvuk počítača v OBS slúži iba na zosynchronizovanie.
  return {
    clipsDir: obsTempDir(), seconds: s.bufferSeconds, fps: Number(s.fps) || 60,
    width: mon.w, height: mon.h,
    encoder: ObsConfig.simpleEncoderFor(fam),
    desktopDevice: tr('system').deviceId || 'default',
    micDevice: '',
  };
}
async function obsEnsureUp() {
  if (!store.get().obsBridge) return false;
  if (obs.connected) { obs.cancelQuit(); return true; }
  if (obsStarting) return obsStarting;   // už sa spúšťa → počkaj na ten istý pokus
  obsStarting = (async () => {
    const s = store.get();
    if (!findObs(s.obsPath)) { log.warn('OBS most: OBS nenájdený'); toast('warn', 'OBS most', 'OBS Studio som nenašiel. Nainštaluj ho z obsproject.com.'); return false; }
    const setup = obsSetup();
    let cfg;
    try { cfg = ObsConfig.ensureConfig({ ...setup, port: s.obsPort, password: s.obsPassword, log }); }
    catch (e) { log.warn('OBS most: konfigurácia — ' + e.message); toast('warn', 'OBS most', e.message); return false; }
    if (cfg.password !== s.obsPassword || cfg.port !== s.obsPort) store.set({ obsPassword: cfg.password, obsPort: cfg.port });
    // beží už OBS? (napr. tvoje vlastné) — dve inštancie OBS nejdú, tak sa skús pripojiť
    try { await obs.connect(cfg.port, cfg.password, 1500); }
    catch (e) {
      // naše staré OBS, ktoré visí (napr. na dialógu) → ukonči ho; cudzie (tvoje) OBS nechaj tak
      const st = await killStaleOurs(log);
      if (st.foreign) {
        log.warn('OBS most: OBS už beží a nedá sa k nemu pripojiť');
        toast('warn', 'OBS už beží', 'Zavri svoje OBS, LookAtThis si spustí vlastné skryté OBS s Game Capture.');
        showOverlay({ kind: 'error', title: 'Zavri OBS', sub: 'Most do OBS potrebuje vlastné OBS', ms: 4000 });
        return false;
      }
      try { obs.launch(s.obsPath); } catch (e2) { log.warn('OBS most: ' + e2.message); toast('warn', 'OBS most', e2.message); return false; }
      let ok = false;
      for (let i = 0; i < 20 && !ok; i++) { await sleep(1000); try { await obs.connect(cfg.port, cfg.password, 1500); ok = true; } catch (e3) {} }
      if (!ok) { await obs.killSpawned(); log.warn('OBS most: nepripojil som sa k OBS do 20 s, OBS ukončené'); toast('error', 'OBS most', 'OBS sa nepodarilo spustiť alebo pripojiť.'); return false; }
    }
    await obs.fitSource(setup.width, setup.height);
    const rb = await obs.ensureReplayBuffer();
    log.info(`OBS most: pripravený (replay buffer ${rb ? 'beží' : 'NEBEŽÍ'})`);
    detectRecorders();
    return rb;
  })();
  try { return await obsStarting; } finally { obsStarting = false; }
}
/* hra, ktorá sa už niekedy skryla, práve beží → OBS spusti hneď, nech má plný buffer, keď sa skryje */
let warmAt = 0;
function obsWarmup(exe) {
  if (obsStarting || Date.now() - warmAt < 60000) return; // nespamuj pokusy, keď OBS nejde
  warmAt = Date.now();
  log.info(`OBS most: ${exe} sa v minulosti skrýval, spúšťam OBS vopred`);
  obsEnsureUp().catch(() => {});
}
function obsOnHidden(name) {
  if (!store.get().obsBridge) return;
  obs.cancelQuit();
  obsEnsureUp().then(ok => {
    if (ok && !obsShownOverlay && lastBlockedExe) {
      obsShownOverlay = true;
      showOverlay({ kind: 'rec', title: 'Nahrávam cez OBS', sub: `${name} sa skrýva pred snímaním obrazovky`, ms: 3500 });
    }
  });
}
/* hra sa prestala skrývať ('shown') alebo skončila ('exit') → klipy opäť cez LookAtThis */
function obsOnShown(exe, why) {
  if (obsShownOverlay) {
    const name = exeName(exe || '');
    showOverlay({ kind: 'rec', title: 'Nahrávam cez LookAtThis', sub: why === 'exit' ? `${name} skončil, OBS sa vypína` : `${name} sa už neskrýva`, ms: 3500 });
  }
  obsShownOverlay = false;
}
/* strážca: každých 5 s skontroluje, či skrytá hra ešte beží; keď už žiadna taká hra nebeží, OBS vypne */
let obsWatchBusy = false;
async function obsWatch() {
  if (obsWatchBusy || (!lastBlockedExe && !store.get().obsBridge && !(obs && (obs.connected || obs.proc)))) return;
  obsWatchBusy = true;
  try {
    const procs = await listProcesses();
    if (!procs.size) return;
    if (lastBlockedExe && !procs.has(lastBlockedExe)) {
      const exe = lastBlockedExe; lastBlockedExe = ''; lastFgKey = '';
      log.info(`${exe} skončil (skrytá bola ${Math.round((Date.now() - blockedSince) / 1000)} s)`);
      setBadge('', false);
      obsOnShown(exe, 'exit');
    }
    const hg = (store.get().hidingGames || []).filter(e => isGameExe(e));
    const needed = store.get().obsBridge && (lastBlockedExe || hg.some(e => procs.has(e)));
    // skrývajúca sa hra beží (napr. LookAtThis sa spustil, keď už hra bežala) → OBS vopred
    const runningHider = hg.find(e => procs.has(e));
    if (store.get().obsBridge && runningHider && !obs.connected && !obsStarting) obsWarmup(runningHider);
    if (obs && (obs.connected || obs.proc) && !needed && !obsStarting) {
      if (!obs.quitTimer) obs.scheduleQuit(10000);
    } else if (needed && obs.quitTimer) obs.cancelQuit();
  } finally { obsWatchBusy = false; }
}
/* klip, keď sa hra skrýva: obraz z OBS + všetky zvukové stopy z LookAtThis */
async function saveClipViaObs(seconds) {
  const s = store.get();
  const g = lastBlockedExe ? exeName(lastBlockedExe) : '';
  const tmp = path.join(app.getPath('temp'), 'LookAtThis-merge');
  const [obsR, latR] = await Promise.allSettled([obs.saveReplay(15000), engine.saveClip(tmp, seconds)]);
  if (obsR.status !== 'fulfilled') throw obsR.reason;
  const obsFile = obsR.value;
  const base = `${(g || 'Clip').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60)} ${stampNow()}`;
  fs.mkdirSync(s.clipsDir, { recursive: true });
  let dest = path.join(s.clipsDir, base + '.mp4'), k = 2;
  while (fs.existsSync(dest)) dest = path.join(s.clipsDir, `${base} (${k++}).mp4`);
  let merged = false;
  const part = Partial.partOf(dest);
  if (latR.status === 'fulfilled') {
    // ktorá stopa v klipe LookAtThis je „zvuk počítača“ (na porovnanie so zvukom z OBS)
    const order = engine.trackOrder || [];
    const sysI = order.findIndex(t => t.id === 'system');
    const mix = s.mixTrack && engine.mixOf(order).length > 0;
    const latRef = sysI >= 0 ? sysI + (mix ? 1 : 0) : 0;
    try {
      const m = await mergeObsWithTracks({
        ffmpeg: FFMPEG, probe: f => probe(FFMPEG, f), obsFile, latFile: latR.value.path, latRef,
        endGap: 0.45, seconds: seconds || null, out: part, comment: `LookAtThis${g ? ' · ' + g : ''} · obraz cez OBS`,
      });
      merged = true;
      log.info(`OBS klip: obraz z OBS + ${m.tracks} zvukových stôp z LookAtThis, posun ${m.d.toFixed(3)} s (${m.how})`);
    } catch (e) { log.warn('OBS klip: spojenie so zvukom z LookAtThis zlyhalo — ' + e.message); }
    try { fs.unlinkSync(latR.value.path); } catch (e) {}
  } else log.warn('OBS klip: zvuk z LookAtThis nie je — ' + (latR.reason && latR.reason.message));
  if (merged) { try { fs.unlinkSync(obsFile); } catch (e) {} }
  else {
    // záloha: aspoň klip z OBS tak, ako je (obraz + zvuk počítača)
    moveFile(obsFile, part);
  }
  dest = await Partial.finish(part, dest);
  let secs = seconds || s.bufferSeconds;
  try { const info = await probe(FFMPEG, dest); if (info.duration) secs = Math.round(info.duration); } catch (e) {}
  return { path: dest, game: g, seconds: secs, viaObs: true };
}
function stampNow() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
/* ukladanie klipu: hneď po stlačení skratky sa v rohu ukáže „Ukladám klip…“ (skladanie trvá pár sekúnd, a bez toho
   nie je vidieť, či sa skratka vôbec zachytila). Overlay potom plynule prejde na „Klip uložený“ alebo na chybu. */
let savingSince = 0, savingP = null;
function lenLabel(s) { return s >= 120 ? Math.round(s / 60) + ' min' : s + ' s'; }
async function saveClip(seconds) {
  // druhé stlačenie skratky, kým sa prvý clip ešte ukladá, by urobilo duplikát; zaseknuté ukladanie sa po 90 s uvoľní
  if (savingSince && Date.now() - savingSince < 90000) { log.info('clip: ukladanie ešte beží, ďalšie stlačenie ignorujem'); return; }
  savingSince = Date.now();
  send('event', { type: 'saving', on: true });
  try {
    if (engine.canSave() || (obsOn() && lastBlockedExe)) {
      const buf = store.get().bufferSeconds || 60;
      showOverlay({ kind: 'saving', title: 'Ukladám klip', sub: 'posledných ' + lenLabel(Math.min(seconds || buf, buf)), ms: 60000 });
    }
    savingP = saveClipNow(seconds);
    await savingP;
  } finally {
    savingP = null;
    savingSince = 0;
    send('event', { type: 'saving', on: false });
    hideSavingOverlay();
  }
}
/* poistka: ak by po uložení ostal na obrazovke „Ukladám…“ (napr. overlay sa medzitým vypol), zhasni ho */
function hideSavingOverlay() {
  if (ovKind !== 'saving') return;
  ovKind = '';
  clearTimeout(ovHide); ovHide = null;
  try {
    if (ov && !ov.isDestroyed()) {
      ov.webContents.executeJavaScript(`document.getElementById('card').classList.remove('keep'); document.getElementById('card').classList.add('out'); document.body.classList.remove('busy')`).catch(() => { });
      setTimeout(() => { if (ovKind || badgeOn) return; if (ov && !ov.isDestroyed()) ov.hide(); killOverlaySoon(); }, 380);
    }
  } catch (e) { }
}
async function saveClipNow(seconds) {
  // hra sa práve skrýva pred snímaním obrazovky a most do OBS je zapnutý → ulož klip cez OBS
  if (obsOn() && lastBlockedExe) {
    try {
      const r = await saveClipViaObs(seconds);
      store.setMeta(r.path, { game: r.game, duration: r.seconds, kind: 'clip', viaObs: true });
      announce(r, 'Klip uložený (OBS)'); convertSaved(r.path);
      return;
    } catch (e) {
      log.warn('OBS klip: ' + e.message);
      toast('error', 'Klip cez OBS sa neuložil', e.message);
      showOverlay({ kind: 'error', title: 'Klip cez OBS sa neuložil', sub: e.message, ms: 3500 });
      return;
    }
  }
  try {
    const winP = windowRegion();
    const r = await engine.saveClip(store.get().clipsDir, seconds);
    const region = await winP;
    const end = Date.now(), mk = marksIn(end - r.seconds * 1000, end), fg = fgDuring(end - r.seconds * 1000, end);
    const win = fg.win || region;
    const lastFg = fgLog[fgLog.length - 1];
    log.info(`clip: okno hry ${win ? JSON.stringify(win) : 'žiadne (celá obrazovka)'}, prepnutia ${fg.list.map(x => x.name).join(' → ') || '—'}, popredie ${lastFg ? lastFg.exe + ' aff=' + lastFg.r.aff : '?'}`);
    store.setMeta(r.path, { game: r.game, duration: r.seconds, kind: 'clip', ...(win ? { win } : {}), ...(mk.length ? { marks: mk } : {}), ...(fg.list.length ? { fg: fg.list } : {}) });
    announce(r, 'Klip uložený'); convertSaved(r.path);
  } catch (e) {
    log.warn('clip', e.message);
    toast('error', 'Klip sa neuložil', e.message);
    showOverlay({ kind: 'error', title: 'Klip sa neuložil', sub: e.message, ms: 3500 });
    send('event', { type: 'sound', name: 'error' }); playSound('error');
    if (store.get().notify && (!win || !win.isVisible())) notify('Klip sa neuložil', e.message);
  }
}
/* štart aj zastavenie chvíľu trvajú: ďalšie stlačenie (dvojklik) počas nich nič nové nespustí */
let recJob = null;
function toggleRecord() {
  if (recJob) { log.info('nahrávanie: predošlé stlačenie sa ešte vybavuje'); return recJob; }
  recJob = toggleRecordNow().finally(() => { recJob = null; updateAwake(); });
  return recJob;
}
/* údaje k uloženej nahrávke: hra, značky, prepnutia okien */
function recMeta(r, since) {
  const to = since + r.seconds * 1000, mk = marksIn(since, to), fg = fgDuring(since, to);
  store.setMeta(r.path, { game: r.game, duration: r.seconds, kind: 'rec', ...(fg.win ? { win: fg.win } : {}), ...(mk.length ? { marks: mk } : {}), ...(fg.list.length ? { fg: fg.list } : {}) });
}
async function toggleRecordNow() {
  try {
    if (engine.recording) {
      const since = engine.recording.since;
      log.info(`nahrávanie: stop po ${fmtSecs((Date.now() - since) / 1000)}`);
      showOverlay({ kind: 'saving', title: 'Ukladám nahrávku', sub: fmtSecs((Date.now() - since) / 1000), ms: 600000 });
      let r;
      try { r = await engine.stopRecording(store.get().clipsDir); } catch (e) {
        hideSavingOverlay();
        if (/prázdna/.test(e.message)) throw e;
        throw new Error(`Nahrávka sa neuložila (${e.message}). Je v bezpečnej kópii, po ďalšom spustení appky ju skúsim poskladať znova.`);
      }
      if (!r) hideSavingOverlay();
      if (r) { recMeta(r, since); announce(r, 'Nahrávka uložená'); convertSaved(r.path); }
      if (!store.get().bufferEnabled) await engine.stop();
    } else {
      await engine.startRecording();
      log.info('nahrávanie: štart');
      send('event', { type: 'sound', name: 'rec' }); playSound('rec');
      showOverlay({ kind: 'rec', title: 'Nahrávam', sub: `Zastavíš cez ${store.get().hotkeys.record}`, ms: 2200 });
      if (wantNotify() && (!win || !win.isVisible())) notify('Nahrávam', `Zastavíš cez ${store.get().hotkeys.record}`);
    }
  } catch (e) { log.warn('nahrávanie', e.message); toast('error', 'Nahrávanie', e.message); }
  pushState();
}
/* ---------- miesto na disku ---------- */
let diskState = 'ok', diskBusy = false;
async function checkDisk() {
  if (diskBusy || !engine.proc) return;
  diskBusy = true;
  try {
    const rec = engine.recording, dir = store.get().clipsDir;
    const freeTmp = await Disk.free(TMP);
    // na disk s klipmi sa pozeráme len počas nahrávky, nech ho pri bežnom hraní zbytočne nebudíme
    const same = rec ? await Disk.sameDisk(TMP, dir) : false;
    const freeClips = rec ? (same ? freeTmp : await Disk.free(dir)) : null;
    const next = Disk.decide({ freeTmp, freeClips, sameDisk: same, recording: !!rec, recBytes: rec ? rec.bytes || 0 : 0 });
    if (next === diskState) return;
    diskState = next;
    if (next === 'ok') return;
    const gb = (Math.min(freeTmp == null ? Infinity : freeTmp, freeClips == null ? Infinity : freeClips) / 1e9).toFixed(1).replace('.', ',');
    log.warn(`miesto na disku: ${next}, voľných ${gb} GB${rec ? `, nahrávka ${((rec.bytes || 0) / 1e9).toFixed(1)} GB` : ''}`);
    if (next === 'stop' && rec && engine.recording === rec && !recJob) {
      toast('warn', 'Nahrávanie zastavené', `Na disku je už len ${gb} GB. Nahrávku ukladám, kým sa na disk zmestí.`);
      notify('LookAtThis: nahrávanie zastavené', 'Dochádza miesto na disku, nahrávku ukladám.');
      await toggleRecord();
      diskState = 'warn';
    } else {
      toast('warn', 'Dochádza miesto na disku', `Voľných je ${gb} GB. ${rec ? 'Keď bude miesta priveľmi málo, nahrávku sám zastavím a uložím.' : 'Uvoľni nejaké, inak sa klipy nemusia uložiť.'}`);
      if (rec) showOverlay({ kind: 'error', title: 'Dochádza miesto na disku', sub: `Voľných ${gb} GB`, ms: 4000 });
    }
  } catch (e) { log.warn('miesto na disku', e.message); }
  finally { diskBusy = false; }
}
/* ---------- overlay v rohu obrazovky (klapka po uložení klipu) ----------
   Priehľadné okno nad všetkým, myš ním prechádza. Vidno ho nad hrami v okne a v borderless režime;
   v exkluzívnom fullscreene (staré DirectX) ho Windows nad hru nepustí. */
let ov = null, ovReady = null, ovHide = null, ovKind = '';
function ensureOverlay() {
  if (ov && !ov.isDestroyed()) return ovReady;
  ov = new BrowserWindow({
    width: 400, height: 120, show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, backgroundColor: '#00000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  ov.setAlwaysOnTop(true, 'screen-saver');
  // overlay sa nesmie dostať do klipu (buffer beží ďalej) → Windows ho pri snímaní vynechá
  try { ov.setContentProtection(true); } catch (e) { }
  ov.setIgnoreMouseEvents(true);
  ov.setVisibleOnAllWorkspaces(true);
  ovReady = new Promise(res => ov.webContents.once('did-finish-load', res));
  ov.on('closed', () => { ov = null; ovReady = null; });
  ov.loadFile(path.join(ROOT, 'src', 'overlay', 'overlay.html'));
  ov.on('closed', () => { ov = null; });
  return ovReady;
}
let ovKill = null;
function killOverlaySoon() { clearTimeout(ovKill); ovKill = setTimeout(() => { if (ov && !ov.isDestroyed() && !ov.isVisible()) ov.destroy(); }, 15000); }
/* overlay na monitor, ktorý sa nahráva (rovnaké poradie ako v Nastaveniach), do zvoleného rohu */
function placeOverlay() {
  const s = store.get();
  const prim = screen.getPrimaryDisplay().id;
  const disp = screen.getAllDisplays().sort((a, b) => (b.id === prim) - (a.id === prim) || a.bounds.x - b.bounds.x)[Number(s.monitor) || 0] || screen.getPrimaryDisplay();
  const corner = s.overlayCorner || 'tr', W = 400, H = 120, M = 18, wa = disp.workArea, b = disp.bounds;
  const x = corner.endsWith('l') ? b.x + M : b.x + b.width - W - M;
  const y = corner.startsWith('t') ? b.y + M : wa.y + wa.height - H - M;
  ov.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
  return corner;
}
/* stála kontrolka „hra sa nenahráva“ (svieti, kým je skrytá hra v popredí) */
let badgeOn = '', badgeObs = false;
async function setBadge(name, obsMode) {
  if (name === badgeOn && !!obsMode === badgeObs) return;
  badgeOn = name; badgeObs = !!obsMode;
  const s = store.get();
  if (s.overlay === false && name) return;
  if (!name && (!ov || ov.isDestroyed())) return;
  try {
    await ensureOverlay();
    if (badgeOn !== name) return;
    const corner = placeOverlay();
    await ov.webContents.executeJavaScript(`badge(${JSON.stringify(name ? { name, corner, accent: s.accent, obs: !!obsMode } : null)})`);
    if (name) { clearTimeout(ovKill); ov.showInactive(); ov.setAlwaysOnTop(true, 'screen-saver'); }
    else if (!ovHide) { ov.hide(); killOverlaySoon(); }
  } catch (e) { log.warn('kontrolka', e.message); }
}
/* zvuk klipnutia hrá overlay okno (neviditeľne), takže funguje aj keď je hlavné okno zatvorené */
async function playSound(name) {
  const s = store.get();
  if (!s.sounds) return;
  try {
    await ensureOverlay();
    clearTimeout(ovKill);
    await ov.webContents.executeJavaScript(`sound(${JSON.stringify(name === 'saved' ? s.clipSound || 'beep' : name)}, ${Number(s.soundVolume ?? 0.6)})`);
    if (!ov.isVisible()) killOverlaySoon();
  } catch (e) { log.warn('zvuk', e.message); }
}
async function showOverlay(d) {
  const s = store.get();
  if (s.overlay === false && !d.test) return;
  ovKind = d.kind || '';
  try {
    await ensureOverlay();
    const corner = placeOverlay();
    ov.showInactive();
    ov.setAlwaysOnTop(true, 'screen-saver');
    await ov.webContents.executeJavaScript(`play(${JSON.stringify({ ...d, corner, accent: s.accent, style: s.overlayStyle || 'eye' })})`);
    clearTimeout(ovHide);
    ovHide = setTimeout(() => { ovHide = null; if (badgeOn) return; if (ov && !ov.isDestroyed()) ov.hide(); killOverlaySoon(); }, (d.ms || 2700) + 500);
  } catch (e) { log.warn('overlay', e.message); }
}

/* upratovanie: keď knižnica prekročí limit, najstaršie klipy mimo priečinkov a mimo obľúbených idú do Koša */
let cleanT = null, cleaning = false;
function scheduleCleanup(ms = 5000) { clearTimeout(cleanT); cleanT = setTimeout(runCleanup, ms); }
async function runCleanup() {
  const gb = Number(store.get().cleanupGB) || 0;
  if (!gb || cleaning) return;
  cleaning = true;
  try {
    const all = listClips(), limit = gb * 1e9;
    let total = all.reduce((a, c) => a + c.size, 0);
    if (total <= limit) return;
    const cands = all.filter(c => !c.folder && !c.fav && Date.now() - c.mtime > 10 * 60e3).sort((a, b) => a.mtime - b.mtime);
    const gone = [];
    for (const c of cands) {
      if (total <= limit) break;
      try { if (conv) await conv.release(c.path); await shell.trashItem(c.path); store.setMeta(c.path, null); total -= c.size; gone.push(c); } catch (e) { log.warn('upratovanie', c.path, e.message); }
    }
    if (gone.length) {
      const freed = gone.reduce((a, c) => a + c.size, 0);
      log.info(`upratovanie: ${gone.length} klipov do Koša (${(freed / 1e9).toFixed(1)} GB)`);
      toast('info', 'Upratané', `${gone.length} ${gone.length === 1 ? 'starý klip išiel' : gone.length < 5 ? 'staré klipy išli' : 'starých klipov išlo'} do Koša (${(freed / 1e9).toFixed(1).replace('.', ',')} GB). Obľúbené a klipy v priečinkoch sa nemažú.`);
      pushState();
    }
  } finally { cleaning = false; }
}
/* zmeny v priečinku s klipmi (kopírovanie v Prieskumníkovi, mazanie…) */
let watcher = null, watchDir = '', watchT = null;
function watchClips() {
  const dir = store.get().clipsDir;
  if (dir === watchDir && watcher) return;
  try { watcher && watcher.close(); } catch (e) { }
  watcher = null; watchDir = dir;
  try {
    fs.mkdirSync(dir, { recursive: true });
    watcher = fs.watch(dir, { recursive: true }, (ev, f) => {
      if (f && (Partial.isPart(f) || (!/\.(mp4|mkv|mov)$/i.test(f) && path.extname(f)))) return;
      clearTimeout(watchT); watchT = setTimeout(() => { invalidateClips(); pushState(); }, 1200);
    });
    watcher.on('error', () => { });
  } catch (e) { log.warn('sledovanie priečinka', e.message); }
}
function announce(r, title) {
  scheduleCleanup();
  const body = `${path.basename(r.path)}`;
  send('event', { type: 'sound', name: 'saved' }); playSound('saved');
  const g = r.game ? Games.pretty(r.game, store.get().gameNames, engine.detectedMap) : '';
  if (badgeOn && !r.viaObs) { showOverlay({ kind: 'error', title: title + ', ale bez hry', sub: `${badgeOn} sa skryl, v klipe je plocha`, ms: 3500 }); }
  else showOverlay({ kind: title.startsWith('Nahrávka') ? 'recStop' : 'clip', title, game: g, sub: r.seconds ? (r.seconds >= 60 ? `${Math.floor(r.seconds / 60)}:${String(r.seconds % 60).padStart(2, '0')}` : `${r.seconds} s`) : '' });
  toast('ok', title, body, { path: r.path });
  if (wantNotify() && (!win || !win.isVisible() || !win.isFocused())) notify(title, body, () => showWindow(() => send('event', { type: 'open', path: r.path })));
  pushState();
}
/* oznámenie o uložení len keď nie je overlay (ten to už ukázal); chyby sa oznamujú vždy */
const wantNotify = () => { const s = store.get(); return s.notify && s.overlay === false; };
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON, silent: true });
  if (onClick) n.on('click', onClick);
  n.show();
}

function applySettings(before, now) {
  if (JSON.stringify(before.hotkeys) !== JSON.stringify(now.hotkeys) || before.hotkeysAdmin !== now.hotkeysAdmin || before.rawInput !== now.rawInput) { adminAsked = false; registerHotkeys(); }
  if (before.launchAtLogin !== now.launchAtLogin) setLogin(now.launchAtLogin);
  if (before.cleanupGB !== now.cleanupGB) scheduleCleanup(1500);
  engine.settings = now;
  if (before.bufferEnabled !== now.bufferEnabled) {
    if (now.bufferEnabled) engine.start(now); else if (!engine.recording) engine.stop();
  } else if (captureChanged(before, now)) {
    clearTimeout(restartT);
    restartT = setTimeout(async () => {
      const ok = await engine.restart(store.get());
      if (!ok) toast('info', 'Zmena sa prejaví po nahrávaní', 'Počas nahrávania nič nereštartujem.');
    }, 700);
  }
  if (before.appearance !== now.appearance) nativeTheme.themeSource = now.appearance === 'auto' ? 'system' : now.appearance;
}

async function runAction(type, p = {}) {
  // akcie menia súbory alebo metadáta → zoznam klipov načítaj nanovo (lacné, deje sa len na klik)
  // akcie, ktoré knižnicu nemenia, nesmú zahodiť jej cache (projSave chodí počas strihu každú chvíľu → zbytočné skenovanie)
  if (!['extractTracks', 'trackLevels', 'calibrateMic', 'updateCheck', 'libraryInfo', 'refreshDevices', 'testOverlay',
    'projList', 'projLoad', 'projSave', 'proxy', 'probe', 'playerList', 'vcodec', 'toH264', 'thumbStripGet', 'thumbStripMake', 'thumbStripSave', 'cancelExport', 'hdrCheck', 'detectBars'].includes(type)) invalidateClips();
  const s = store.get();
  switch (type) {
    case 'saveClip': saveClip(); return true;
    case 'toggleRecord': await toggleRecord(); return true;
    case 'setBuffer': { const before = { ...s }; const now = store.set({ bufferEnabled: !!p.on }); applySettings(before, now); pushState(); return true; }
    case 'restartEngine': engine.fails = 0; engine.error = ''; await engine.restart(store.get()); if (!engine.wanted) engine.start(store.get()); return true;
    case 'closeRecorder': {
      const r = RECORDERS.find(x => x.id === p.id); if (!r || r.soft) return false;
      // bez /F: program dostane normálnu žiadosť o zatvorenie (napr. OBS sa môže opýtať, či naozaj)
      await new Promise(res => execFile('taskkill.exe', r.exes.flatMap(e => ['/IM', e]), { windowsHide: true, timeout: 8000 }, () => res()));
      setTimeout(detectRecorders, 2500); setTimeout(detectRecorders, 7000);
      return true;
    }
    case 'ignoreRecorder': {
      const ign = new Set(store.get().ignoreRecorders || []); ign.add(String(p.id));
      store.set({ ignoreRecorders: [...ign] });
      otherRecorders = otherRecorders.filter(r => r.id !== p.id); pushState();
      return true;
    }
    case 'detectBars': { if (!p || !p.path || !fs.existsSync(p.path)) return null; return detectBars(FFMPEG, p.path); }
    case 'gameBarSettings': shell.openExternal('ms-settings:gaming-gamedvr'); setTimeout(detectRecorders, 20000); return true;
    case 'saveSettings': { const before = JSON.parse(JSON.stringify(s)); const now = store.set(p); applySettings(before, now); pushState(); return now; }
    case 'resetExclude': { const before = JSON.parse(JSON.stringify(s)); const now = store.set({ exclude: store.DEFAULT_EXCLUDE.slice() }); applySettings(before, now); pushState(); return now; }
    case 'refreshDevices': { const r = await refreshDevices(); pushState(); return r; }
    case 'detectEncoders': { const r = await engine.detectEncoders(); pushState(); return r; }
    case 'pickFolder': {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: s.clipsDir });
      if (r.canceled || !r.filePaths[0]) return null;
      store.set({ clipsDir: r.filePaths[0] }); pushState(); return r.filePaths[0];
    }
    case 'openFolder': { const d = folderDir(p.folder); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); return true; }
    case 'createFolder': {
      const d = folderDir(p.name);
      if (fs.existsSync(d)) throw new Error('Priečinok s týmto názvom už existuje');
      fs.mkdirSync(d, { recursive: true }); pushState(); return path.basename(d);
    }
    case 'renameFolder': {
      const a = folderDir(p.from), b = folderDir(p.to);
      if (a === b) return path.basename(b);
      if (fs.existsSync(b)) throw new Error('Priečinok s týmto názvom už existuje');
      const vids = fs.readdirSync(a).filter(f => VIDEO.test(f)).map(f => [path.join(a, f), path.join(b, f), fs.statSync(path.join(a, f)).mtimeMs]);
      for (const [x] of vids) await conv.release(x);
      fs.renameSync(a, b);
      for (const [x, y, mt] of vids) { const m = store.meta()[x]; store.setMeta(x, null); if (m) store.setMeta(y, m); try { fs.renameSync(thumbFile(x, mt), thumbFile(y, mt)); } catch (e) { } }
      conv.resume(); pushState(); return path.basename(b);
    }
    case 'deleteFolder': {
      // klipy sa vrátia do hlavného priečinka, nič sa nemaže
      const d = folderDir(p.name), root = folderDir('');
      let n = 0;
      for (const f of fs.readdirSync(d)) if (VIDEO.test(f)) { await conv.release(path.join(d, f)); moveClipFile(path.join(d, f), root); n++; }
      let removed = false;
      try { fs.rmdirSync(d); removed = true; } catch (e) { }
      conv.resume(); pushState(); return { moved: n, removed };
    }
    case 'calibrateMic': {
      // počkaj, kým sa posledné tlesknutia zapíšu do segmentov, potom porovnaj tiky (Systém) a tlesknutia (Mikrofón)
      await new Promise(r => setTimeout(r, 2200));
      const o = { interval: Number(p.interval) || 600, count: Number(p.count) || 8, clapFrom: Number(p.clapFrom) || 4, tickHz: Number(p.tickHz) || 1600 };
      const [sys, mic] = await engine.grabTracks(o.interval * o.count / 1000 + 4, ['system', 'mic']);
      const r = Calib.analyze(sys, mic, 48000, o);
      // nahrávka na kontrolu: vľavo Systém (údery), vpravo Mikrofón (tlesknutia)
      try {
        const n = Math.min(sys.length, mic.length), buf = Buffer.alloc(44 + n * 4);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
        buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(48000 * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
        for (let i = 0; i < n; i++) { buf.writeInt16LE(sys[i], 44 + i * 4); buf.writeInt16LE(mic[i], 46 + i * 4); }
        r.wav = path.join(USER, 'synchronizacia-posledna.wav'); fs.writeFileSync(r.wav, buf);
      } catch (e) { }
      log.info('synchronizácia mikrofónu', JSON.stringify({ ok: r.ok, offset: r.offset, spread: r.spread, offsets: r.offsets, reason: r.reason, micDb: r.micDb, claps: r.claps && r.claps.length }));
      return r;
    }
    case 'updateCheck': return U.check();
    case 'updateInstall': return U.install(prepareUpdate);
    case 'importClips': {
      // pretiahnuté videá z Prieskumníka: skopírujú sa do knižnice (originál ostane)
      const to = folderDir(p.folder || '');
      fs.mkdirSync(to, { recursive: true });
      const done = [], failed = [];
      for (const f of p.paths || []) {
        if (!VIDEO.test(f) || !fs.existsSync(f)) { failed.push(path.basename(f)); continue; }
        if (path.dirname(path.resolve(f)) === path.resolve(to)) continue;
        try { const out = uniquePath(to, path.basename(f)); done.push(await Partial.writeVia(out, async part => { await fs.promises.copyFile(f, part); const st = fs.statSync(f); fs.utimesSync(part, st.atime, st.mtime); })); }
        catch (e) { failed.push(path.basename(f)); log.warn('import', f, e.message); }
      }
      pushState(); return { imported: done, failed };
    }
    case 'libraryInfo': return { bytes: listClips().reduce((a, c) => a + c.size, 0) };
    case 'moveClips': {
      const to = folderDir(p.folder || '');
      const out = [], failed = [];
      for (const f of p.paths || []) { try { await conv.release(f); out.push(moveClipFile(f, to)); } catch (e) { failed.push(path.basename(f)); log.warn('presun', f, e.message); } }
      conv.resume(); pushState(); return { moved: out, failed };
    }
    case 'openLog': shell.openPath(LOGF); return true;
    case 'attention': if (win && !win.isDestroyed() && !win.isFocused()) { try { win.flashFrame(true); } catch (e) { } } return true;
    case 'openLogFolder': shell.showItemInFolder(LOGF); return true;
    case 'obsStatus': return await checkObs();
    case 'obsDownload': shell.openExternal('https://obsproject.com/download'); return true;
    case 'perfPing': getPerf().ping(); return true;
    case 'perfStop': if (perf) perf.stop(); return true;
    case 'reveal': shell.showItemInFolder(p.path); return true;
    case 'openExternal': shell.openPath(p.path); return true;
    case 'trash': await conv.release(p.path); await shell.trashItem(p.path); store.setMeta(p.path, null); pushState(); return true;
    case 'deleteClip': {
      // natrvalo (fs.unlink) alebo do Koša vo Windowse
      await conv.release(p.path);
      if (p.permanent) fs.unlinkSync(p.path); else await shell.trashItem(p.path);
      store.setMeta(p.path, null); pushState(); return true;
    }
    case 'extractTracks': {
      const dir = tracksDir(p.path);
      try { fs.utimesSync(dir, new Date(), new Date()); } catch (e) { } // naposledy použité (pre upratovanie)
      return extractTracks(FFMPEG, p.path, dir, { fast: !!p.fast });
    }
    case 'trackLevels': return trackLevels(FFMPEG, tracksDir(p.path));
    case 'hdrCheck': { try { return !!(await probe(FFMPEG, p.path)).hdr; } catch (e) { return false; } }
    case 'toSdr': {
      const base = p.path.replace(/\.[^.]+$/, '').replace(/ \(SDR(?: \d+)?\)$/, '');
      let out = `${base} (SDR).mp4`, k = 2;
      while (fs.existsSync(out)) out = `${base} (SDR ${k++}).mp4`;
      log.info('HDR → SDR: ' + p.path);
      const ctl = taskCtl();
      let r;
      try { out = await Partial.writeVia(out, async part => { r = await toSdr(FFMPEG, { file: p.path, out: part, ctl }, outEncoder(), f => send('event', { type: 'sdrProgress', value: f, path: p.path })); }); }
      finally { ctl.done(); }
      const m = store.meta()[p.path] || {};
      store.setMeta(out, { game: m.game, duration: m.duration });
      invalidateClips(); pushState();
      return { out, size: r.size };
    }
    case 'compress': {
      const info = await probe(FFMPEG, p.path);
      const targetMB = Math.max(1, Math.min(2000, Number(p.targetMB) || 20));
      const plan = Compress.plan({ duration: info.duration, width: info.width, height: info.height, fps: info.fps, targetMB, audio: p.audio !== false });
      if (!plan.ok) throw new Error(`Klip je na ${targetMB} MB pridlhý. Zmestí sa najviac ${Math.floor(plan.maxSeconds / 60)} min ${plan.maxSeconds % 60} s, skús ho najprv orezať.`);
      const base = p.path.replace(/\.[^.]+$/, '').replace(/ \(\d+ MB\)$/, '');
      let out = `${base} (${targetMB} MB).mp4`, k = 2;
      while (fs.existsSync(out)) out = `${base} (${targetMB} MB ${k++}).mp4`;
      const tmpDir = path.join(EDIT, 'pass-' + Date.now());
      const ctl = taskCtl();
      let r;
      try {
        out = await Partial.writeVia(out, async part => { r = await compressClip(FFMPEG, { file: p.path, out: part, targetMB, plan, tmpDir, ctl }, outEncoder(), f => send('event', { type: 'compressProgress', value: f, path: p.path })); });
      } finally { ctl.done(); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { } }
      const m = store.meta()[p.path] || {};
      store.setMeta(out, { game: m.game, duration: info.duration, kind: 'small' });
      if (p.copy && !r.over) await copyFileToClipboard(out);
      pushState();
      return { out, size: r.size, over: !!r.over, plan, copied: !!(p.copy && !r.over) };
    }
    case 'scanGames': return scanGames();
    case 'testOverlay': showOverlay({ kind: 'clip', title: 'Klip uložený', game: 'Ukážka', sub: '1:00', test: true }); return true;
    case 'copyFile':
      if (conv && conv.has(p.path)) { toast('info', 'Klip sa ešte prevádza', 'Skopíruje sa hneď, ako bude hotový.'); await conv.wait(p.path); }
      await copyFileToClipboard(p.path); return true;
    case 'vcodec': return vcodec(p.path);
    case 'toH264': {
      if (await vcodec(p.path) === 'h264') throw new Error('Toto video už je v H.264.');
      const base = p.path.replace(/\.[^.]+$/, ''); let out = `${base} (H.264).mp4`, k = 2;
      while (fs.existsSync(out)) out = `${base} (H.264 ${k++}).mp4`;
      conv.add(p.path, 'h264', { copy: true, out }); return true;
    }
    case 'setClipMeta': {
      // obľúbené a ručne priradená hra (game: '' = bez hry, null = podľa názvu súboru)
      const allowed = {};
      if ('fav' in p.patch) allowed.fav = !!p.patch.fav;
      if ('game' in p.patch) allowed.game = p.patch.game == null ? null : String(p.patch.game).trim().slice(0, 60) || '-'; // '-' = výslovne bez hry
      for (const f of p.paths || []) store.setMeta(f, allowed);
      pushState(); return true;
    }
    case 'deleteClips': {
      const failed = [];
      for (const f of p.paths || []) {
        // náhľad v okne môže mať súbor ešte chvíľu otvorený (EBUSY / EPERM) → pár pokusov s krátkou pauzou
        await conv.release(f);
        let err = null;
        for (let k = 0; k < 4; k++) {
          try { if (p.permanent) fs.unlinkSync(f); else await shell.trashItem(f); store.setMeta(f, null); err = null; break; }
          catch (e) { err = e; if (!/EBUSY|EPERM|being used|používa/i.test(String(e.message))) break; await new Promise(r => setTimeout(r, 400 * (k + 1))); }
        }
        if (err) { failed.push(path.basename(f)); log.warn('mazanie', f, err.message); }
      }
      pushState();
      if (failed.length) throw new Error(`Nepodarilo sa: ${failed.join(', ')}`);
      return true;
    }
    case 'exportSequence': {
      const first = p.segments[0].file;
      const multi = new Set(p.segments.map(x => x.file)).size > 1;
      const inLib = path.dirname(first).startsWith(store.get().clipsDir);
      const base = path.join(inLib ? path.dirname(first) : store.get().clipsDir, path.basename(first).replace(/\.[^.]+$/, ''));
      const tag = multi ? 'strih' : 'upravené';
      let out = `${base} (${tag}).mp4`, k = 2;
      while (fs.existsSync(out)) out = `${base} (${tag} ${k++}).mp4`;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = path.join(EDIT, 'ov-' + Date.now());
      fs.mkdirSync(tmp, { recursive: true });
      const overlays = (p.overlays || []).map((o, i) => {
        const f = path.join(tmp, `o${i}.png`);
        fs.writeFileSync(f, Buffer.from(String(o.png).replace(/^data:image\/png;base64,/, ''), 'base64'));
        // poloha a animácie musia ísť ďalej (inak by sa orezaný obrázok vložil do ľavého horného rohu)
        return { png: f, start: Number(o.start), end: Number(o.end), cx: o.cx == null ? null : Number(o.cx), cy: o.cy == null ? null : Number(o.cy), animIn: o.animIn || 'none', animOut: o.animOut || 'none' };
      });
      const target = Number(p.targetMB) || 0;
      if (target) { const b0 = out.replace(/\)\.mp4$/, ` ${target} MB).mp4`); out = b0; let kk = 2; while (fs.existsSync(out)) out = b0.replace(/\)\.mp4$/, ` ${kk++}).mp4`); }
      const enc = outEncoder();
      const ctl = exportCtl();
      const t0 = Date.now(), dst = out;
      out = Partial.partOf(dst); // v knižnici sa ukáže až hotové video
      try {
        const prog = f => send('event', { type: 'exportProgress', value: target ? f * 0.55 : f });
        const OD = p.segments.reduce((a, x) => a + Math.max(0, x.out - x.in) / Math.max(0.25, Math.min(4, Number(x.speed) || 1)), 0);
        if (!target) await exportSequence(FFMPEG, { ...p, out, overlays }, enc, prog, ctl);
        else if (!(await sizePass({ OD, W: p.cropW || p.W, H: p.H, fps: p.fps, audio: (p.tracks || []).length > 0 }, out, tmp, target, enc, ctl, (one, extra, encFn, pr) =>
          exportSequence(FFMPEG, { ...p, out: one, overlays, keepTracks: false, ...extra }, enc, pr, ctl, { encArgs: encFn, fixedEnc: true })))) {
          // procesor (x264) alebo HW pokus zlyhal: najprv strih vo vysokej kvalite, potom zmenšenie na cieľovú veľkosť
          const mid = path.join(tmp, 'strih.mp4');
          await exportSequence(FFMPEG, { ...p, out: mid, overlays }, enc, prog, ctl);
          const info = await probe(FFMPEG, mid);
          const plan = Compress.plan({ duration: info.duration, width: info.width, height: info.height, fps: info.fps, targetMB: target });
          if (!plan.ok) throw new Error(`Strih je na ${target} MB pridlhý (max ${Math.floor(plan.maxSeconds / 60)} min ${plan.maxSeconds % 60} s). Ulož ho v pôvodnej kvalite alebo skráť.`);
          await compressClip(FFMPEG, { file: mid, out, targetMB: target, plan, tmpDir: path.join(tmp, 'pass'), ctl }, enc, f => send('event', { type: 'exportProgress', value: 0.55 + f * 0.45 }));
        }
        out = await Partial.finish(out, dst);
        log.info(`Simple editor: uložené za ${((Date.now() - t0) / 1000).toFixed(1)} s (${(OD).toFixed(1)} s videa, ${enc.name}${target ? `, ${target} MB` : ''})`);
      } catch (e) {
        try { fs.unlinkSync(out); } catch (x) { }
        if (ctl.cancelled) { const c = new Error('Uloženie bolo zrušené'); c.cancelled = true; throw c; }
        throw e;
      } finally { ctl.done(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
      const m = store.meta()[first] || {};
      store.setMeta(out, { game: m.game, duration: p.segments.reduce((a, x) => a + (x.out - x.in) / (Number(x.speed) || 1), 0), kind: multi ? 'cut' : 'edit' });
      pushState(); return out;
    }
    case 'proxy': return proxies.get(p.path);
    /* pás náhľadov časovej osi (JPEG, n políčok vedľa seba) — pri ďalšom otvorení projektu je hneď */
    case 'thumbStripGet': {
      try {
        const k = stripKey(p.path), f = path.join(STRIPS, k + '.jpg');
        const m = JSON.parse(fs.readFileSync(path.join(STRIPS, k + '.json'), 'utf8'));
        if (!fs.existsSync(f)) return null;
        return { file: f, n: m.n, tw: m.tw, th: m.th };
      } catch (e) { return null; }
    }
    case 'thumbStripMake': return Strip.make(FFMPEG, p.path, Number(p.duration) || 0, STRIPS, stripKey(p.path));
    case 'thumbStripSave': {
      const k = stripKey(p.path);
      fs.mkdirSync(STRIPS, { recursive: true });
      fs.writeFileSync(path.join(STRIPS, k + '.jpg'), Buffer.from(String(p.jpg).replace(/^data:image\/jpeg;base64,/, ''), 'base64'));
      fs.writeFileSync(path.join(STRIPS, k + '.json'), JSON.stringify({ n: Number(p.n) || 0, tw: Number(p.tw) || 0, th: Number(p.th) || 0 }));
      return true;
    }
    case 'cancelExport': {
      if (!curExport) return false;
      curExport.cancel(); log.info('Export zrušený používateľom');
      return true;
    }
    /* ---------- projekty advanced editora (JSON v AppData\Roaming\LookAtThis\projects) ---------- */
    case 'projList': {
      fs.mkdirSync(PROJ, { recursive: true });
      const out = [];
      for (const f of fs.readdirSync(PROJ)) {
        if (!/^[a-z0-9]+\.json$/i.test(f)) continue;
        try {
          const d = JSON.parse(fs.readFileSync(path.join(PROJ, f), 'utf8'));
          const items = d.items || [];
          const firstV = items.filter(i => i.kind === 'video').sort((a, b) => a.start - b.start)[0];
          out.push({ id: f.replace(/\.json$/, ''), name: d.name || 'Montáž', fmt: d.fmt || '16:9', updated: d.at || fs.statSync(path.join(PROJ, f)).mtimeMs,
            duration: Math.max(0, ...items.map(i => i.kind === 'text' ? i.end : i.start + (i.out - i.in) / (i.speed || 1))), clips: new Set(items.filter(i => i.kind === 'video').map(i => i.src)).size, first: firstV ? firstV.src : null });
        } catch (e) { }
      }
      return out.sort((a, b) => b.updated - a.updated);
    }
    case 'projLoad': return JSON.parse(fs.readFileSync(projFile(p.id), 'utf8'));
    case 'projSave': {
      fs.mkdirSync(PROJ, { recursive: true });
      const f = projFile(p.id);
      fs.writeFileSync(f + '.tmp', JSON.stringify(p.data)); fs.renameSync(f + '.tmp', f);
      return true;
    }
    case 'projDelete': { try { fs.unlinkSync(projFile(p.id)); } catch (e) { } return true; }
    case 'projRename': { const f = projFile(p.id); const d = JSON.parse(fs.readFileSync(f, 'utf8')); d.name = String(p.name || '').trim().slice(0, 80) || d.name; fs.writeFileSync(f, JSON.stringify(d)); return true; }
    case 'projDuplicate': {
      const d = JSON.parse(fs.readFileSync(projFile(p.id), 'utf8'));
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      d.name = (d.name || 'Montáž') + ' (kópia)'; d.at = Date.now();
      fs.writeFileSync(projFile(id), JSON.stringify(d)); return id;
    }
    case 'pickFiles': {
      // výber súborov pre advanced editor (hudba, klipy mimo knižnice)
      const filters = p.kind === 'audio' ? [{ name: 'Zvuk', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'] }]
        : p.kind === 'image' ? [{ name: 'Obrázok', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
        : [{ name: 'Video', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi'] }];
      const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters });
      return r.canceled ? [] : r.filePaths;
    }
    case 'exportProject': {
      // advanced editor: časová os → nové video v knižnici
      const name = String(p.name || 'Montáž').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 80) || 'Montáž';
      const dir = store.get().clipsDir;
      fs.mkdirSync(dir, { recursive: true });
      const target = Number(p.targetMB) || 0;
      const base = path.join(dir, name + (target ? ` (${target} MB)` : ''));
      let out = base + '.mp4', k = 2;
      while (fs.existsSync(out)) out = `${base} (${k++}).mp4`;
      const tmp = path.join(EDIT, 'px-' + Date.now());
      fs.mkdirSync(tmp, { recursive: true });
      const overlays = prepOverlays(p.overlays, tmp); // aj s keyframami textu (poloha, veľkosť, otočenie)
      // farebná matica každého klipu (zo značky v súbore), aby ho export správne previedol do BT.709
      const mcache = new Map();
      for (const v of p.video || []) {
        if (v.image) continue;
        if (!mcache.has(v.file)) { let m = null; try { m = (await probe(FFMPEG, v.file)).matrix || null; } catch (e) { } mcache.set(v.file, m); }
        v.matrix = mcache.get(v.file);
      }
      const enc = outEncoder();
      const ctl = exportCtl();
      const tExp = Date.now(), dst = out;
      out = Partial.partOf(dst); // v knižnici sa ukáže až hotové video
      try {
        const prog = f => send('event', { type: 'exportProgress', value: target ? f * 0.55 : f });
        if (!target) await exportProject(FFMPEG, { ...p, out, overlays }, enc, videoEncArgs, prog, ctl);
        else if (!(await exportToSize(p, overlays, out, tmp, target, enc, ctl))) {
          // procesor (x264) alebo HW pokus zlyhal: po starom — plná kvalita, potom kompresia
          const mid = path.join(tmp, 'montaz.mp4');
          await exportProject(FFMPEG, { ...p, out: mid, overlays, keepTracks: false }, enc, videoEncArgs, prog, ctl);
          const info = await probe(FFMPEG, mid);
          const plan = Compress.plan({ duration: info.duration, width: info.width, height: info.height, fps: info.fps, targetMB: target });
          if (!plan.ok) throw new Error(`Video je na ${target} MB pridlhé (max ${Math.floor(plan.maxSeconds / 60)} min ${plan.maxSeconds % 60} s). Exportuj v pôvodnej kvalite alebo ho skráť.`);
          await compressClip(FFMPEG, { file: mid, out, targetMB: target, plan, tmpDir: path.join(tmp, 'pass'), ctl }, enc, f => send('event', { type: 'exportProgress', value: 0.55 + f * 0.45 }));
        }
        out = await Partial.finish(out, dst);
        log.info(`Advanced editor: export za ${((Date.now() - tExp) / 1000).toFixed(1)} s (${Math.max(0, (Number(p.duration) || 0) - (Number(p.from) || 0)).toFixed(1)} s videa, ${enc.name}${target ? `, ${target} MB` : ''})`);
      } catch (e) {
        // zrušené alebo zlyhané: nedokončený súbor v knižnici nenechávaj
        try { fs.unlinkSync(out); } catch (x) { }
        if (ctl.cancelled) { const c = new Error('Export bol zrušený'); c.cancelled = true; throw c; }
        throw e;
      } finally { ctl.done(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
      const first = (p.video || [])[0];
      const m = first ? (store.meta()[first.file] || {}) : {};
      store.setMeta(out, { game: m.game, duration: Math.max(0, (Number(p.duration) || 0) - (Number(p.from) || 0)), kind: 'edit' });
      pushState(); return out;
    }
    case 'rename': {
      const name = String(p.name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
      if (!name) throw new Error('Prázdny názov');
      const to = path.join(path.dirname(p.path), name + path.extname(p.path));
      if (to !== p.path && fs.existsSync(to)) throw new Error('Súbor s týmto názvom už existuje');
      await renameRetry(p.path, to);
      const m = store.meta()[p.path]; store.setMeta(p.path, null); if (m) store.setMeta(to, m);
      playerRenamed(p.path, to); conv.resume();
      pushState(); return to;
    }
    case 'trim': {
      const base = p.path.replace(/\.[^.]+$/, '');
      let out = `${base} (orez).mp4`, k = 2;
      while (fs.existsSync(out)) out = `${base} (orez ${k++}).mp4`;
      out = await Partial.writeVia(out, part => trim(FFMPEG, p.path, Number(p.a), Number(p.b), part, outEncoder()));
      const m = store.meta()[p.path] || {};
      store.setMeta(out, { game: m.game, duration: Number(p.b) - Number(p.a), kind: 'trim' });
      if (p.replace) { await conv.release(p.path); await shell.trashItem(p.path); store.setMeta(p.path, null); fs.renameSync(out, p.path); store.setMeta(p.path, store.meta()[out]); store.setMeta(out, null); out = p.path; }
      pushState(); return out;
    }
    case 'probe': return probe(FFMPEG, p.path);
    case 'playerList': return playerList();
    case 'playerAdd': { const r = playerAdd(p.paths); return { ...r, list: playerList() }; }
    case 'playerRemove': { store.set({ playerSources: (store.get().playerSources || []).filter(x => !samePath(x.path, p.path)) }); return playerList(); }
    case 'playerPick': {
      const folder = p.kind === 'folder';
      const r = await dialog.showOpenDialog(win, folder
        ? { title: 'Pridať priečinok s videami', properties: ['openDirectory', 'multiSelections'] }
        : { title: 'Otvoriť video', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videá', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm'] }] });
      if (r.canceled || !r.filePaths.length) return null;
      return { ...playerAdd(r.filePaths), list: playerList() };
    }
    case 'win': {
      if (p.do === 'min') win.minimize();
      else if (p.do === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
      else if (p.do === 'close') win.close();
      return true;
    }
    case 'quit': quitting = true; app.quit(); return true;
    default: throw new Error('Neznáma akcia: ' + type);
  }
}

/* súbor do schránky ako „skopírovaný súbor“ (rovnako ako Ctrl+C v Prieskumníkovi) → v Discorde stačí Ctrl+V */
function copyFileToClipboard(file) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Len vo Windowse'));
    const cmd = `Set-Clipboard -LiteralPath '${String(file).replace(/'/g, "''")}'`;
    const enc = Buffer.from(cmd, 'utf16le').toString('base64');
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', enc], { windowsHide: true });
    let err = '';
    ps.stderr.on('data', d => { err += d; });
    ps.on('error', e => reject(e));
    ps.on('close', code => (code === 0 ? resolve() : reject(new Error(err.trim() || 'Kopírovanie zlyhalo'))));
  });
}

/* ---------- skratky ---------- */
const VK_NAMES = { space: 32, enter: 13, return: 13, tab: 9, escape: 27, esc: 27, backspace: 8, delete: 46, insert: 45, home: 36, end: 35, pageup: 33, pagedown: 34, up: 38, down: 40, left: 37, right: 39, plus: 187, ';': 186, '=': 187, ',': 188, '-': 189, '.': 190, '/': 191, '`': 192, '[': 219, '\\': 220, ']': 221, "'": 222, numadd: 107, numsub: 109, nummult: 106, numdiv: 111, numdec: 110 };
function accelToVk(acc) {
  let mask = 0, vk = 0;
  for (const raw of String(acc).split('+')) {
    const k = raw.trim().toLowerCase();
    if (!k) continue;
    if (['ctrl', 'control', 'commandorcontrol', 'cmdorctrl', 'command', 'cmd'].includes(k)) mask |= 1;
    else if (['alt', 'option', 'altgr'].includes(k)) mask |= 2;
    else if (k === 'shift') mask |= 4;
    else if (['super', 'meta', 'win'].includes(k)) mask |= 8;
    else if (/^f([1-9]|1\d|2[0-4])$/.test(k)) vk = 111 + Number(k.slice(1));
    else if (/^[a-z]$/.test(k)) vk = k.toUpperCase().charCodeAt(0);
    else if (/^[0-9]$/.test(k)) vk = k.charCodeAt(0);
    else if (/^num[0-9]$/.test(k)) vk = 96 + Number(k[3]);
    else if (VK_NAMES[k]) vk = VK_NAMES[k];
  }
  return vk ? { mask, vk } : null;
}

/* skratky: hlavne si ich sleduje fxkeys.exe (funguje aj nad hrou bežiacou ako správca),
   globalShortcut ostáva ako záloha; spoločný zámok zabráni dvojitému spusteniu */
let keysProc = null, lastFire = {};
/* značky: časy (ms), keď si stlačil skratku značky; pri uložení klipu/nahrávky sa prepočítajú na čas vo videu */
let marks = [];
function addMark() {
  const now = Date.now();
  marks = marks.filter(t => now - t < 3 * 3600e3 || (engine.recording && t >= engine.recording.since));
  marks.push(now);
  playSound('tick');
  showOverlay({ kind: 'mark', title: 'Značka', sub: engine.recording ? 'v nahrávke ' + fmtSecs((now - engine.recording.since) / 1000) : 'nájdeš ju v editore', ms: 1100 });
}
function fmtSecs(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function marksIn(from, to) { return marks.filter(t => t >= from && t <= to).map(t => +((t - from) / 1000).toFixed(2)); }
function fireHotkey(id) {
  const now = Date.now();
  if (now - (lastFire[id] || 0) < 700) return;
  lastFire[id] = now;
  log.info('skratka ' + id);
  if (id === 'clip') saveClip();
  else if (id === 'record') toggleRecord();
  else if (id === 'short') saveClip(store.get().shortSeconds || 15);
  else if (id === 'mark') addMark();
}
/* skratky so zvýšenými právami: hry s anti-cheatom (LoL/Vanguard, Valorant…) bežia ako správca a Windows
   bežnej appke ich klávesy nepustí. fxkeys sa vtedy spustí ako správca (raz sa opýta UAC) a hlási cez rúru. */
const KEYS_PIPE = `\\\\.\\pipe\\lookatthis-keys-${process.pid}`;
let adminSrv = null, adminSock = null, adminCfg = '', adminAsked = false;
function syncAdminKeys(args) {
  adminCfg = 'cfg ' + args.join(' ') + '\n';
  const want = process.platform === 'win32' && store.get().hotkeysAdmin && args.length && fs.existsSync(FXKEYS);
  if (!want) { stopAdminKeys(); return; }
  if (adminSock) { try { adminSock.write(adminCfg); } catch (e) { } return; }
  if (adminSrv) return; // čaká sa na pripojenie
  adminSrv = net.createServer(sock => {
    if (adminSock) { sock.destroy(); return; }
    adminSock = sock;
    sock.setEncoding('utf8');
    sock.write(adminCfg);
    let buf = '';
    sock.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!l || l === '.') continue;
        if (l.startsWith('ready')) { log.info('fxkeys (správca) ' + l); continue; }
        fireHotkey(l);
      }
    });
    const gone = () => { if (adminSock === sock) adminSock = null; };
    sock.on('close', gone); sock.on('error', gone);
  });
  adminSrv.on('error', e => log.warn('fxkeys rúra', e.message));
  adminSrv.listen(KEYS_PIPE, () => {
    const q = x => "'" + String(x).replace(/'/g, "''") + "'";
    const cmd = `Start-Process -FilePath ${q(FXKEYS)} -ArgumentList ${q('--pipe')},${q(KEYS_PIPE)} -Verb RunAs -WindowStyle Hidden`;
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
    let err = '';
    ps.stderr.on('data', d => { err += d; });
    ps.on('close', code => {
      if (code !== 0) {
        log.warn('fxkeys správca odmietnutý', err.trim().slice(0, 200));
        if (!adminAsked) toast('warn', 'Skratky bez práv správcu', 'Bez povolenia nemusia skratky fungovať v hrách s anti-cheatom (LoL, Valorant). Skús znova v Nastaveniach.');
        stopAdminKeys();
      }
      adminAsked = true;
    });
  });
}
function stopAdminKeys() {
  if (adminSock) { try { adminSock.end('quit\n'); } catch (e) { } adminSock = null; }
  if (adminSrv) { try { adminSrv.close(); } catch (e) { } adminSrv = null; }
}
function stopKeys() { if (keysProc) { try { keysProc.stdin.end(); keysProc.kill(); } catch (e) { } keysProc = null; } }
function registerHotkeys() {
  globalShortcut.unregisterAll();
  stopKeys();
  hotkeyErrors = [];
  const hk = store.get().hotkeys;
  const args = [];
  for (const id of ['clip', 'record', 'short', 'mark']) {
    const key = hk[id];
    if (!key) continue;
    try { if (!globalShortcut.register(key, () => fireHotkey(id))) hotkeyErrors.push(id); } catch (e) { hotkeyErrors.push(id); }
    const v = accelToVk(key);
    if (v) args.push(`${id}:${v.mask}:${v.vk}`);
  }
  syncAdminKeys(args);
  if (process.platform === 'win32' && !fs.existsSync(FXKEYS)) log.warn('chýba fxkeys.exe: ' + FXKEYS);
  if (process.platform === 'win32' && fs.existsSync(FXKEYS)) {
    try {
      const p = spawn(FXKEYS, ['--fg', ...(store.get().rawInput === false ? ['--noraw'] : []), ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      keysProc = p;
      let buf = '';
      p.stdout.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; if (l.startsWith('ready')) { log.info('fxkeys ' + l); continue; } if (l.startsWith('fg ')) { try { onForeground(JSON.parse(l.slice(3))); } catch (e) { } continue; } fireHotkey(l); }
      });
      p.on('error', e => log.warn('fxkeys', e.message));
      p.on('exit', () => { if (keysProc === p) keysProc = null; });
    } catch (e) { log.warn('fxkeys', e.message); }
  }
  // ak sa skratku nepodarilo zaregistrovať cez Windows, ale sleduje ju fxkeys, nie je to chyba
  if (keysProc) hotkeyErrors = [];
  if (hotkeyErrors.length) log.warn('skratky obsadené', hotkeyErrors);
}

/* premenovanie ClipIt → LookAtThis: prenes nastavenia, zoznam klipov, hry a náhľady zo starého priečinka */
function migrateFromClipIt() {
  const old = path.join(app.getPath('appData'), 'ClipIt');
  if (!fs.existsSync(old) || fs.existsSync(path.join(USER, 'settings.json'))) return false;
  try {
    fs.mkdirSync(USER, { recursive: true });
    for (const n of ['settings.json', 'clips.json', 'games.json', 'thumbs', 'gameicons']) {
      const src = path.join(old, n);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(USER, n), { recursive: true });
    }
    // cesty k ikonkám hier ukazujú do starého priečinka
    const gf = path.join(USER, 'games.json');
    if (fs.existsSync(gf)) fs.writeFileSync(gf, fs.readFileSync(gf, 'utf8').split(JSON.stringify(old).slice(1, -1)).join(JSON.stringify(USER).slice(1, -1)));
    log.info('nastavenia prenesené z ClipIt');
    return true;
  } catch (e) { log.warn('prenos z ClipIt', e.message); return false; }
}
/* starý záznam „ClipIt“ v štarte Windowsu by spúšťal druhú appku → zruš ho */
function removeOldLogin() {
  try {
    const base = app.isPackaged ? {} : { path: process.execPath, args: [ROOT, '--hidden'] };
    app.setLoginItemSettings({ ...base, openAtLogin: false, name: 'sk.shapefx.clipit' });
    app.setLoginItemSettings({ ...base, openAtLogin: false, name: 'ClipIt' });
  } catch (e) { }
}

function setLogin(on) {
  try {
    // keď je nainštalovaná verzia, štart s Windowsom patrí jej; Spustit.bat ho neprepisuje
    if (!app.isPackaged) {
      const items = (app.getLoginItemSettings().launchItems || []);
      if (items.some(i => /LookAtThis\.exe$/i.test(i.path || ''))) return;
    }
    const opts = app.isPackaged
      ? { openAtLogin: !!on, args: ['--hidden'] }
      : { openAtLogin: !!on, path: process.execPath, args: [ROOT, '--hidden'] };
    app.setLoginItemSettings(opts);
  } catch (e) { log.warn('štart s Windowsom', e.message); }
}

/* ---------- okno a lišta ---------- */
function bg() {
  const a = store.get().appearance;
  const dark = a === 'dark' || (a !== 'light' && nativeTheme.shouldUseDarkColors);
  return dark ? '#252527' : '#ebebed';
}
function createWindow(show) {
  win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 900, minHeight: 600,
    backgroundColor: bg(), title: 'LookAtThis', icon: ICON, show, frame: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: true }
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  const maxState = () => send('event', { type: 'maximized', value: win.isMaximized() });
  win.on('maximize', maxState); win.on('unmaximize', maxState);
  win.on('show', () => { pushState(); refreshDevices().then(pushState); if (!obsInst.installed) checkObs(); });
  win.on('hide', () => { if (perf) perf.stop(); });
  win.on('minimize', () => { if (perf) perf.stop(); });
  win.on('focus', () => { if (otherRecorders.length) detectRecorders(); });
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    // „Zavrieť do lišty“ vypnuté: krížik appku naozaj ukončí (predtým sa zavrelo len okno a appka bežala ďalej)
    if (!store.get().closeToTray) { app.quit(); return; }
    win.hide();
    // skryté okno o minútu úplne zavri: na pozadí ostane len malý hlavný proces (ušetrí ~100 MB RAM)
    clearTimeout(winKill);
    const kill = () => {
      if (!win || win.isDestroyed() || win.isVisible()) return;
      // otvorený editor (neuložený strih) nezahadzuj, skús neskôr
      win.webContents.executeJavaScript("typeof Player !== 'undefined' && Player.busy ? Player.busy() : false")
        .then(busy => { if (busy) winKill = setTimeout(kill, 60000); else if (win && !win.isDestroyed() && !win.isVisible()) { win.destroy(); win = null; } })
        .catch(() => { });
    };
    winKill = setTimeout(kill, 60000);
  });
  win.on('closed', () => { win = null; });
}
let winKill = null;
/* after() sa zavolá, keď je okno pripravené (pri novom okne až po načítaní) */
function showWindow(after) {
  clearTimeout(winKill);
  const fresh = !win || win.isDestroyed();
  if (fresh) createWindow(true);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  // z lišty/menu príde ako argument udalosť, nie funkcia → tú ignoruj
  if (typeof after === 'function') { if (fresh) win.webContents.once('did-finish-load', () => setTimeout(after, 250)); else after(); }
}
function refreshTray() {
  if (!tray) return;
  const s = store.get(), st = engine.status();
  const rec = !!st.recording;
  try { tray.setImage(nativeImage.createFromPath(rec ? TRAY_REC : TRAY)); } catch (e) { }
  const what = rec ? 'nahrávam' : st.state === 'on' ? `buffer ${s.bufferSeconds} s` : st.state === 'starting' ? 'štartujem' : st.state === 'waiting' ? 'čaká na obrazovku' : st.state === 'error' ? 'chyba' : 'vypnuté';
  tray.setToolTip(`LookAtThis · ${what}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Otvoriť LookAtThis', click: () => showWindow() },
    { type: 'separator' },
    { label: `Uložiť klip (${s.hotkeys.clip})`, enabled: engine.canSave(), click: () => saveClip() },
    { label: rec ? `Zastaviť nahrávanie (${s.hotkeys.record})` : `Nahrávať (${s.hotkeys.record})`, click: toggleRecord },
    { label: 'Replay buffer', type: 'checkbox', checked: s.bufferEnabled, click: m => runAction('setBuffer', { on: m.checked }) },
    { type: 'separator' },
    { label: 'Otvoriť priečinok s klipmi', click: () => runAction('openFolder') },
    { type: 'separator' },
    ...(U.status().status === 'ready' ? [{ label: `Reštartovať a aktualizovať na ${U.status().version}`, click: () => U.install(prepareUpdate) }, { type: 'separator' }] : []),
    { label: 'Ukončiť', click: () => { quitting = true; app.quit(); } }
  ]));
}

/* ---------- štart ---------- */
app.on('second-instance', () => showWindow());

app.whenReady().then(async () => {
  const migrated = migrateFromClipIt();
  store = Store.create(USER, app.getPath('videos'), log);
  // zoznam klipov (hviezdičky) sa stratil: upratovanie by nevedelo, čo je obľúbené → radšej ho vypni
  if (store.metaLost && Number(store.get().cleanupGB)) {
    store.set({ cleanupGB: 0 });
    notify('LookAtThis: upratovanie je vypnuté', 'Zoznam obľúbených klipov sa poškodil. Označ si ich znova a potom upratovanie zapni v Nastaveniach.');
  }
  // vyčisti zoznam skrývajúcich sa hier od appiek, ktoré hrami nie sú (staršie verzie tam pridali napr. claude.exe a OBS potom bežalo stále)
  { const hg = store.get().hidingGames || [], ok = hg.filter(e => isGameExe(String(e).toLowerCase()));
    if (ok.length !== hg.length) { log.info('OBS most: zo zoznamu skrývajúcich sa hier odstránené ' + hg.filter(e => !ok.includes(e)).join(', ')); store.set({ hidingGames: ok }); } }
  { const sm = store.setMeta.bind(store); store.setMeta = (a, b) => { invalidateClips(); return sm(a, b); }; }
  if (migrated || !store.get().oldLoginRemoved) { removeOldLogin(); store.set({ oldLoginRemoved: true }); }
  // nový predvolený zvuk klipnutia: kto mal pôvodnú klapku, dostane raz pípnutie (v Nastaveniach si ho vie zmeniť späť)
  if (!store.get().beepDefault) store.set({ beepDefault: true, ...(store.get().clipSound === 'clap' ? { clipSound: 'beep' } : {}) });
  const s = store.get();
  nativeTheme.themeSource = s.appearance === 'auto' ? 'system' : s.appearance;
  engine = new Engine({ ffmpeg: FFMPEG, fxaudio: FXAUDIO, tmpRoot: TMP, recRoot: path.join(USER, 'recording'), log });
  obs = new Obs({ log });
  checkObs();
  conv = makeConverter(); setTimeout(() => conv.resume(), 15000);
  proxies = new Proxies({ ffmpeg: FFMPEG, dir: path.join(CACHE, 'proxy'), log, pickFam: () => outEncoder().fam });
  setInterval(() => obsWatch().catch(() => {}), 5000);
  // skutočné rozlíšenie monitora v pixeloch (enkodéry majú strop šírky, napr. H.264 do 4096 px)
  engine.monitorPx = idx => { try { return monitors().find(m => m.idx === (Number(idx) || 0)) || null; } catch (e) { return null; } };
  applyInstalled();
  wrapDetect();
  loadEncCache();
  updateWeak();
  readSystem().then(pushState);
  fs.mkdirSync(TMP, { recursive: true });
  engine.removeOld();
  // nahrávka rozbehnutá pri páde appky / vypnutí PC: z bezpečnej kópie sa poskladá a dá do knižnice
  engine.settings = engine.settings || s;
  engine.recoverRecordings(s.clipsDir).then(list => {
    for (const r of list) store.setMeta(r.path, { kind: 'rec', duration: r.seconds, ...(r.game ? { game: r.game } : {}) });
    for (const r of list) convertSaved(r.path);
    if (list.length) { invalidateClips(); pushState(); toast('ok', list.length > 1 ? 'Obnovené nahrávky' : 'Nahrávka obnovená', 'Appka sa počas nahrávania zavrela. Nahrávku som poskladal a je v knižnici.'); }
  }).catch(e => log.warn('obnova nahrávok', e.message));
  try { fs.rmSync(EDIT, { recursive: true, force: true }); } catch (e) { }
  // cache editorov ostáva, len sa udrží pod limitom (stopy ~3 GB, proxy si stráži sám ~6 GB)
  setTimeout(() => {
    pruneDir(path.join(CACHE, 'tracks'), 3e9); proxies.prune();
    // nedokončené videá po páde appky (len tie spred tohto spustenia)
    const n = Partial.sweep([s.clipsDir, ...listFolders().map(f => path.join(s.clipsDir, f))], APP_START);
    if (n) log.info(`upratané nedokončené videá: ${n}`);
  }, 20000);
  setInterval(checkDisk, 20000);
  engine.on('state', () => { updateAwake(); pushState(); });
  engine.on('track', t => {
    const cur = store.get();
    const tr = cur.tracks.find(x => x.id === t.id);
    if (!tr) return;
    // zariadenie dostalo nové ID (ovládač, virtuálny mixér…): našli sme ho podľa mena → uložíme nové ID, nabudúce sedí hneď
    if (t.status === 'bound' && tr.kind === 'device' && t.deviceId && t.how === 'name' && t.deviceId !== tr.deviceId) {
      log.info(`stopa ${t.id}: nové ID pre ${t.name}`);
      store.set({ tracks: cur.tracks.map(x => x.id === t.id ? { ...x, deviceId: t.deviceId } : x) });
      toast('info', `${tr.name}: zariadenie sa zmenilo`, `Našiel som „${t.name}“ podľa mena a zapamätal si ho.`);
    }
    if (t.status === 'bound' && tr.kind === 'device' && t.how === 'default' && (tr.deviceId || tr.deviceName)) {
      toast('warn', `${tr.name}: zvolené zariadenie chýba`, `Používam predvolené („${t.name}“), kým sa „${tr.deviceName || '?'}“ nevráti.`);
    }
    pushState();
  });
  for (const ev of ['unlock-screen', 'resume', 'user-did-become-active']) powerMonitor.on(ev, () => engine.wake());
  // po spánku sa hodiny obrazu a zvuku rozídu o celý čas spánku → buffer začni nanovo (inak v ňom ostane diera a nesúvislý zvuk)
  powerMonitor.on('resume', () => engine.afterResume());
  engine.on('stall', () => toast('warn', 'Obraz sa zasekol', 'Snímanie obrazovky na chvíľu prestalo (hra asi zmenila režim zobrazenia). Buffer beží ďalej, klip aj nahrávka si vezmú aj to, čo bolo pred tým.'));
  // výpadok oznám raz, nie pri každom pokuse; keď sa buffer rozbehne, daj vedieť tiež
  let bufDown = false;
  engine.on('state', st => {
    if (st.state === 'error' && !bufDown) { bufDown = true; toast('error', 'Buffer spadol', 'Skúšam ho rozbehnúť znova, kým sa to nepodarí. ' + st.error); notify('LookAtThis: buffer spadol', 'Skúšam ho rozbehnúť znova, dám vedieť, keď pôjde.'); }
    else if (st.state === 'on' && bufDown) { bufDown = false; toast('ok', 'Buffer znova beží', 'Obnovil sa sám.'); notify('LookAtThis: buffer znova beží', 'Obnovil sa sám.'); }
    else if (st.state === 'off') bufDown = false;
  });

  if (!HIDDEN || !s.onboarded) createWindow(true);
  tray = new Tray(nativeImage.createFromPath(TRAY));
  tray.on('click', () => showWindow());
  refreshTray();
  registerHotkeys();
  U.init({
    log, getSettings: () => store.get(),
    send: st => { send('event', { type: 'update', status: st }); refreshTray(); },
    notify: v => {
      toast('ok', `Nová verzia ${v} je pripravená`, 'Nainštaluje sa, keď appku ukončíš. Alebo ju reštartuj hneď v Nastavenia → O appke.');
      if (!win || !win.isVisible()) notify(`LookAtThis ${v} je pripravená`, 'Nainštaluje sa, keď appku ukončíš. Klikni a reštartuj ju hneď.', () => U.install(prepareUpdate));
    }
  });
  scheduleCleanup(90e3); setInterval(() => scheduleCleanup(0), 3600e3);
  setTimeout(detectRecorders, HIDDEN ? 45000 : 6000);
  // bez upozornenia stačí raz za 5 min; keď svieti, kontroluj každých 10 s, nech zmizne hneď po zatvorení programu
  let recTick = 0; setInterval(() => { recTick++; if (otherRecorders.length || recTick % 30 === 0) detectRecorders(); }, 10000);
  setLogin(s.launchAtLogin);
  if (s.bufferEnabled) engine.start(s);
  refreshDevices().then(pushState);
  // hry hľadaj na pozadí: pri prvom štarte a potom raz za deň
  setTimeout(() => { if (!installed.at || Date.now() - installed.at > 864e5) scanGames(); }, HIDDEN ? 90000 : 8000);

  // úrovne zvuku do okna 10× za sekundu, keď je vidieť
  // keď okno nie je v popredí (hráš), stačí 2× za sekundu (časovač a stav buffra); merače naplno len pri pohľade na appku
  let lvTick = 0;
  setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
    if (!win.isFocused() && (++lvTick % 5)) return;
    const lv = {}; for (const [id, t] of Object.entries(engine.tracks)) lv[id] = t.level || 0;
    send('levels', { levels: lv, buffered: engine.bufferedSeconds(), recording: engine.recording ? Date.now() - engine.recording.since : 0 });
  }, 100);
});

ipcMain.handle('state', () => fullState());
ipcMain.handle('action', async (e, { type, payload }) => {
  try { return { ok: true, result: await runAction(type, payload) }; }
  catch (err) { log.warn('akcia ' + type, err.message); return { ok: false, error: err.message }; }
});
// ťahanie klipu z knižnice von (do Discordu, Prieskumníka, strihového programu)
let dragBusy = 0;
ipcMain.on('drag', (e, file) => {
  // natívne ťahanie súboru: nikdy nie dvakrát naraz (druhé spustenie počas prvého appku zhodí)
  if (Date.now() - dragBusy < 1500) return;
  try {
    const dir = path.resolve(store.get().clipsDir);
    if (!path.resolve(file).startsWith(dir) || !fs.existsSync(file)) return;
    dragBusy = Date.now();
    if (conv && conv.has(file)) toast('warn', 'Klip sa ešte prevádza', 'Do Discordu ho radšej potiahni, keď z neho zmizne ukazovateľ prevodu.');
    const st = fs.statSync(file), th = thumbFile(file, st.mtimeMs);
    let icon = fs.existsSync(th) ? nativeImage.createFromPath(th) : nativeImage.createFromPath(ICON);
    if (icon.isEmpty()) icon = nativeImage.createFromPath(ICON);
    if (!icon.isEmpty()) icon = icon.resize({ width: 120 });
    if (icon.isEmpty()) { log.warn('drag: chýba ikonka'); return; }
    e.sender.startDrag({ file, icon });
  } catch (err) { log.warn('drag', err.message); }
  finally { dragBusy = Date.now(); }
});
ipcMain.on('log', (e, { level, msg }) => log[level] ? log[level]('[okno] ' + msg) : null);

app.on('window-all-closed', e => { /* beží ďalej v lište */ });
/* ---------- ukončenie ----------
   Electron nečaká na async obsluhu: keď sa before-quit nezastaví hneď (preventDefault pred prvým await), appka skončí
   uprostred ukladania. Preto ukončenie vždy zastavíme, všetko v pokoji uložíme a až potom ho spustíme znova. */
let quitDone = false, quitRun = null;
function prepareQuit() {
  if (!quitRun) quitRun = doQuit().catch(e => { log.error('ukončenie', e); return true; }).then(ok => { if (!ok) { quitRun = null; quitting = false; } return ok; });
  return quitRun;
}
async function prepareUpdate() { const ok = await prepareQuit(); if (ok) quitDone = true; return ok; }
/* beží export alebo je v simple editore neuložený strih → opýtaj sa */
async function confirmQuit() {
  let dirty = false;
  if (win && !win.isDestroyed()) {
    try { dirty = !!await Promise.race([win.webContents.executeJavaScript("typeof Player !== 'undefined' && Player.dirty ? Player.dirty() : false"), sleep(1500)]); } catch (e) { }
  }
  if (!tasks.size && !dirty) return true;
  const o = {
    type: 'question', buttons: ['Ukončiť', 'Zostať'], defaultId: 1, cancelId: 1, noLink: true, title: 'LookAtThis', message: 'Naozaj ukončiť LookAtThis?',
    detail: [tasks.size ? 'Práve sa vyrába video. Keď appku ukončíš, export sa zruší.' : '', dirty ? 'V editore máš neuložený strih, úpravy sa stratia.' : ''].filter(Boolean).join('\n')
  };
  if (dirty) showWindow();
  const r = win && !win.isDestroyed() && win.isVisible() ? await dialog.showMessageBox(win, o) : await dialog.showMessageBox(o);
  return r.response === 0;
}
async function doQuit() {
  if (!await confirmQuit()) return false;
  quitting = true;
  // advanced editor ukladá projekt s malým oneskorením → posledné úpravy hneď
  if (win && !win.isDestroyed()) { try { await Promise.race([win.webContents.executeJavaScript("window.Studio && Studio.flush ? Promise.resolve(Studio.flush()).then(() => 1) : 0"), sleep(3000)]); } catch (e) { } }
  if (!engine) return true;
  engine.closing = true;
  // každý krok zvlášť, nech chyba v jednom nezabráni ostatným; nahrávka nemá časový limit (dlhá sa skladá dlhšie)
  const step = async (name, fn, limit) => { try { await (limit ? Promise.race([fn(), sleep(limit)]) : fn()); } catch (e) { log.warn('ukončenie: ' + name, e.message); } };
  for (const c of tasks) c.cancel();
  await step('prevod', async () => { if (conv) await conv.stop(); }, 5000);
  await step('exporty', () => Promise.all([...tasks].map(c => c.finished)), 8000);
  await step('clip', async () => { if (savingP) await savingP; }, 90000);
  await step('nahrávka', async () => {
    if (recJob) await recJob;
    if (!engine.recording) return;
    const since = engine.recording.since;
    showOverlay({ kind: 'saving', title: 'Ukladám nahrávku', sub: 'potom sa LookAtThis ukončí', ms: 600000 });
    const r = await engine.stopRecording(store.get().clipsDir);
    // AV1 sa len poznačí, prevedie sa pri ďalšom spustení
    if (r) { recMeta(r, since); log.info('nahrávka uložená pri ukončení: ' + r.path); await convertSaved(r.path); }
  });
  await step('OBS', async () => { if (obs) await obs.quit(); }, 15000);
  await step('buffer', async () => { await engine.stop(); engine.removeOld(); });
  store.flush();
  return true;
}
app.on('before-quit', e => {
  if (quitDone) { quitting = true; return; }
  e.preventDefault();
  prepareQuit().then(ok => { if (ok) { quitDone = true; app.quit(); } });
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopKeys(); stopAdminKeys(); });
