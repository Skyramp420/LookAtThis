/* Prevod klipov na H.264 / HEVC.
   AV1 šetrí miesto, ale Discord, telefóny a niektoré strihové programy ho neprehrajú. Klip nahratý v AV1 sa preto po uložení
   prevedie na pozadí a nahradí originál. Originál sa nahradí až vtedy, keď je nové video celé a skontrolované (kodek, dĺžka,
   rozmer, všetky zvukové stopy) a nikto ho práve nepoužíva. Keď hocičo zlyhá, ostane pôvodný súbor. */
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { probe } = require('./engine');
const Partial = require('./partial');
const Disk = require('./diskguard');

const NAMES = { av01: 'av1', hev1: 'hevc', hvc1: 'hevc', avc1: 'h264', avc3: 'h264', vp09: 'vp9' };
const LABEL = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* kodek obrazu z hlavičky MP4/MOV (prečíta len pár kB, nespúšťa ffmpeg); '' = nevieme */
async function vcodec(file) {
  let f; try { f = await fs.promises.open(file, 'r'); } catch (e) { return ''; }
  try {
    const end = (await f.stat()).size, h = Buffer.alloc(16);
    for (let pos = 0; pos < end - 8;) {
      if ((await f.read(h, 0, 16, pos)).bytesRead < 8) return '';
      let n = h.readUInt32BE(0); const type = h.toString('latin1', 4, 8);
      if (n === 1) n = Number(h.readBigUInt64BE(8)); else if (n === 0) n = end - pos;
      if (n < 8) return '';
      if (type === 'moov') {
        const b = Buffer.alloc(Math.min(n, 48e6)); await f.read(b, 0, b.length, pos);
        // stsd: veľkosť(4) typ(4) verzia(4) počet(4) veľkosť položky(4) kodek(4)
        for (let i = b.indexOf('stsd'); i >= 0; i = b.indexOf('stsd', i + 4)) { const c = NAMES[b.toString('latin1', i + 16, i + 20)]; if (c) return c; }
        return '';
      }
      pos += n;
    }
  } catch (e) { } finally { await f.close().catch(() => { }); }
  return '';
}

/* argumenty enkodéra: kvalita ako pri nahrávaní, strop podľa dátového toku originálu (nech H.264 zbytočne nenarastie) */
function encArgs(enc, info, kbps) {
  const hevc = /hevc|265/.test(enc.name), max = Math.round(Math.min(90000, Math.max(6000, (kbps || 25000) * (hevc ? 1.3 : 1.8))));
  const cap = ['-maxrate', `${max}k`, '-bufsize', `${max * 2}k`], g = ['-g', String(Math.max(24, info.fps || 60))];
  const tag = hevc ? ['-tag:v', 'hvc1'] : [];
  if (enc.fam === 'nvenc') return ['-c:v', enc.name, '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', hevc ? '23' : '21', '-b:v', '0', ...cap, ...g, ...tag];
  if (enc.fam === 'amf') return ['-c:v', enc.name, '-quality', 'balanced', '-rc', 'vbr_peak', '-b:v', `${Math.round(max * 0.7)}k`, ...cap, ...g, ...tag];
  if (enc.fam === 'qsv') return ['-c:v', enc.name, '-preset', 'faster', '-b:v', `${Math.round(max * 0.7)}k`, ...cap, ...g, ...tag];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', ...cap, ...g];
}
/* job = { file, out, ctl }; vráti { encoder, size }. Vyhodí chybu, keď výsledok nesedí s originálom. */
async function convert(ffmpeg, job, enc, onProgress) {
  const info = await probe(ffmpeg, job.file), D = info.duration;
  if (!(D > 0) || !info.width) throw new Error('video sa nedá prečítať');
  const kbps = fs.statSync(job.file).size * 8 / 1000 / D;
  const attempt = (dec, vf, v) => new Promise(resolve => {
    let err = '', buf = '';
    if (job.ctl && job.ctl.cancelled) return resolve({ code: -2, err: 'Zrušené' });
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-nostats', ...dec, '-i', job.file, '-map', '0:v:0', '-map', '0:a?', '-map_metadata', '0', '-fps_mode', 'passthrough', ...vf, ...v, '-c:a', 'copy', '-movflags', '+faststart', job.out], { windowsHide: true });
    if (job.ctl) job.ctl.track(p);
    // hra aj buffer majú prednosť
    try { const os = require('os'); os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { }
    p.stdout.on('data', d => { buf += d; const m = buf.match(/out_time_us=(\d+)/g); if (m) { if (onProgress) onProgress(Math.min(1, Number(m[m.length - 1].split('=')[1]) / 1e6 / D)); buf = buf.slice(-200); } });
    p.stderr.on('data', d => { err = (err + d).slice(-3000); });
    p.on('error', e => resolve({ code: -1, err: e.message })); p.on('close', code => resolve({ code, err }));
  });
  const yuv = ['-vf', 'format=yuv420p'], tries = [];
  // 1) NVIDIA: rozbalenie aj kódovanie na grafike, snímky neprejdú cez procesor; 2) rozbalí procesor; 3) všetko procesor
  if (enc.fam === 'nvenc') tries.push([['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'], [], enc]);
  if (enc.fam !== 'x264') tries.push([['-threads', '4'], yuv, enc]);
  tries.push([['-threads', '4'], yuv, { fam: 'x264', name: 'libx264' }]);
  let last = '';
  for (const [dec, vf, e] of tries) {
    const r = await attempt(dec, vf, encArgs(e, info, kbps));
    if (job.ctl && job.ctl.cancelled) throw new Error('Zrušené');
    if (r.code !== 0) { last = String(r.err).trim().split(/\r?\n/).pop() || `kód ${r.code}`; continue; }
    const o = await probe(ffmpeg, job.out), want = /hevc|265/.test(e.name) ? 'hevc' : 'h264';
    if (o.vcodec !== want || Math.abs(o.duration - D) > 0.35 || o.audio !== info.audio || o.width !== info.width || o.height !== info.height) { last = `výsledok nesedí (${o.vcodec}, ${o.duration} s z ${D} s, stopy ${o.audio}/${info.audio})`; continue; }
    return { encoder: e.name, codec: want, size: fs.statSync(job.out).size };
  }
  throw new Error(last || 'prevod zlyhal');
}

/* Fronta: jeden prevod naraz. deps = { ffmpeg, pick(codec) → enkodér, inUse(cesta) → Promise<bool>, meta(), setMeta(p, m), event(o), done(job, výsledok), fail(job, chyba), task() → ctl, log }
   Automatický prevod si značí meta.conv = cieľový kodek, takže po reštarte appky sa dokončí. */
class Converter {
  constructor(deps) { this.d = deps; this.jobs = []; this.cur = null; this.stopped = false; this.poll = 2500; }
  /* pre okno: čo sa prevádza a čaká */
  list() { return this.jobs.map(j => ({ path: j.file, value: j.waiting ? 1 : j.value, codec: LABEL[j.codec], wait: j.waiting, queued: !j.started })); }
  has(file) { return this.jobs.find(j => j.file === file && !j.copy) || null; }
  /* copy = nechaj originál a vedľa neho sprav nový súbor `out` */
  add(file, codec, opt = {}) {
    const old = this.jobs.find(j => j.file === file && !!j.copy === !!opt.copy); if (old) return old;
    const j = { file, codec, copy: !!opt.copy, out: opt.out, value: 0, started: false, waiting: false };
    j.promise = new Promise(r => { j.end = r; }); j.held = new Promise(r => { j.hold = r; });
    this.jobs.push(j); this.d.event({ path: file, value: 0, codec: LABEL[codec], queued: true });
    this.run(); return j;
  }
  /* rozrobené z minula */
  resume() { for (const [p, m] of Object.entries(this.d.meta())) if (m && m.conv && !this.has(p)) { if (fs.existsSync(p)) this.add(p, m.conv); else this.d.setMeta(p, { conv: undefined }); } }
  /* počkaj, kým je klip prevedený (kopírovanie do schránky): predbehne ostatné */
  async wait(file) {
    const j = this.has(file); if (!j) return;
    if (!j.started) this.jobs = [j, ...this.jobs.filter(x => x !== j)];
    await Promise.race([j.promise, j.held]);
    // prevedené, ale originál má niekto otvorený, takže sa ešte nenahradil
    if (j.waiting && this.jobs.includes(j)) throw new Error('Klip je prevedený, ale máš ho otvorený. Zatvor ho a skús to znova.');
  }
  /* súbor sa ide premenovať, presunúť alebo zmazať: pusti ho (na Windowse by ho ffmpeg držal otvorený) */
  async release(file) {
    const gone = this.jobs.filter(j => j.file === file);
    this.jobs = this.jobs.filter(j => j.file !== file);
    for (const j of gone) { j.dropped = true; if (j.ctl) j.ctl.cancel(); }
    // čakať treba len na bežiaci ffmpeg (drží originál otvorený)
    await Promise.race([Promise.all(gone.map(j => j.started && !j.waiting ? j.promise : j.started ? null : j.end())), sleep(3000)]);
    if (gone.length) this.d.event({ path: file, end: true });
  }
  /* appka sa ukončuje: značka meta.conv ostáva, prevod sa spustí znova nabudúce */
  async stop() {
    this.stopped = true; const on = this.jobs.filter(j => j.started);
    for (const j of on) { j.dropped = true; if (j.ctl) j.ctl.cancel(); }
    await Promise.race([Promise.all(on.map(j => j.promise)), sleep(4000)]);
  }
  /* jeden prevod naraz; keď hotový klip čaká, kým ho zavrieš, ostatné idú ďalej */
  async run() {
    if (this.cur || this.stopped) return;
    const j = this.jobs.find(x => !x.started); if (!j) return;
    this.cur = j; j.started = true;
    await Promise.race([this.work(j), j.held]);
    this.cur = null; this.run();
  }
  async work(j) {
    let r = null, err = null;
    try { r = await this.one(j); } catch (e) { err = e; }
    this.jobs = this.jobs.filter(x => x !== j);
    if (!j.dropped) {
      if (!j.copy) this.d.setMeta(j.file, { conv: undefined });
      try { if (r) this.d.done(j, r); else if (err) this.d.fail(j, err); } catch (e) { this.d.log.warn('prevod', e.message); }
    }
    this.d.event({ path: j.file, end: true });
    j.end(r);
  }
  async one(j) {
    const s0 = fs.statSync(j.file), codec = j.codec, t0 = Date.now();
    const free = await Disk.free(path.dirname(j.file));
    if (free != null && free < s0.size * 2 + Disk.RESERVE) throw new Error('na disku je málo miesta');
    const part = Partial.partOf(j.copy ? j.out : j.file);
    j.ctl = this.d.task(j);
    try {
      let tick = 0;
      const r = await convert(this.d.ffmpeg, { file: j.file, out: part, ctl: j.ctl }, this.d.pick(codec), f => { j.value = f; if (Date.now() - tick > 400) { tick = Date.now(); this.d.event({ path: j.file, value: f, codec: LABEL[codec] }); } });
      r.secs = (Date.now() - t0) / 1000; r.from = s0.size;
      if (j.copy) { r.out = await Partial.finish(part, j.out); return r; }
      await this.replace(j, part, s0); r.out = j.file;
      return r;
    } catch (e) { try { fs.unlinkSync(part); } catch (x) { } throw e; } finally { j.ctl.done(); }
  }
  /* nahraď originál (premenovanie je naraz: v priečinku je vždy buď celý starý, alebo celý nový súbor) */
  async replace(j, part, s0) {
    for (let k = 0; ; k++) {
      if (j.dropped || this.stopped) throw new Error('Zrušené');
      const s = fs.statSync(j.file);
      if (s.size !== s0.size || s.mtimeMs !== s0.mtimeMs) throw new Error('súbor sa medzitým zmenil');
      if (!(await this.d.inUse(j.file)) && !j.dropped && !this.stopped) {
        try { fs.utimesSync(part, s0.atime, s0.mtime); fs.renameSync(part, j.file); return; } catch (e) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
      }
      if (k === 0) { j.waiting = true; j.hold(); }
      if (k === 0) this.d.event({ path: j.file, value: 1, codec: LABEL[j.codec], wait: true });
      for (let t = 0; t < this.poll && !j.dropped && !this.stopped; t += 100) await sleep(100);
    }
  }
}
module.exports = { Converter, convert, vcodec, encArgs, LABEL };
