/* Engine: obraz cez ffmpeg (ddagrab + HW enkodér), zvuk cez fxaudio.exe do pomenovaných rúr.
   ffmpeg píše 2-sekundové segmenty do dočasného priečinka. Replay buffer = držíme posledných N sekúnd,
   clip = poskladáme posledné segmenty do mp4. Nahrávanie = segmenty od štartu nezmažeme. */
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const Games = require('../shared/games');
const TS = require('./tsprobe');
const Mix = require('../shared/mix');
const Partial = require('./partial');
const FFArgs = require('./ffargs');
const STALL_MS = 8000; // bez nového segmentu (vzniká každé 2 s) = snímanie obrazu stojí
const FIRST_SEG_MS = 10000; // dokedy musí po štarte vzniknúť prvý segment
// ffmpeg prišiel o obraz (hra prepla rozlíšenie alebo režim, zamknutý PC, UAC, reset ovládača grafiky). Zvuk mu ide ďalej,
// takže sám neskončí. Nie je to chyba enkodéra → záložné režimy by nepomohli, treba snímanie len rozbehnúť nanovo.
const LOST_LIVE = /\[in#0\/lavfi[^\]]*\] Error (?:during demuxing|retrieving a packet)/;
const LOST = /Desktop duplication access denied|AcquireNextFrame failed|887a0026|ACCESS_LOST|Output parameters changed|\[in#0\/lavfi[^\]]*\] Error (?:during demuxing|retrieving a packet)/i;
const WAIT_MS = [300, 1500, 2000, 2000, 3000, 3000, 5000, 5000, 5000]; // čakanie na obrazovku, potom každých 10 s
const BACKOFF_MS = [2000, 3000, 5000, 10000];                            // keď nejde žiadny režim: skúšame ďalej, len redšie
const SEG = 2; // dĺžka segmentu v sekundách = aj interval kľúčových snímok

// vysoká = cq 21: vizuálne takmer rovnaké ako 19, ale zhruba polovičný zápis na disk
const QUALITY = { high: 21, medium: 24, low: 28 };
/* HDR → SDR: ako jasno je „biele“ v SDR obsahu na HDR monitore (nity); Windows ho nastavuje posuvníkom Jas obsahu SDR */
const HDR_WHITE = { dark: 320, normal: 240, bright: 180 };
const mbpsOf = s => Math.min(200, Math.max(2, Number(s.qualityMbps) || 20));
const ENCODERS = {
  nvenc: { h264: 'h264_nvenc', hevc: 'hevc_nvenc', av1: 'av1_nvenc', zeroCopy: true },
  amf: { h264: 'h264_amf', hevc: 'hevc_amf', zeroCopy: true },
  qsv: { h264: 'h264_qsv', hevc: 'hevc_qsv', zeroCopy: false },
  x264: { h264: 'libx264', hevc: 'libx265', zeroCopy: false }
};
const ORDER = ['nvenc', 'amf', 'qsv', 'x264'];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
/* hlasový chat (stopa „Discord“) sa vylúči zo stopy Systém, nech nie je v klipe dvakrát.
   Vráti exe appky, ktorú treba vylúčiť, alebo '' (vypnuté, stopa chatu vypnutá, systém nie je výstup). */
function voiceExcluded(s) {
  if (!s || s.sysNoVoice === false) return '';
  const tr = s.tracks || [], sys = tr.find(t => t.id === 'system'), v = tr.find(t => t.id === 'discord');
  if (!sys || !sys.on || sys.kind !== 'device' || sys.flow === 'capture') return '';
  if (!v || !v.on || v.kind !== 'process' || !v.exe) return '';
  return v.exe;
}
/* „bez Discordu“ / „bez TeamSpeak3“ do názvu stopy v súbore (editor podľa toho vie, čo stopa obsahuje) */
function voiceLabel(exe) { const n = String(exe || '').replace(/\.exe$/i, ''); return /^discord/i.test(n) ? 'Discordu' : n; }
function safeName(s) { return String(s || '').replace(/\.exe$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60); }

/* spusti ffmpeg a počkaj na koniec; vráti { code, err } */
function run(bin, args, opts = {}) {
  return new Promise(resolve => {
    let err = '';
    const p = spawn(bin, args, { windowsHide: true, ...opts });
    // náhľady a sondy na pozadí nesmú brať výkon hre
    if (opts.low) { try { require('os').setPriority(p.pid, require('os').constants.priority.PRIORITY_LOW); } catch (e) { } }
    const keep = opts.keep || 4000;
    p.stderr.on('data', d => { err = (err + d).slice(-keep); });
    // zaseknutá sonda (ovládač grafiky) nesmie zablokovať štart bufferu
    const tm = opts.limit ? setTimeout(() => { try { p.kill(); } catch (e) { } resolve({ code: -3, err: 'časový limit' }); }, opts.limit) : null;
    p.on('error', e => { clearTimeout(tm); resolve({ code: -1, err: e.message }); });
    p.on('close', code => { clearTimeout(tm); resolve({ code, err }); });
    if (opts.feed) opts.feed(p);
  });
}

/* v čom sa zapisuje buffer. MPEG-TS sa dá spájať bajt po bajte, ale AV1 nepozná: ffmpeg by obraz zapísal ako neznáme dáta a klip by
   sa neuložil alebo by bol bez obrazu. AV1 preto ide do MP4 po malých kúskoch (moof + mdat), ktoré sa spájajú tiež priamo, len hlavička ide raz.
   Posun o 1 s: zvuk začína tesne pred nulou a MP4 záporný čas nevie, prvý segment by sa voči ostatným posunul. */
const segArgs = name => ['-f', 'segment', '-segment_time', String(SEG), '-segment_time_delta', '0.05', '-reset_timestamps', '0',
  ...(/av1/.test(name) ? ['-output_ts_offset', '1', '-segment_format', 'mp4', '-segment_format_options', 'movflags=frag_keyframe+empty_moov+default_base_moof+frag_discont:frag_duration=250000:avoid_negative_ts=disabled'] : ['-segment_format', 'mpegts'])];
/* je segment MP4? (súbory sa volajú rovnako, rozhoduje obsah) */
function isFrag(file) {
  let f; try { f = fs.openSync(file, 'r'); const b = Buffer.alloc(8); fs.readSync(f, b, 0, 8, 0); return b.toString('latin1', 4, 8) === 'ftyp'; } catch (e) { return false; } finally { if (f !== undefined) fs.closeSync(f); }
}
/* z MP4 segmentu len celé kúsky s obrazom a zvukom, hlavička iba keď ju treba; nedopísaný koniec sa vynechá */
function fragBytes(buf, head) {
  const out = []; let moof = null;
  for (let p = 0; p + 8 <= buf.length;) {
    let n = buf.readUInt32BE(p); const type = buf.toString('latin1', p + 4, p + 8);
    if (n === 1 && p + 16 <= buf.length) n = Number(buf.readBigUInt64BE(p + 8));
    if (n < 8 || p + n > buf.length) break;
    const box = buf.subarray(p, p + n);
    if (type === 'ftyp' || type === 'moov') { if (head) out.push(box); } else if (type === 'moof') moof = box; else if (type === 'mdat' && moof) { out.push(moof, box); moof = null; }
    p += n;
  }
  return Buffer.concat(out);
}
/* pošli segmenty za sebou do ffmpegu na stdin; missing() = súbor už neexistuje */
async function feedSegs(p, files, frag, missing) {
  p.stdin.on('error', () => { });
  let head = true;
  for (const file of files) {
    if (!fs.existsSync(file)) { if (missing) missing(); continue; }
    if (p.exitCode !== null) break;
    await new Promise(res => {
      let rs = null;
      const end = () => { p.removeListener('close', end); if (rs) rs.destroy(); res(); };
      p.once('close', end); // ffmpeg skončil skôr → nečakaj na rúru
      if (frag) {
        fs.readFile(file, (err, b) => { if (err) { if (missing) missing(); return end(); } const out = fragBytes(b, head); if (out.length) head = false; p.stdin.write(out, end); });
        return;
      }
      rs = fs.createReadStream(file, { highWaterMark: 1 << 20 });
      rs.on('end', end); rs.on('error', end);
      rs.pipe(p.stdin, { end: false });
    });
  }
  p.stdin.end();
}
class Engine extends EventEmitter {
  constructor({ ffmpeg, fxaudio, tmpRoot, recRoot, log }) {
    super();
    this.ffmpeg = ffmpeg; this.fxaudio = fxaudio; this.tmpRoot = tmpRoot; this.log = log || console;
    // nahrávka si segmenty drží mimo dočasného priečinka (pevné odkazy = žiadne miesto navyše):
    // keď ich v Teme čokoľvek zmaže, nahrávka o ne nepríde
    this.recRoot = recRoot || path.join(path.dirname(tmpRoot), 'LookAtThis-rec');
    this.state = 'off';        // off | starting | on | error
    this.error = '';
    this.encoderUsed = '';
    this.recording = null;     // { parts: [{ dir, startIdx }], since }
    // predošlé behy bufferu (reštart po zaseknutí obrazu, zamknutí PC…): { dir, endedAt, trackOrder } — clip si z nich
    // vezme to, čo v aktuálnom behu ešte nie je, nahrávka cez reštart pokračuje; mažú sa, keď už nie sú potrebné
    this.past = [];
    this.dirTracks = new Map(); // priečinok behu → poradie zvukových stôp v ňom
    this.tracks = {};          // id -> { status, name, how, level }
    this.proc = null; this.helpers = [];
    this.dir = null; this.settings = null;
    this.fails = 0;            // koľko štartov po sebe zlyhalo (nie kvôli obrazovke)
    this.broken = false;       // zlyhali všetky režimy; skúšame ďalej na pozadí, kým to nepôjde
    this.proven = false;       // hlavný režim (GPU) už v tomto spustení fungoval → chyba nebude v ňom
    this.upAfter = 60000;      // po akom čase sa zo záložného režimu vrátiť na hlavný
    this.wanted = false; this.gen = 0;
    this.pins = new Set();     // priečinky so segmentmi klipu, ktorý sa práve ukladá
    this.available = null;     // detegované enkodéry
  }

  /* ---------- zisti, čo vie grafika ---------- */
  async detectEncoders() {
    const names = ['h264_nvenc', 'hevc_nvenc', 'av1_nvenc', 'h264_amf', 'hevc_amf', 'h264_qsv', 'hevc_qsv', 'libx264'];
    const out = {};
    for (const n of names) {
      const r = await run(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30', '-frames:v', '3', '-c:v', n, '-f', 'null', '-'], { limit: 15000 });
      out[n] = r.code === 0;
    }
    this.available = out;
    return out;
  }

  pickEncoder(s) {
    const av = this.available || {};
    const codec = s.codec || 'h264';
    const list = s.encoder && s.encoder !== 'auto' ? [s.encoder, ...ORDER.filter(x => x !== s.encoder)] : ORDER;
    for (const fam of list) {
      const name = ENCODERS[fam] && (ENCODERS[fam][codec] || ENCODERS[fam].h264);
      if (name && (av[name] || (this.available == null && fam === 'x264'))) return { fam, name };
    }
    return { fam: 'x264', name: 'libx264' };
  }

  /* ---------- argumenty pre ffmpeg ---------- */
  /* úsporný režim: zapnutý ručne, alebo automaticky na slabšom PC (main nastaví this.weak) */
  hasHW() { const a = this.available; return !!(a && (a.h264_nvenc || a.h264_amf || a.h264_qsv)); }
  powerSaving(s) { return s.powerSave === 'on' || (s.powerSave !== 'off' && (!!this.weak || (this.available != null && !this.hasHW()))); }

  videoArgs(s, enc, zeroCopy, hdr) {
    const save = this.powerSaving(s), cpu = enc.fam === 'x264';
    let fps = Number(s.fps) || 60;
    let q = QUALITY[s.quality] || QUALITY.high;
    let res = s.resolution && s.resolution !== 'native' ? Number(s.resolution) : 0;
    // šetrenie: menej snímok, menšie rozlíšenie, nižšia kvalita (procesor bez HW enkodéra šetríme vždy)
    // veľmi široké monitory (napr. 5120×1440): H.264 na grafike zvládne najviac 4096 px na šírku, tak obraz zmenšíme na 3840 px
    const px = this.monitorPx ? this.monitorPx(s.monitor) : null, codecN = s.codec || 'h264';
    if (px && px.w > 4096 && codecN !== 'hevc' && codecN !== 'av1') res = Math.min(res || 9999, Math.max(2, Math.floor(3840 * px.h / px.w / 2) * 2));
    if (save || cpu) { fps = Math.min(fps, 30); res = Math.min(res || 9999, cpu && save ? 720 : 1080); }
    // HDR → SDR ide cez procesor (tonemap), preto s mierou: 30 fps a najviac 1080p
    if (hdr) { fps = Math.min(fps, 30); res = Math.min(res || 9999, 1080); }
    const custom = s.quality === 'custom', mb = mbpsOf(s);
    if (save) q = Math.max(q, QUALITY.medium);
    const g = fps * SEG;
    const args = ['-f', 'lavfi', '-thread_queue_size', '512', '-analyzeduration', '0', '-i', `ddagrab=output_idx=${Number(s.monitor) || 0}:framerate=${fps}:draw_mouse=${s.cursor === false ? 0 : 1}${hdr ? ':output_fmt=10bit' : ''}`];
    const filters = [];
    let yuv709 = !!hdr; // obraz ide do enkodéra ako YUV v BT.709 (HDR prevod, cesta cez procesor)
    const H = res ? `'min(ih,${res})'` : null; // nikdy nezväčšovať
    const zero = !hdr && zeroCopy && ENCODERS[enc.fam].zeroCopy;
    if (hdr) {
      filters.push(...this.hdrFilters(hdr, res, cpu));
    } else if (zero && res && enc.fam === 'nvenc') {
      // zmenšenie priamo na grafike (CUDA), obraz neprechádza cez procesor
      filters.push('hwmap=derive_device=cuda', `scale_cuda=w=-2:h=${H}`);
    } else if (!(zero && !res)) {
      filters.push('hwdownload', 'format=bgra');
      // prevod RGB → YUV výslovne v BT.709 (HD štandard) a so značkou; predtým sa previedlo v BT.601 a súbor to nikde nemal zapísané
      filters.push(`scale=${res ? `w=-2:h=${H}:` : ''}flags=${cpu ? 'fast_bilinear' : 'bicubic'}:out_color_matrix=bt709:out_range=tv`);
      filters.push(cpu ? 'format=yuv420p' : 'format=nv12');
      yuv709 = true;
    }
    const out = [];
    if (filters.length) out.push('-vf', filters.join(','));
    out.push('-c:v', enc.name);
    // vlastná kvalita: pevný dátový tok v Mbps (VBR s malou rezervou na špičky)
    const rate = ['-b:v', `${mb}M`, '-maxrate', `${Math.round(mb * 1.25)}M`, '-bufsize', `${mb * 2}M`];
    if (enc.fam === 'nvenc') out.push('-preset', save ? 'p2' : 'p4', '-tune', 'hq', '-rc', 'vbr', ...(custom ? rate : ['-cq', String(q), '-b:v', '0', '-maxrate', save ? '40M' : '60M', '-bufsize', save ? '80M' : '120M']), '-forced-idr', '1');
    else if (enc.fam === 'amf') out.push('-quality', save ? 'speed' : 'balanced', ...(custom ? ['-rc', 'vbr_peak', ...rate] : ['-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q + 2)]));
    else if (enc.fam === 'qsv') out.push('-preset', save ? 'veryfast' : 'faster', ...(custom ? rate : ['-global_quality', String(q)]));
    else out.push('-preset', save ? 'ultrafast' : 'superfast', '-tune', 'zerolatency', ...(custom ? rate : ['-crf', String(q + 3)]), '-threads', '0');
    out.push('-g', String(g), '-force_key_frames', `expr:gte(t,n_forced*${SEG})`);
    // farebné značky: farby a gama monitora (sRGB ≈ BT.709) vždy; maticu len tam, kde ju určujeme my.
    // Pri obraze priamo z grafiky (RGB do NVENC) maticu BT.601 zapisuje ffmpeg sám, lebo tak prevádza enkodér.
    out.push('-color_primaries', 'bt709', '-color_trc', 'bt709');
    if (yuv709) out.push('-colorspace', 'bt709', '-color_range', 'tv');
    this.effective = { fps, res: res || 0, save, hdr: !!hdr };
    return { input: args, output: out };
  }

  /* filtre HDR (PQ, BT.2020) → SDR (BT.709): zscale + tonemap na procesore */
  hdrFilters(hdr, res, cpu) {
    const f = ['hwdownload', 'format=x2bgr10le', 'format=gbrp10le'];
    if (res) f.push(`scale=w=-2:h='min(ih,${res})':flags=fast_bilinear`);
    f.push(`zscale=tin=smpte2084:t=linear:npl=${hdr.white}:min=gbr:pin=bt2020:rin=full`, 'format=gbrpf32le', 'zscale=p=bt709',
      `tonemap=tonemap=mobius:desat=0:peak=${hdr.peak}`, 'zscale=t=bt709:m=bt709:r=tv', cpu ? 'format=yuv420p' : 'format=nv12');
    return f;
  }
  /* beží na monitore HDR? Ak áno a tonemap filter prejde skúškou, vráti nastavenie, inak null (nahráva sa ako doteraz) */
  async prepareHdr(s) {
    this.hdrInfo = null;
    if (s.hdrMode === 'off' || process.platform !== 'win32') return null;
    const mon = Number(s.monitor) || 0;
    try {
      const d = await run(this.ffmpeg, ['-hide_banner', '-v', 'info', '-f', 'lavfi', '-i', `ddagrab=output_idx=${mon}:framerate=1:output_fmt=auto`, '-frames:v', '1', '-vf', 'hwdownload', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'], limit: 8000 });
      const m = /Video: wrapped_avframe, ([a-z0-9]+)/.exec(d.err);
      const fmt = m ? m[1] : '?';
      if (!/f16|f32|x2bgr10|x2rgb10|rgba64|gbrp1[0-6]/.test(fmt)) { this.log.info('HDR: monitor ' + mon + ' je SDR (' + fmt + ')'); return null; }
      const white = HDR_WHITE[s.hdrBright] || HDR_WHITE.normal;
      const hdr = { white, peak: +(1000 / white).toFixed(2) };
      const t = await run(this.ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', `ddagrab=output_idx=${mon}:framerate=10:output_fmt=10bit`, '-frames:v', '3', '-vf', this.hdrFilters(hdr, 1080, false).join(','), '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'], limit: 8000 });
      if (t.code !== 0) { this.log.warn('HDR: monitor je HDR (' + fmt + '), ale tonemap neprešiel skúškou, nahrávam bez neho: ' + String(t.err).trim().split('\n').slice(-2).join(' | ')); return null; }
      this.log.info(`HDR: monitor ${mon} je HDR (${fmt}), zapínam prevod na SDR (biela ${white} nit)`);
      this.hdrInfo = hdr;
      return hdr;
    } catch (e) { this.log.warn('HDR detekcia: ' + e.message); return null; }
  }

  helperArgs(t, s, pipe) {
    const a = ['capture', '--pipe', pipe];
    // spoločný začiatok všetkých zvukových stôp (pomocníci sa k ffmpeg pripájajú postupne)
    if (this.dir) a.push('--epoch-file', path.join(this.dir, 'epoch.bin'));
    if (t.kind === 'device') {
      a.push('--flow', t.flow === 'capture' ? 'capture' : 'render');
      if (t.deviceId) a.push('--device', t.deviceId);
      if (t.deviceName) a.push('--name', t.deviceName);
      a.push('--default');
      if (t.without) a.push('--without', t.without);
      if (t.flow !== 'capture' && s.fullVolume !== false) a.push('--full-volume');
    } else if (t.kind === 'process') {
      a.push('--process', t.exe || 'Discord.exe');
      if (s.fullVolume !== false) a.push('--full-volume');
    } else {
      a.push('--foreground');
      if (s.fullVolume !== false) a.push('--full-volume');
      // vlastný zoznam + všetky nainštalované hry → spozná ich aj v okne, nielen na celú obrazovku
      const games = [...new Set([...(s.games || []), ...(this.detectedExes || []).map(e => e + '.exe')])];
      if (games.length) a.push('--games', games.join(','));
      a.push('--exclude', (s.exclude || []).join(','));
    }
    return a;
  }

  /* ---------- štart / stop ---------- */
  async start(settings) {
    this.settings = settings;
    this.wanted = true;
    this.supervise();
    if (this.proc) return;
    if (this.starting) { this.pending = true; return; }
    clearTimeout(this.startTimer); this.startTimer = null;
    this.starting = true; this.startingAt = Date.now();
    const tok = this.startTok = (this.startTok || 0) + 1;
    let err = null;
    try { await this._start(settings); } catch (e) { err = e; }
    if (tok !== this.startTok) return; // tento štart strážca medzitým odpísal a beží nový
    this.starting = false;
    if (err && !this.proc) {
      this.killHelpers();
      this.log.warn('štart bufferu zlyhal: ' + err.message);
      if (this.wanted) this.startFailed(err.message);
    }
    // počas štartu prišiel stop + nový štart (zmena nastavení) → rozbehni nanovo
    if (this.pending) { this.pending = false; if (this.wanted && !this.proc) this.start(this.settings); }
  }
  /* naplánuj ďalší štart (vždy len jeden naraz) */
  startIn(ms) {
    clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => { this.startTimer = null; if (this.wanted && !this.proc) this.start(this.settings); }, ms);
  }
  /* poradie režimov: 0 = GPU → enkodér, 1 = cez systémovú pamäť, 2 = x264 na procesore.
     Keď hlavný režim už raz fungoval, skúšame ho viackrát, nech hra nedostane záťaž na procesor pre prechodnú chybu. */
  modes() { return this.proven ? [0, 0, 0, 1, 2] : [0, 1, 2]; }
  /* štart nevyšiel: ďalší režim, a keď nejde žiadny, skúšaj donekonečna s dlhšími prestávkami. Nikdy sa nevzdávame. */
  startFailed(msg) {
    this.fails++;
    const over = this.fails - this.modes().length;
    if (over < 0) { this.startIn(500); return; }
    const ms = BACKOFF_MS[Math.min(over, BACKOFF_MS.length - 1)];
    this.error = msg || 'Nahrávanie sa nepodarilo spustiť';
    if (!this.broken) this.log.error(`buffer sa nedarí spustiť v žiadnom režime, skúšam ďalej na pozadí: ${this.error}`);
    this.broken = true;
    this.startIn(ms);
    this.setState('error');
  }
  /* poistka nad všetkým ostatným: buffer má bežať, ale nebeží a nič ho nejde spustiť → spusti ho. */
  supervise() {
    if (this.supervisor) return;
    this.supervisor = setInterval(() => {
      if (!this.wanted || this.proc) return;
      if (this.starting) {
        if (Date.now() - this.startingAt < (this.available ? 45000 : 150000)) return;
        this.log.warn('štart bufferu sa zasekol, začínam nanovo');
        this.startTok++; this.gen++; this.starting = false; this.pending = false; this.killHelpers();
        this.startIn(500);
      } else if (!this.startTimer) {
        this.log.warn('buffer nebeží, hoci má, spúšťam ho');
        this.startIn(0);
      }
      this.clean(); // staré behy sa upratujú aj počas dlhého výpadku
    }, 3000);
    if (this.supervisor.unref) this.supervisor.unref();
  }

  async _start(settings) {
    const gen = ++this.gen;
    // kým čakáme na odomknutie obrazovky, stav ostáva „čaká“ (nech UI každých pár sekúnd neblikne „Rozbieham…“)
    this.setState(this.waiting ? 'waiting' : this.broken ? 'error' : 'starting');
    if (!this.available) { try { await this.detectEncoders(); } catch (e) { this.log.warn('detekcia enkodérov', e.message); } }
    if (gen !== this.gen) return;

    const s = settings;
    // doterajší beh si odlož (ak v ňom niečo je), nový ide do nového priečinka
    if (this.dir && this.dir !== this._pastPushed) {
      if (this.segments().length) this.past.push({ dir: this.dir, endedAt: this.endedAt || Date.now(), trackOrder: this.trackOrder || [] });
      else try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch (e) { }
      this._pastPushed = this.dir;
    }
    this.dir = path.join(this.tmpRoot, String(Date.now()));
    this.endedAt = 0; this.liveSince = 0;
    fs.mkdirSync(this.dir, { recursive: true });
    const without = voiceExcluded(s);
    const tracks = (s.tracks || []).filter(t => t.on).map(t => t.id === 'system' && without ? { ...t, without, name: `${t.name} (bez ${voiceLabel(without)})` } : t);
    this.tracks = {};
    const enc = this.pickEncoder(s);
    const hdr = await this.prepareHdr(s);
    if (gen !== this.gen) return;
    // pokus 1: zero-copy (GPU → enkodér), pokus 2: cez systémovú pamäť, pokus 3: x264 na procesore
    const attempts = [[enc, true], [enc, false], [{ fam: 'x264', name: 'libx264' }, false]];
    const modes = this.modes(), mode = modes[this.fails % modes.length];
    const [useEnc, zeroCopy] = attempts[mode];

    // pomocníci so zvukom: každý si vytvorí rúru a čaká, kým sa ffmpeg pripojí
    const pipes = [];
    for (const t of tracks) {
      const pipe = `\\\\.\\pipe\\lookatthis-${process.pid}-${t.id}-${gen}`;
      this.tracks[t.id] = { status: 'starting', name: '', how: '', level: 0 };
      const h = spawn(this.fxaudio, this.helperArgs(t, s, pipe), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      const ready = new Promise(res => {
        let buf = '';
        const timer = setTimeout(res, 3000);
        h.stderr.on('data', d => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line) continue;
            let m; try { m = JSON.parse(line); } catch (e) { continue; }
            if (m.ev === 'waiting') { clearTimeout(timer); res(); }
            this.onHelper(t, m);
          }
        });
        h.on('error', e => { this.log.error('fxaudio', e.message); clearTimeout(timer); res(); });
      });
      h.on('exit', () => { if (this.tracks[t.id]) this.tracks[t.id].status = 'off'; });
      this.helpers.push(h);
      pipes.push({ t, pipe, ready });
    }
    await Promise.all(pipes.map(p => p.ready));
    if (gen !== this.gen) { this.killHelpers(); return; }

    const v = this.videoArgs(s, useEnc, zeroCopy, hdr);
    const args = ['-hide_banner', '-loglevel', 'warning', '-nostats', '-y', ...v.input];
    // bez -probesize/-analyzeduration ffmpeg každú rúru ~1 s „skúma“ a ďalšiu otvorí až potom:
    // každá ďalšia stopa by tak začínala o sekundu neskôr a nesedela s obrazom ani s ostatnými stopami
    for (const p of pipes) args.push('-thread_queue_size', '4096', '-probesize', '32', '-analyzeduration', '0', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', p.pipe);
    args.push('-map', '0:v');
    pipes.forEach((p, i) => args.push('-map', `${i + 1}:a`));
    args.push(...v.output);
    // oneskorenie stopy (napr. mikrofón cez VST pluginy): kladné = zvuk mešká → odstrihni začiatok, záporné = predbieha → pridaj ticho
    pipes.forEach((p, i) => {
      const ms = Math.round(Number(p.t.latency) || 0);
      if (ms > 0) args.push(`-filter:a:${i}`, `atrim=start=${(ms / 1000).toFixed(3)},asetpts=PTS-STARTPTS`);
      else if (ms < 0) args.push(`-filter:a:${i}`, `adelay=${-ms}:all=1`);
    });
    if (pipes.length) args.push('-c:a', 'aac', '-b:a', '192k');
    args.push('-max_muxing_queue_size', '4096',
      ...segArgs(useEnc.name),
      path.join(this.dir, 'seg%06d.ts'));

    // pri čakaní na obrazovku sa štart opakuje stále dokola, log by sa zaplnil rovnakým riadkom
    if (!this.waiting && !this.broken) this.log.info('ffmpeg ' + args.join(' '));
    this.encoderUsed = useEnc.name + (zeroCopy && ENCODERS[useEnc.fam].zeroCopy ? ' (GPU)' : '');
    let errTail = '';
    const proc = spawn(this.ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    this.proc = proc;
    this.liveSince = Date.now();
    this.trackOrder = pipes.map(p => p.t);
    this.dirTracks.set(this.dir, this.trackOrder);
    if (this.recording) this.addRecPart(this.dir, 0);
    const startedAt = Date.now();
    let done = false, lost = false, noSeg = false, quitting = false, planned = false;
    // ukonči beh: najprv slušne (dopíše posledný segment), potom natvrdo. Keď proces nezomrie ani tak (visí v ovládači
    // grafiky), odpíš ho a buffer rozbehni nanovo bez neho.
    const quit = () => {
      if (quitting || done) return; quitting = true;
      try { proc.stdin.write('q'); } catch (e) { }
      setTimeout(() => { if (!done) try { proc.kill(); } catch (e) { } }, 700);
      setTimeout(() => {
        if (done) return;
        this.log.warn('ffmpeg sa nedá ukončiť, nechávam ho tak a spúšťam nový');
        if (process.platform === 'win32') { try { spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => { }); } catch (e) { } }
        finish(null);
      }, 5000);
    };
    proc.stdin.on('error', () => { });
    proc.stderr.on('data', d => {
      errTail = (errTail + d).slice(-3000);
      // stratu obrazu ffmpeg ohlási hneď: nečakáme 9 s na strážcu, reštart trvá len chvíľu
      if (!lost && !done && LOST_LIVE.test(errTail)) { lost = true; quit(); }
    });
    proc.on('error', e => { errTail += e.message; });
    proc.on('close', code => finish(code));
    const finish = code => {
      if (done) return; done = true;
      if (this.proc === proc) this.proc = null;
      this.endedAt = Date.now(); this.liveSince = 0;
      this.killHelpers();
      clearInterval(this.cleaner); clearInterval(this.watch); clearInterval(this.ready);
      if (!this.wanted) { this.setState('off'); return; }
      const secs = Math.round((Date.now() - startedAt) / 1000);
      // Obrazovku si zobral systém alebo hra (zamknutý PC, UAC, Ctrl+Alt+Del, zmena rozlíšenia…): nemíňame záložné pokusy
      if (LOST.test(errTail)) {
        const first = !this.waiting;
        if (first || Date.now() - (this.waitLogged || 0) > 300000) {
          this.waitLogged = Date.now();
          const why = errTail.split(/\r?\n/).find(l => LOST.test(l)) || lastLine(errTail);
          this.log.warn(`obrazovka nedostupná (zamknutý PC, UAC alebo zmena režimu hry) po ${secs} s, skúšam znova: ${why.trim()}`);
        }
        this.fails = 0; this.broken = false;
        this.waiting = true; this.waitN = first ? 0 : (this.waitN || 0) + 1;
        this.error = 'Obrazovka je zamknutá alebo ju má systém (UAC, Ctrl+Alt+Del). Buffer sa rozbehne sám.';
        this.startIn(this.waitN < WAIT_MS.length ? WAIT_MS[this.waitN] : 10000);
        this.setState('waiting');
        return;
      }
      if (!this.broken) this.log.warn(`ffmpeg skončil (${code}) po ${secs} s: ${errTail.slice(-600)}`);
      if (!planned && (noSeg || Date.now() - startedAt < 8000)) { this.startFailed(lastLine(errTail) || `ffmpeg skončil s kódom ${code}`); return; }
      this.fails = 0;
      this.startIn(500);
      this.setState('starting');
    };

    this.cleaner = setInterval(() => this.clean(), 2000);
    // strážca: segment má vznikať každé 2 s. Keď sa snímanie obrazu zasekne potichu (bez chyby), segmenty prestanú pribúdať
    // a zvuk by sa lepil do jedného obrovského segmentu → klip by mal desiatky minút „prázdneho“ videa → reštart.
    let lastIdx = -1, lastNew = Date.now(), lastTick = Date.now();
    this.watch = setInterval(() => {
      const now = Date.now(), jump = now - lastTick; lastTick = now;
      if (this.proc !== proc) return;
      // časovač sa dlho nespustil = PC spalo (alebo sa celé zaseklo). Hodiny obrazu a zvuku sa tým rozišli o celý čas spánku
      // (v bufferi by zostala „diera“ a desiatky minút ticha → obrovský clip), preto buffer začneme nanovo
      if (jump > 30000 && !this.recording) {
        this.log.warn(`PC bolo ${Math.round(jump / 1000)} s neaktívne (spánok?), reštartujem buffer`);
        lastNew = now;
        quit();
        return;
      }
      if (this.state !== 'on') return;
      const sg = this.segments(), idx = sg.length ? sg[sg.length - 1].idx : -1;
      if (idx !== lastIdx) {
        lastIdx = idx; lastNew = Date.now();
        if (mode === 0 && idx >= 5) this.proven = true;
        // beží záložný režim, hoci hlavný na tomto PC funguje → vráť sa naň (nie počas nahrávky ani ukladania klipu)
        if (mode > 0 && this.proven && !this.recording && !this.pins.size && now - startedAt > this.upAfter) {
          this.upAfter = Math.min(3600000, this.upAfter * 2);
          this.log.info('vraciam sa zo záložného režimu na grafiku');
          planned = true; quit();
        }
        return;
      }
      if (Date.now() - lastNew > STALL_MS) {
        this.log.warn(`obraz sa zasekol (${Math.round((Date.now() - lastNew) / 1000)} s bez nového segmentu), reštartujem buffer`);
        this.emit('stall');
        lastNew = Date.now();
        quit();
      }
    }, 3000);
    // buffer beží, keď pribúdajú segmenty; keď do 10 s nevznikne ani prvý, skúsime to znova alebo inak
    this.ready = setInterval(() => {
      if (this.proc !== proc || quitting) return;
      const n = this.segments().length, late = Date.now() - startedAt > FIRST_SEG_MS;
      if (n >= 2 || (n && late)) {
        clearInterval(this.ready);
        if (this.waiting) this.log.info('obrazovka je späť, buffer beží');
        else if (this.broken) this.log.info(`buffer sa obnovil (${this.encoderUsed})`);
        this.fails %= modes.length; // ďalší výpadok začne zas rýchlymi pokusmi, nie najdlhšou prestávkou
        this.waiting = false; this.broken = false; this.error = ''; this.setState('on');
      } else if (late) {
        clearInterval(this.ready); noSeg = true;
        this.log.warn('žiadne segmenty, skúšam znova');
        quit();
      }
    }, 500);
  }

  onHelper(t, m) {
    const tr = this.tracks[t.id]; if (!tr) return;
    if (m.ev === 'lvl') { tr.level = m.v; return; }
    // hlasitosť appky v mixéri Windowsu (fxaudio ju pri plnej hlasitosti vyrovnáva naspäť)
    if (m.ev === 'appvol') {
      tr.appVol = m.v; this.emit('track', { id: t.id, ...tr });
      // do logu až ustálenú hodnotu (pri točení kolieskom ich chodia desiatky)
      const w = this.volLog || (this.volLog = {}), k = w[t.id] || (w[t.id] = {}); // nie do tr: ten ide celý do okna
      clearTimeout(k.t);
      k.t = setTimeout(() => { if (k.seen !== tr.appVol) { k.seen = tr.appVol; this.log.info(`stopa ${t.id}: vo Windowse na ${tr.appVol} %${tr.appVol >= 2 && tr.appVol < 100 ? `, zosilňujem ${(100 / tr.appVol).toFixed(1)}×` : ''}`); } }, 2000);
      k.t.unref();
      return;
    }
    if (m.ev === 'fmt') { this.log.info(`stopa ${t.id}: zariadenie ${m.rate} Hz, ${m.ch} ${m.ch === 1 ? 'kanál' : m.ch < 5 ? 'kanály' : 'kanálov'}, ${m.float ? 'float' : m.bits + '-bit'}, prevod robí LookAtThis (nie Windows)`); return; }
    if (m.ev === 'epoch') { this.log.info(`stopa ${t.id}: zarovnaná na spoločný začiatok (+${m.shift} ms)`); return; }
    if (m.ev === 'fallback') { this.log.warn(`stopa ${t.id}: Windows nevie zachytiť zvuk bez ${m.name}, beriem celý výstup zariadenia`); return; }
    if (m.ev === 'bound') {
      tr.status = 'bound'; tr.name = m.name; tr.how = m.how;
      // hra spustená až počas nahrávky: zapíš ju, nech ju má aj nahrávka obnovená po páde
      if (t.id === 'game' && this.recording && !this.recording.game) { this.recording.game = this.gameName(); this.writeRecMeta(); }
      this.emit('track', { id: t.id, ...tr, deviceId: m.id });
    } else if (m.ev === 'missing' || m.ev === 'lost') {
      if (tr.status !== 'missing') { tr.status = 'missing'; tr.name = m.name || tr.name; this.emit('track', { id: t.id, ...tr }); }
    } else if (m.ev === 'error') {
      this.log.warn(`fxaudio ${t.id}: ${m.name} ${m.how}`);
      tr.status = 'error'; tr.how = m.how; this.emit('track', { id: t.id, ...tr });
    }
  }

  killHelpers() { for (const h of this.helpers) { try { h.kill(); } catch (e) { } } this.helpers = []; }

  /* PC sa prebudilo zo spánku: buffer radšej začni nanovo, aby v ňom nezostala diera v čase.
     Počas nahrávania sa nič nerobí (nahrávka sa nesmie pretrhnúť). */
  afterResume() {
    if (!this.proc || !this.wanted || this.recording) return;
    this.log.info('PC sa prebudilo, reštartujem buffer');
    try { this.proc.kill(); } catch (e) { }
  }

  // PC sa odomkol / prebudil: keď čakáme na obrazovku, neskúšaj až o 10 s, ale hneď
  wake() {
    if (!(this.waiting || this.broken) || !this.wanted || this.proc || this.starting) return;
    this.waitN = 0;
    this.startIn(800);
  }

  async stop() {
    this.wanted = false; this.gen++;
    clearTimeout(this.startTimer); this.startTimer = null; this.waiting = false; this.broken = false;
    const p = this.proc;
    if (p) {
      try { p.stdin.write('q'); } catch (e) { }
      await Promise.race([new Promise(r => p.once('close', r)), sleep(3000)]);
      if (this.proc === p) { try { p.kill(); } catch (e) { } }
    }
    this.killHelpers();
    this.setState('off');
  }

  async restart(settings) {
    if (this.recording || this.stopping) { this.settings = settings; this.restartAfter = true; return false; } // počas nahrávania nemeníme za behu, prejaví sa hneď po ňom
    this.restartAfter = false;
    const was = this.wanted || this.proc;
    await this.stop();
    this.fails = 0;
    this.removeOld();
    if (was) await this.start(settings);
    return true;
  }

  setState(st) { this.state = st; this.emit('state', this.status()); }

  status() {
    return {
      state: this.state, error: this.error, encoder: this.encoderUsed, canSave: this.canSave(),
      recording: this.recording ? { since: this.recording.since } : null,
      tracks: this.tracks, buffered: this.bufferedSeconds(), effective: this.effective || null, hdr: !!this.hdrInfo
    };
  }

  /* ---------- segmenty ---------- */
  segments(dir = this.dir) {
    if (!dir) return [];
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /^seg\d+\.ts$/.test(f)); } catch (e) { return []; }
    return files.map(f => ({ f, idx: Number(f.slice(3, -3)), dir })).sort((a, b) => a.idx - b.idx);
  }
  /* koľko sekúnd je v buffri: podľa skutočného času od štartu ffmpeg (po 1 s), nie po 2-s segmentoch */
  bufferedSeconds() {
    if (!this.proc || !this.liveSince) return 0;
    return Math.min(Math.floor((Date.now() - this.liveSince) / 1000), (this.settings && this.settings.bufferSeconds) || 60);
  }
  clean() {
    if (this.recording) this.secureRec(false);
    const bufS = (this.settings && this.settings.bufferSeconds) || 60;
    // predošlé behy: kým ich môže potrebovať clip (aktuálny beh je kratší ako buffer) alebo nahrávka
    const live = this.liveSince ? (Date.now() - this.liveSince) / 1000 : 0;
    this.past = this.past.filter(pb => {
      const usedByRec = this.recording && this.recording.parts.some(x => x.dir === pb.dir);
      const need = usedByRec || (live < bufS + 10 && Date.now() - pb.endedAt < (bufS + 60) * 1000);
      if (!need) { try { fs.rmSync(pb.dir, { recursive: true, force: true }); } catch (e) { } this.dirTracks.delete(pb.dir); }
      return need;
    });
    const segs = this.segments(); if (!segs.length) return;
    const keep = Math.ceil(bufS / SEG) + 2;
    const maxIdx = segs[segs.length - 1].idx;
    const rp = this.recording && this.recording.parts.find(x => x.dir === this.dir);
    for (const s of segs) {
      if (s.idx >= maxIdx - keep) continue;
      if (rp && s.idx >= rp.startIdx) continue;
      try { fs.unlinkSync(path.join(this.dir, s.f)); } catch (e) { }
    }
  }
  removeOld() {
    if (!this.recording) { this.past = []; }
    const keepDirs = new Set([this.proc ? this.dir : null, ...(this.recording ? this.recording.parts.map(x => x.dir) : [])].filter(Boolean));
    try {
      for (const d of fs.readdirSync(this.tmpRoot)) {
        const p = path.join(this.tmpRoot, d);
        if (!keepDirs.has(p) && !this.pins.has(p)) fs.rmSync(p, { recursive: true, force: true });
      }
    } catch (e) { }
  }

  /* ---------- nahrávka: bezpečná kópia segmentov ----------
     Každá časť nahrávky (beh bufferu) má v recRoot\<začiatok>\p<N>\ pevné odkazy na svoje segmenty. Pevný odkaz
     nezaberá miesto navyše a súbor prežije, aj keď ho niečo v Teme zmaže (iný program, čistenie disku, chyba).
     Na inom disku (Temp a AppData na rôznych jednotkách) sa segment skopíruje. */
  addRecPart(dir, startIdx) {
    const r = this.recording; if (!r) return;
    const n = r.parts.length, keep = path.join(r.keepDir, 'p' + n);
    try { fs.mkdirSync(keep, { recursive: true }); } catch (e) { }
    const order = this.dirTracks.get(dir) || this.trackOrder || [];
    r.parts.push({ dir, startIdx, keep, ids: order.map(t => t.id).join('|'), lastIdx: startIdx - 1, done: new Set() });
    this.dirTracks.set(keep, order);
    this.writeRecMeta();
  }
  writeRecMeta() {
    const r = this.recording; if (!r) return;
    try {
      fs.writeFileSync(path.join(r.keepDir, 'rec.json'), JSON.stringify({
        since: r.since, game: r.game || '', mix: !!(this.settings && this.settings.mixTrack),
        parts: r.parts.map(pt => ({ keep: path.basename(pt.keep), tracks: (this.dirTracks.get(pt.keep) || []).map(t => ({ id: t.id, name: t.name, without: t.without || '' })) }))
      }));
    } catch (e) { }
  }
  secureRec(final) {
    const r = this.recording; if (!r) return;
    for (const pt of r.parts) {
      const segs = this.segments(pt.dir).filter(x => x.idx >= pt.startIdx);
      // odložené segmenty zmizli z priečinka behu: niečo maže dočasné súbory (zapíš to, nech sa dá dohľadať čo)
      if (pt.done.size) {
        const have = new Set(segs.map(x => x.idx)); let gone = 0;
        for (const i of pt.done) if (!have.has(i)) gone++;
        if (gone > (pt.goneLogged || 0) + 5) { pt.goneLogged = gone; this.log.warn(`nahrávka: z ${pt.dir} zmizlo ${gone} segmentov (nahrávka je v bezpečnej kópii, nič nechýba)`); }
      }
      // posledný segment bežiaceho behu sa ešte zapisuje → ten až nabudúce (alebo pri zastavení)
      const open = !final && pt.dir === this.dir && this.proc ? (segs.length ? segs[segs.length - 1].idx : -1) : -1;
      for (const sg of segs) {
        if (sg.idx === open || pt.done.has(sg.idx)) continue;
        const src = path.join(pt.dir, sg.f), dst = path.join(pt.keep, sg.f);
        try { fs.linkSync(src, dst); }
        catch (e) {
          if (e.code === 'EEXIST') { /* už je */ }
          else if (e.code === 'ENOENT') continue;
          else { try { fs.copyFileSync(src, dst); } catch (x) { this.log.warn(`nahrávka: segment ${sg.f} sa nedal odložiť: ${x.message}`); continue; } }
        }
        // diera v poradí = niečo segmenty zmazalo skôr, než sme ich stihli odložiť (nemalo by sa stať)
        if (sg.idx > pt.lastIdx + 1 && pt.lastIdx >= pt.startIdx - 1 && pt.done.size) this.log.warn(`nahrávka: v časti ${path.basename(pt.keep)} chýbajú segmenty ${pt.lastIdx + 1}–${sg.idx - 1} (niekto ich zmazal z ${pt.dir})`);
        try { r.bytes = (r.bytes || 0) + fs.statSync(dst).size; } catch (e) { } // koľko miesta bude treba na uloženie
        pt.done.add(sg.idx); if (sg.idx > pt.lastIdx) pt.lastIdx = sg.idx;
      }
    }
  }
  /* segmenty jednej časti z bezpečnej kópie (a čo by tam chýbalo, z priečinka behu) */
  recSegments(pt) {
    const map = new Map();
    for (const sg of this.segments(pt.keep)) map.set(sg.idx, sg);
    for (const sg of this.segments(pt.dir)) if (sg.idx >= pt.startIdx && !map.has(sg.idx)) map.set(sg.idx, sg);
    return [...map.values()].sort((a, b) => a.idx - b.idx);
  }

  /* klip sa skladá pár sekúnd a buffer pritom beží ďalej a staré segmenty maže. Pri pomalom disku by zmizli skôr, než sa
     prečítajú, a v klipe by bola diera → pevné odkazy ich podržia (bez miesta navyše), kým klip nie je hotový. */
  pin(segs) {
    const from = segs[0].dir, dir = path.join(this.tmpRoot, `pin-${Date.now()}-${path.basename(from)}`);
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return { segs, free() { } }; }
    this.pins.add(dir);
    this.dirTracks.set(dir, this.dirTracks.get(from) || this.trackOrder || []);
    const out = segs.map(sg => { try { fs.linkSync(path.join(sg.dir, sg.f), path.join(dir, sg.f)); return { ...sg, dir }; } catch (e) { return sg; } });
    return { dir, segs: out, free: () => { this.pins.delete(dir); this.dirTracks.delete(dir); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } } };
  }

  /* ktoré stopy idú do prvej stopy „Mix“ (id), [] = mix netreba */
  mixOf(order) {
    const sys = order.find(t => t.id === 'system');
    return Mix.mixIds(order.map(t => t.id), !!(sys && sys.without));
  }

  /* poskladaj segmenty do mp4: TS sa dá spojiť za sebou bajt po bajte, tak ich len pošleme ffmpegu do stdin */
  async mux(segs, outPath, meta, part) {
    const s = this.settings;
    const sdir = (segs[0] && segs[0].dir) || this.dir;
    const order = this.dirTracks.get(sdir) || this.trackOrder || [];
    const names = order.map(t => t.name);
    // Systém bez hlasového chatu → do mixu ide chat zvlášť; mix sa robí aj bez mikrofónu alebo bez Systému
    const mix = s.mixTrack ? this.mixOf(order) : [];
    const files = segs.map(sg => path.join(sg.dir || this.dir, sg.f)), first = files.find(f => fs.existsSync(f)), frag = !!first && isFrag(first);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-probesize', '50M', '-analyzeduration', '10M', '-f', frag ? 'mp4' : 'mpegts', '-i', 'pipe:0'];
    if (mix.length) {
      const ins = mix.map(id => order.findIndex(t => t.id === id));
      args.push('-filter_complex', `${ins.map(i => `[0:a:${i}]`).join('')}amix=inputs=${ins.length}:duration=longest:normalize=0[mix]`,
        '-map', '0:v', '-map', '[mix]', '-map', '0:a?', '-c', 'copy', '-c:a:0', 'aac', '-b:a:0', '192k');
      names.unshift(Mix.mixTitle(mix));
    } else args.push('-map', '0', '-c', 'copy');
    // mp4 si názov stopy drží v handler_name (to čítajú DaVinci, Premiere aj prehrávače)
    names.forEach((n, i) => args.push(`-metadata:s:a:${i}`, `title=${n}`, `-metadata:s:a:${i}`, `handler_name=${n}`));
    if (names.length) args.push('-disposition:a:0', 'default');
    args.push('-metadata', `comment=LookAtThis${meta && meta.game ? ' · ' + meta.game : ''}`, '-avoid_negative_ts', 'make_zero');
    // hlavička súboru má byť na začiatku (rýchle otvorenie, web). „faststart“ kvôli tomu celý súbor po zápise ešte raz prečíta
    // a prepíše, na pomalom disku to klip zdrží o mnoho sekúnd. Preto si pre ňu miesto vyhradíme vopred a zapisujeme raz.
    // Odhad je s veľkou rezervou (32 B na snímku/paket); keby nestačil, ffmpeg skončí chybou a ide sa cez faststart.
    const secs = segs.length * SEG + 20, fps = Math.max(60, Number(s && s.fps) || 60);
    const moov = Math.round(secs * 32 * (fps + 48 * (order.length + 1)) + 65536);
    let missing = 0;
    const go = tail => run(this.ffmpeg, [...args, ...tail, outPath], {
      stdio: ['pipe', 'ignore', 'pipe'],
      feed: p => feedSegs(p, files, frag, () => { missing++; })
    });
    let r = await go(part ? [] : ['-moov_size', String(moov)]);
    if (r.code !== 0) {
      this.log.warn('skladanie: ' + (lastLine(r.err) || 'kód ' + r.code) + ', skúšam znova');
      missing = 0;
      r = await go(['-movflags', '+faststart']);
    }
    if (missing) this.log.warn(`skladanie: ${missing} z ${segs.length} segmentov na disku chýbalo`);
    if (r.code !== 0) { try { fs.unlinkSync(outPath); } catch (e) { } }
    if (r.code !== 0) throw new Error(lastLine(r.err) || 'Skladanie klipu zlyhalo');
    return outPath;
  }

  /* časti z rôznych behov bufferu → jeden súbor (concat bez prekódovania). Pri chybe vráti false (časti ostanú). */
  async joinParts(parts, outPath) {
    // iné rozlíšenie alebo enkodér (hra prepla režim, záložné nahrávanie) by sa „spojilo“ do súboru s pokazeným obrazom
    const inf = []; for (const f of parts) inf.push(await probe(this.ffmpeg, f));
    const a = inf[0];
    if (inf.some(b => b.width !== a.width || b.height !== a.height || b.vcodec !== a.vcodec || b.matrix !== a.matrix || b.audio !== a.audio || Math.abs(b.fps - a.fps) > 5)) {
      this.log.warn('časti majú iný obraz, nespájam: ' + inf.map(b => `${b.vcodec} ${b.width}×${b.height} ${b.fps} fps`).join(' | '));
      return false;
    }
    const list = outPath.replace(/\.mp4$/i, '.parts.txt');
    fs.writeFileSync(list, parts.map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const moov = Math.round((inf.reduce((x, b) => x + b.duration, 0) + 20) * 32 * (Math.max(60, a.fps) + 48 * (a.audio + 1)) + 65536);
    const go = tail => run(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0', '-c', 'copy', '-avoid_negative_ts', 'make_zero', ...tail, outPath]);
    let r = await go(['-moov_size', String(moov)]);
    if (r.code !== 0) r = await go(['-movflags', '+faststart']);
    try { fs.unlinkSync(list); } catch (e) { }
    if (r.code !== 0) { this.log.warn('spájanie častí zlyhalo: ' + lastLine(r.err)); try { fs.unlinkSync(outPath); } catch (e) { } return false; }
    return true;
  }
  /* spoj časti do o.path (cez rozpracovaný súbor); o.path je potom skutočná cesta */
  async joinTo(files, o) {
    const part = Partial.partOf(o.path);
    if (!await this.joinParts(files, part)) return false;
    o.path = await Partial.finish(part, o.path);
    return true;
  }
  /* rovnaké stopy v oboch behoch = časti sa dajú spojiť */
  sameTracks(a, b) {
    const x = (this.dirTracks.get(a) || []).map(t => t.id).join('|'), y = (this.dirTracks.get(b) || []).map(t => t.id).join('|');
    return x === y;
  }

  /* posledných pár sekúnd dvoch stôp ako 16-bit mono PCM (na synchronizáciu tlieskaním) */
  async grabTracks(seconds, ids) {
    if (!this.proc || this.state !== 'on') throw new Error('Buffer nebeží');
    const order = this.trackOrder || [];
    const idx = ids.map(id => order.findIndex(t => t.id === id));
    if (idx.some(i => i < 0)) throw new Error(`Zapni stopu ${ids.map((id, k) => idx[k] < 0 ? ({ system: 'Systém', mic: 'Mikrofón' }[id] || id) : '').filter(Boolean).join(' a ')}`);
    const segs = this.segments().slice(-(Math.ceil(seconds / SEG) + 2));
    const tmp = path.join(this.tmpRoot, 'calib-' + Date.now());
    fs.mkdirSync(tmp, { recursive: true });
    const outs = ids.map((id, k) => path.join(tmp, `${k}.raw`));
    const files = segs.map(sg => path.join(this.dir, sg.f)), frag = files.length > 0 && isFrag(files[0]);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', frag ? 'mp4' : 'mpegts', '-i', 'pipe:0'];
    idx.forEach((i, k) => args.push('-map', `0:a:${i}`, '-ac', '1', '-ar', '48000', '-f', 's16le', outs[k]));
    try {
      const r = await run(this.ffmpeg, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
        feed: p => feedSegs(p, files, frag)
      });
      if (r.code !== 0) throw new Error(lastLine(r.err) || 'Čítanie stôp zlyhalo');
      return outs.map(f => { const b = fs.readFileSync(f); return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1))); });
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }
  }

  /* pekný názov hry, ktorú práve chytá stopa Hra */
  gameName() {
    const g = this.tracks.game;
    return g && g.status === 'bound' ? safeName(Games.pretty(g.name, (this.settings && this.settings.gameNames) || {}, this.detectedMap)) : '';
  }
  outName(dir, prefix) {
    // pekný názov hry do súboru: „VALORANT 2026-…“ namiesto „VALORANT-Win64-Shipping 2026-…“
    const game = this.gameName();
    const base = `${game || prefix} ${stamp()}`;
    let p = path.join(dir, base + '.mp4'), k = 2;
    while (fs.existsSync(p) || fs.existsSync(Partial.partOf(p))) p = path.join(dir, `${base} (${k++}).mp4`);
    return { path: p, game };
  }

  /* vyber segmenty podľa SKUTOČNÝCH časov v nich (nie len podľa počtu): vezmeme najnovší súvislý úsek a zastavíme sa
     pri diere v čase (spánok PC) alebo pri zaseknutom segmente (obraz stál, kým zvuk bežal) */
  selectSegments(segs, want, n) {
    const cand = segs.slice(-(n + 4));
    const info = cand.map(sg => TS.range(path.join(sg.dir || this.dir, sg.f)));
    const res = { pick: segs.slice(-n), seconds: 0, suspicious: false, notes: [] };
    const bad = r => !r || r.vFirst == null || r.vLast == null;
    // segment má mať ~2 s obrazu a zvuk len o chvíľu pred ním/za ním; hranice sú voľné (hitch hry nesmie clip zbytočne skrátiť)
    const stuck = r => r.vLast - r.vFirst > 8 || (r.aLast != null && TS.diff(r.vLast, r.aLast) > 8);
    // najnovší použiteľný segment. Prázdny čerstvý súbor na konci je normálny. Zaseknutý segment (obraz stál, zvuk bežal
    // minúty) preskočíme: po zaseknutí už nie je čo nahrať, a keby sme ho vzali, clip by mal desiatky minút
    let last = cand.length - 1;
    while (last >= 0 && (bad(info[last]) || stuck(info[last]))) {
      const r = info[last];
      if (!(last === cand.length - 1 && (!r || r.size < 65536))) {
        res.suspicious = true;
        res.notes.push(bad(r) ? `segment ${cand[last].idx} sa nedá prečítať` : `segment ${cand[last].idx} je zaseknutý (obraz ${(r.vLast - r.vFirst).toFixed(1)} s, zvuk o ${Math.round(TS.diff(r.vLast, r.aLast == null ? r.vLast : r.aLast))} s ďalej)`);
      }
      last--;
    }
    if (last < 0) { res.suspicious = true; return res; }
    const L = info[last];
    const chain = [last];
    let head = L;
    for (let i = last - 1; i >= 0 && chain.length < n; i--) {
      const r = info[i];
      if (!r || r.vFirst == null || r.vLast == null) { res.suspicious = true; res.notes.push(`segment ${cand[i].idx} sa nedá prečítať`); break; }
      if (stuck(r)) { res.suspicious = true; res.notes.push(`segment ${cand[i].idx} je zaseknutý (${(r.vLast - r.vFirst).toFixed(1)} s obrazu)`); break; }
      const gap = TS.diff(r.vLast, head.vFirst);
      if (gap > 10 || gap < -10) { res.suspicious = true; res.notes.push(`diera v čase ${Math.round(gap)} s pred segmentom ${cand[i + 1].idx}`); break; }
      chain.unshift(i); head = r;
    }
    res.pick = chain.map(i => cand[i]);
    res.seconds = Math.max(0, TS.diff(head.vFirst, L.vLast)) + 0.04;
    return res;
  }

  /* dĺžka obrazu v súbore (sekundy): prejde ho bez prekódovania a prečíta čas z výpisu ffmpeg */
  async videoSeconds(file) {
    const r = await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']);
    let m, last = 0; const re = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;
    while ((m = re.exec(r.err))) last = (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
    return last;
  }

  /* poistka: clip je oveľa dlhší ako buffer → skús ho skrátiť rôznymi spôsobmi a každý výsledok over */
  async fixLongClip(file, dur, want) {
    const limit = want + 3 * SEG + 4, tmp = file.replace(/\.mp4$/i, '.tmp.mp4');
    const vdur = await this.videoSeconds(file).catch(() => 0);
    this.log.warn(`clip: celkovo ${Math.round(dur)} s, z toho obraz ${Math.round(vdur)} s (buffer ${want} s)`);
    const tries = [];
    // obraz je krátky, len zvuk (alebo diera) ho natiahla → nechaj začiatok súboru, kde je obraz
    if (vdur > 0 && vdur <= limit) tries.push(['-t', String(vdur + 0.5), '-i', file]);
    tries.push(['-sseof', String(-(want + SEG)), '-i', file]);
    if (vdur > want + SEG) tries.push(['-ss', String(Math.max(0, vdur - want - SEG)), '-i', file]);
    for (const a of tries) {
      const args = ['-hide_banner', '-loglevel', 'error', '-y'];
      // -t patrí k výstupu (za -i), -ss a -sseof ku vstupu (pred -i)
      if (a[0] === '-t') args.push('-i', file, '-t', a[1]); else args.push(a[0], a[1], '-i', file);
      args.push('-map', '0', '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', tmp);
      const r = await run(this.ffmpeg, args);
      if (r.code === 0 && fs.existsSync(tmp)) {
        const i2 = await probe(this.ffmpeg, tmp).catch(() => null);
        if (i2 && i2.duration > 0 && i2.duration <= limit && i2.width > 0) {
          try { fs.renameSync(tmp, file); return i2.duration; } catch (e) { }
        }
      }
      try { fs.unlinkSync(tmp); } catch (e) { }
    }
    return 0;
  }

  /* behy bufferu, z ktorých sa dá skladať klip, od najstaršieho; posledný môže ešte bežať */
  runs() {
    const list = this.past.map(p => ({ dir: p.dir, endedAt: p.endedAt }));
    if (this.dir && this.dir !== this._pastPushed) list.push({ dir: this.dir, endedAt: this.proc ? 0 : this.endedAt || Date.now() });
    return list.map(x => ({ ...x, startedAt: Number(path.basename(x.dir)) || 0, segs: this.segments(x.dir) })).filter(x => x.segs.length);
  }
  /* dá sa uložiť klip? Áno aj vtedy, keď sa buffer práve reštartuje: to pred reštartom je stále na disku */
  canSave() {
    if (this.proc && this.state === 'on') return true;
    if (!this.wanted) return false;
    const r = this.runs(), last = r[r.length - 1];
    return !!last && (!last.endedAt || Date.now() - last.endedAt < 90000);
  }

  async saveClip(dir, seconds) {
    if (!this.canSave()) throw new Error(this.state === 'starting' ? 'Buffer sa ešte rozbieha' : this.state === 'waiting' ? 'Buffer čaká na obrazovku (PC bol zamknutý)' : 'Buffer nebeží');
    const t0 = Date.now();
    fs.mkdirSync(dir, { recursive: true });
    const o = this.outName(dir, 'Clip');
    const part = Partial.partOf(o.path); // na konečné meno sa premenuje až hotový a skontrolovaný klip
    // disk s klipmi môže spať: zobuď ho hneď, kým sa čaká na posledné snímky (a do logu, ako dlho to trvalo)
    let diskMs = 0;
    const wake = (async () => { const h = await fs.promises.open(part, 'w'); try { await h.write('0'); await h.sync(); } finally { await h.close(); } })()
      .then(() => { diskMs = Date.now() - t0; }, e => { this.log.warn('clip: disk s klipmi: ' + e.message); });
    // počkaj chvíľu, aby sa do segmentu dostali aj posledné snímky pred stlačením
    await sleep(400);
    const want = Math.min(seconds || this.settings.bufferSeconds || 60, this.settings.bufferSeconds || 60);
    // od najnovšieho behu dozadu: keď sa buffer medzitým reštartoval, chýbajúci začiatok je v predošlých behoch
    const runs = this.runs(), parts = [], notes = [];
    let rest = want;
    for (let i = runs.length - 1; i >= 0 && rest > (parts.length ? SEG : 0); i--) {
      const rn = runs[i], next = parts[0];
      if (next && (next.startedAt - rn.endedAt > 60000 || !this.sameTracks(rn.dir, next.dir))) break;
      const n = Math.ceil(rest / SEG) + 1, sel = this.selectSegments(rn.segs, rest, n);
      notes.push(...sel.notes);
      if (!sel.pick.length || (!sel.seconds && (next || i > 0))) continue; // beh sa ešte len rozbehol
      const p = this.pin(sel.pick);
      const secs = sel.seconds || sel.pick.length * SEG;
      parts.unshift({ dir: rn.dir, startedAt: rn.startedAt, pin: p, secs });
      rest -= secs;
      if (sel.pick[0].idx > 1) break; // začiatok behu už v bufferi nie je, alebo je pred ním diera
    }
    try {
      if (!parts.length) throw new Error('Buffer je zatiaľ prázdny');
      const count = parts.reduce((a, p) => a + p.pin.segs.length, 0);
      if (notes.length) this.log.warn(`clip: segmenty nenadväzujú (${notes.join('; ')}), beriem ${count} súvislých`);
      const t1 = Date.now();
      await wake;
      const t2 = Date.now();
      if (parts.length === 1) await this.mux(parts[0].pin.segs, part, o);
      else {
        // časti sa skladajú v dočasnom priečinku, na disk s klipmi sa zapíše až hotový celok
        const files = [];
        const work = path.join(this.tmpRoot, 'pin-join-' + Date.now());
        this.pins.add(work);
        try {
          fs.mkdirSync(work, { recursive: true });
          for (let i = 0; i < parts.length; i++) {
            const f = path.join(work, i + '.mp4');
            // useknutý kúsok z rýchlych reštartov sa nemusí dať zložiť; kvôli nemu nesmie padnúť celý klip
            try { await this.mux(parts[i].pin.segs, f, o, true); files.push(f); parts[i].file = f; } catch (e) { this.log.warn('clip: časť z predošlého behu vynechaná: ' + e.message); }
          }
          if (!files.length) throw new Error('Skladanie klipu zlyhalo');
          const joined = await this.joinParts(files, part);
          this.log.info(`clip: ${files.length} časti cez reštart bufferu (${parts.map(p => Math.round(p.secs) + ' s').join(' + ')})${joined ? '' : ', ostávajú zvlášť'}`);
          if (!joined) {
            // spojiť sa nedajú → nič nezahoď, ulož ich vedľa seba (najnovšia je hlavný klip)
            for (let i = 0; i < files.length; i++) i === files.length - 1 ? await fs.promises.copyFile(files[i], part)
              : await Partial.writeVia(o.path.replace(/\.mp4$/i, ` (časť ${i + 1}).mp4`), p => fs.promises.copyFile(files[i], p));
          }
        } finally { this.pins.delete(work); try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { } }
      }
      const t3 = Date.now();
      let secs = Math.round(parts.reduce((a, p) => a + p.secs, 0)), outSize = 0;
      // kontrola výsledného súboru: dĺžka musí sedieť s bufferom (obraz bez zvuku, diera, spánok…), inak ho skrátime
      try {
        const info = await probe(this.ffmpeg, part);
        if (info.duration > want + 3 * SEG + 4) {
          this.log.warn(`klip mal ${Math.round(info.duration)} s namiesto ~${want} s, skracujem`);
          const fixed = await this.fixLongClip(part, info.duration, want);
          if (fixed) secs = Math.round(fixed); else this.log.error('clip: dĺžku sa nepodarilo opraviť, súbor ostáva tak, ako je');
        } else if (info.duration) secs = Math.round(info.duration);
      } catch (e) { this.log.warn('kontrola klipu: ' + e.message); }
      o.path = await Partial.finish(part, o.path);
      try { outSize = fs.statSync(o.path).size; } catch (e) { }
      this.log.info(`clip: ${secs} s (${count} segmentov, ${Math.round(outSize / 1e6)} MB), výber ${t1 - t0} ms, disk ${diskMs} ms, skladanie ${t3 - t2} ms (${Math.round(outSize / 1e3 / Math.max(1, t3 - t2))} MB/s), spolu ${Date.now() - t0} ms${notes.length ? ', POZOR: ' + notes.join('; ') : ''}`);
      return { path: o.path, game: o.game, seconds: secs };
    } catch (e) {
      await wake;
      try { fs.unlinkSync(part); } catch (x) { }
      throw e;
    } finally { for (const p of parts) p.pin.free(); }
  }

  startRecording() {
    if (this.recStarting) return this.recStarting;
    this.recStarting = this._startRecording().finally(() => { this.recStarting = null; });
    return this.recStarting;
  }
  async _startRecording() {
    if (this.recording) return;
    if (!this.proc) {
      const was = this.wanted;
      await this.start(this.settings);
      for (let i = 0; i < 60 && this.state !== 'on'; i++) await sleep(250);
      if (this.state !== 'on') { const msg = this.error; if (!was) await this.stop(); throw new Error(msg || 'Nahrávanie sa nepodarilo spustiť'); }
    }
    const segs = this.segments(), since = Date.now();
    this.recording = { parts: [], since, keepDir: path.join(this.recRoot, String(since)), game: this.gameName() };
    try { fs.mkdirSync(this.recording.keepDir, { recursive: true }); } catch (e) { this.log.warn('nahrávka: bezpečný priečinok', e.message); }
    this.addRecPart(this.dir, segs.length ? segs[segs.length - 1].idx : 0);
    this.setState(this.state);
  }

  dropRec(rec) {
    try { fs.rmSync(rec.keepDir, { recursive: true, force: true }); } catch (e) { }
    for (const pt of rec.parts) this.dirTracks.delete(pt.keep);
  }
  /* appka spadla (alebo PC zhaslo) počas nahrávania: bezpečná kópia ostala → poskladaj z nej nahrávku */
  async recoverRecordings(outDir) {
    const found = [];
    let dirs = []; try { dirs = fs.readdirSync(this.recRoot); } catch (e) { return found; }
    for (const d of dirs) {
      const kd = path.join(this.recRoot, d);
      if (this.recording && this.recording.keepDir === kd) continue;
      let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(kd, 'rec.json'), 'utf8')); } catch (e) { }
      if (!this.settings) this.settings = { mixTrack: !!(meta && meta.mix) };
      const parts = ((meta && meta.parts) || []).map(p => ({ keep: path.join(kd, p.keep), tracks: p.tracks || [] })).filter(p => this.segments(p.keep).length);
      if (!parts.length) { try { fs.rmSync(kd, { recursive: true, force: true }); } catch (e) { } continue; }
      try {
        fs.mkdirSync(outDir, { recursive: true });
        const when = new Date(Number(meta.since) || Date.now()), pad = n => String(n).padStart(2, '0');
        const base = path.join(outDir, `Obnovená nahrávka ${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}-${pad(when.getMinutes())}-${pad(when.getSeconds())}`);
        const files = [];
        for (let i = 0; i < parts.length; i++) {
          this.dirTracks.set(parts[i].keep, parts[i].tracks);
          const f = parts.length > 1 ? `${base} (časť ${i + 1}).mp4` : `${base}.mp4`;
          files.push(await Partial.writeVia(f, p => this.mux(this.segments(parts[i].keep), p, { game: meta.game || '' })));
        }
        let out = files[0]; const whole = { path: `${base}.mp4` };
        if (files.length > 1 && parts.every(p => p.tracks.map(t => t.id).join('|') === parts[0].tracks.map(t => t.id).join('|')) && await this.joinTo(files, whole)) {
          for (const f of files) try { fs.unlinkSync(f); } catch (e) { }
          out = whole.path;
        }
        this.log.warn(`nahrávka obnovená po páde: ${out}`);
        found.push({ path: out, seconds: parts.reduce((a, p) => a + this.segments(p.keep).length, 0) * SEG, since: Number(meta.since) || 0, game: meta.game || '' });
        fs.rmSync(kd, { recursive: true, force: true });
      } catch (e) { this.log.warn('obnova nahrávky zlyhala', kd, e.message); }
      for (const p of parts) this.dirTracks.delete(p.keep);
    }
    return found;
  }

  /* zastav a ulož nahrávku. Druhé volanie počas ukladania (dvojklik, ukončenie appky) počká na to prvé a nič neuloží dvakrát. */
  stopRecording(dir) {
    if (this.stopping) return this.stopping;
    if (!this.recording) return Promise.resolve(null);
    this.stopping = this._stopRecording(dir).finally(() => {
      this.stopping = null;
      // nastavenia zmenené počas nahrávania: teraz ich už môžeme použiť
      if (this.restartAfter) {
        this.restartAfter = false;
        if (this.wanted && !this.closing && this.settings && this.settings.bufferEnabled !== false) { this.log.info('používam nastavenia zmenené počas nahrávania'); this.restart(this.settings).catch(e => this.log.warn('reštart po nahrávke: ' + e.message)); }
      }
    });
    return this.stopping;
  }
  async _stopRecording(dir) {
    const rec = this.recording;
    await sleep(400);
    this.secureRec(true);
    // nahrávka môže mať viac častí (buffer sa medzitým reštartoval): každú poskladaj zvlášť a potom ich spoj
    const withSegs = rec.parts.map(pt => ({ pt, segs: this.recSegments(pt) })).filter(x => x.segs.length);
    const parts = withSegs.map(x => x.segs);
    const secs = (Date.now() - rec.since) / 1000, got = parts.reduce((a, x) => a + x.length, 0) * SEG;
    this.log.info(`nahrávka: ${Math.round(secs)} s, v segmentoch ${got} s (${withSegs.map(x => `${path.basename(x.pt.keep)}: ${x.segs.length}`).join(', ')})`);
    if (got < secs - 30) this.log.warn(`nahrávka: chýba ${Math.round(secs - got)} s (reštarty bufferu alebo zmazané segmenty)`);
    this.recording = null;
    this.setState(this.state);
    fs.mkdirSync(dir, { recursive: true });
    const o = this.outName(dir, 'Nahrávka');
    if (parts.length <= 1) {
      if (!parts.length) { this.dropRec(rec); throw new Error('Nahrávka je prázdna'); }
      o.path = await Partial.writeVia(o.path, p => this.mux(parts[0], p, o));
    } else {
      this.log.info(`nahrávka: ${parts.length} časti (buffer sa medzičasom reštartoval), spájam`);
      const files = [];
      for (let i = 0; i < parts.length; i++) {
        files.push(await Partial.writeVia(o.path.replace(/\.mp4$/i, ` (časť ${i + 1}).mp4`), p => this.mux(parts[i], p, o)));
      }
      // rovnaké stopy podľa toho, čo si časť pamätá (priečinok behu už môže byť preč)
      const same = withSegs.every(x => x.pt.ids === withSegs[0].pt.ids);
      if (same && await this.joinTo(files, o)) { for (const f of files) try { fs.unlinkSync(f); } catch (e) { } }
      else {
        this.log.warn(`nahrávka: časti sa nedali spojiť (${same ? 'spájanie zlyhalo' : 'iné stopy'}), ostávajú ako samostatné súbory`);
        this.dropRec(rec);
        return { path: files[files.length - 1], parts: files, game: o.game, seconds: Math.round((Date.now() - rec.since) / 1000) };
      }
    }
    this.dropRec(rec);
    this.clean();
    return { path: o.path, game: o.game, seconds: Math.round((Date.now() - rec.since) / 1000) };
  }
}

function lastLine(s) {
  const lines = String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return lines[lines.length - 1] || '';
}

/* ---------- jednorazové veci pre knižnicu ---------- */
async function thumbnail(ffmpeg, file, out) {
  const r = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', out], { low: true });
  // pri videu kratšom ako 1 s skončí ffmpeg bez chyby, ale obrázok nevyrobí → pozeráme sa na súbor, nie na kód
  const made = () => { try { return fs.statSync(out).size > 0; } catch (e) { return false; } };
  if (r.code === 0 && made()) return true;
  const r2 = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', out], { low: true });
  return r2.code === 0 && made();
}
async function probe(ffmpeg, file) {
  // výpis o súbore môže byť dlhý (film s desiatkami titulkov); dôležité veci sú na jeho začiatku, tak ho neskracujeme
  const r = await run(ffmpeg, ['-hide_banner', '-i', file], { keep: 1e6 });
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.err);
  const audio = (r.err.match(/Stream #0:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?: Audio/g) || []).length;
  const acodecs = [...r.err.matchAll(/Stream #0:\d+[^\n]*?: Audio: ([a-z0-9_]+)/g)].map(x => x[1]);
  const titles = [];
  const re = /Stream #0:\d+[^\n]*Audio[^\n]*\n(?:\s+Metadata:\s*\n(?:\s+\w+\s*:[^\n]*\n)*)?/g;
  let mm;
  while ((mm = re.exec(r.err))) { const t = /(?:title|handler_name)\s*:\s*([^\n]+)/.exec(mm[0]); const v = t ? t[1].trim() : ''; titles.push(v === 'SoundHandler' ? '' : v); }
  const vm = /Stream #0:\d+[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(r.err);
  const fm = /Stream #0:\d+[^\n]*Video:[^\n]*?(\d+(?:\.\d+)?) fps/.exec(r.err);
  // HDR video: prenosová funkcia PQ (smpte2084) alebo HLG (arib-std-b67), napr. „yuv420p10le(tv, bt2020nc/bt2020/smpte2084)“
  const hdr = /Stream #0:\d+[^\n]*Video:[^\n]*(smpte2084|arib-std-b67)/.test(r.err);
  // farebná matica zo značky: „yuv420p(tv, bt470bg/unknown/unknown, progressive)“ → bt601; bez značky null
  const cm = /Stream #0:\d+[^\n]*Video:[^\n]*?\b(?:yuv|nv|p0)[a-z0-9]*\(([^)]*)\)/.exec(r.err);
  const mt = cm ? /^(bt709|bt470bg|smpte170m)$/.exec(((cm[1].split(',').find(x => /bt\d|smpte|unknown\//.test(x)) || '').split('/')[0] || '').trim()) : null; // prvá z trojice matica/farby/gama
  const matrix = mt ? (mt[1] === 'bt709' ? 'bt709' : 'bt601') : null;
  const cd = /Stream #0:\d+[^\n]*?Video: ([a-z0-9]+)/.exec(r.err);
  return { vcodec: cd ? cd[1] : '', matrix, hdr, duration: m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0, audio, acodecs, titles, width: vm ? +vm[1] : 0, height: vm ? +vm[2] : 0, fps: fm ? Math.round(parseFloat(fm[1])) : 0 };
}
/* čierne okraje v zázname (hra na inom pomere strán, napr. 16:9 na širokom monitore): vráti výrez 0–1 alebo null */
async function detectBars(ffmpeg, file) {
  const info = await probe(ffmpeg, file);
  if (!info.width || !info.height) return null;
  const st = Math.max(0, Math.min(2, (info.duration || 0) / 3));
  const r = await run(ffmpeg, ['-hide_banner', '-ss', st.toFixed(2), '-i', file, '-t', '4', '-an', '-vf', 'fps=2,cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'], { low: true });
  const all = [...String(r.err).matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  if (!all.length) return null;
  const [, w, h, x, y] = all[all.length - 1].map(Number);
  if (w < info.width * 0.2 || h < info.height * 0.2) return null;          // skoro čierny obraz: nič neorezávaj
  if (w > info.width * 0.97 && h > info.height * 0.97) return null;        // žiadne okraje
  const f = v => +v.toFixed(4);
  return { x: f(x / info.width), y: f(y / info.height), w: f(w / info.width), h: f(h / info.height) };
}
/* presný orez: video sa prekóduje (kľúčové snímky sú len každé 2 s), zvuk sa skopíruje */
async function trim(ffmpeg, file, a, b, out, enc) {
  const base = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', a.toFixed(3), '-i', file, '-t', Math.max(0.1, b - a).toFixed(3), '-map', '0', '-map_metadata', '0'];
  const tail = ['-c:a', 'copy', '-movflags', '+faststart', out];
  const encs = [];
  if (enc && enc.fam !== 'x264') encs.push(videoEncArgs(enc));
  encs.push(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p']);
  let last = '';
  for (const v of encs) {
    const r = await run(ffmpeg, [...base, ...v, ...tail]);
    if (r.code === 0) return out;
    last = lastLine(r.err);
  }
  throw new Error(last || 'Orezanie zlyhalo');
}


/* ---------- editor ---------- */
/* vytiahni každú zvukovú stopu do samostatného súboru (bez prekódovania), aby ich editor mohol hrať zvlášť */
/* výsledok sa pamätá v outDir/info.json (kľúč priečinka = cesta + čas zmeny súboru), takže pri ďalšom otvorení
   projektu netreba spúšťať ffmpeg vôbec — len sa prečítajú hotové stopy a obálky */
function readLevels(tracks) {
  return tracks.map(t => { let levels = ''; try { levels = fs.readFileSync(t.file.replace(/\.m4a$/, '.lvl')).toString('base64'); } catch (e) { } return { ...t, levels }; });
}
/* opt.fast: vráť stopy hneď, ako sú vytiahnuté, a obálky hlasitosti (priebeh zvuku na osi) dopočítaj na pozadí —
   editor si ich vyzdvihne cez trackLevels. Pri dlhých nahrávkach to bolo niekoľko sekúnd čakania navyše. */
const levelJobs = new Map(); // priečinok stôp → Promise
const hasLvl = t => fs.existsSync(t.file.replace(/\.m4a$/, '.lvl'));
async function extractTracks(ffmpeg, file, outDir, opt = {}) {
  const cacheF = path.join(outDir, 'info.json');
  try {
    const c = JSON.parse(fs.readFileSync(cacheF, 'utf8'));
    const files = Array.isArray(c.tracks) && c.tracks.every(t => { try { return fs.statSync(t.file).size > 0; } catch (e) { return false; } });
    const meta = { duration: c.duration, width: c.width, height: c.height, fps: c.fps };
    if (files && c.tracks.every(hasLvl)) return { ...meta, tracks: readLevels(c.tracks) };
    if (files && opt.fast) { startLevels(ffmpeg, outDir, c.tracks); return { ...meta, tracks: readLevels(c.tracks), levelsPending: true }; }
  } catch (e) { }
  const r0 = await extractTracksFresh(ffmpeg, file, outDir, !!opt.fast);
  try { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(cacheF, JSON.stringify({ ...r0, levelsPending: undefined, tracks: r0.tracks.map(({ levels, ...t }) => t) })); } catch (e) { }
  if (r0.levelsPending) startLevels(ffmpeg, outDir, r0.tracks);
  return r0;
}
/* obálky hlasitosti, ktoré ešte chýbajú (každá stopa raz, aj keď si ich pýta viac editorov) */
function startLevels(ffmpeg, outDir, tracks) {
  if (levelJobs.has(outDir)) return levelJobs.get(outDir);
  const job = Promise.all(tracks.map(async t => {
    const lv = t.file.replace(/\.m4a$/, '.lvl');
    if (!fs.existsSync(lv)) { try { fs.writeFileSync(lv, await envelope(ffmpeg, t.file)); } catch (e) { } }
  })).then(() => readLevels(tracks.map(({ levels, ...t }) => t)));
  levelJobs.set(outDir, job);
  job.finally(() => levelJobs.delete(outDir)).catch(() => { });
  return job;
}
async function trackLevels(ffmpeg, outDir) {
  if (levelJobs.has(outDir)) return levelJobs.get(outDir);
  try { const c = JSON.parse(fs.readFileSync(path.join(outDir, 'info.json'), 'utf8')); return startLevels(ffmpeg, outDir, c.tracks || []); } catch (e) { return []; }
}
async function extractTracksFresh(ffmpeg, file, outDir, skipLevels) {
  const info = await probe(ffmpeg, file);
  const meta = { duration: info.duration, width: info.width, height: info.height, fps: info.fps };
  if (!info.audio) return { ...meta, tracks: [] };
  fs.mkdirSync(outDir, { recursive: true });
  const tracks = [];
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', file];
  // AAC a MP3 sa len skopírujú (okamžité); iné kodeky z cudzích videí (Opus, AC-3, PCM…) prehrávač nezahrá → prevod na AAC
  const copyable = c => !c || /^(aac|mp3)$/.test(c);
  const outs = [];
  for (let i = 0; i < info.audio; i++) {
    const out = path.join(outDir, `a${i}.m4a`);
    tracks.push({ i, title: info.titles[i] || `Stopa ${i + 1}`, file: out });
    if (fs.existsSync(out) && fs.statSync(out).size > 0) continue;
    outs.push({ i, out, copy: copyable((info.acodecs || [])[i]) });
  }
  if (outs.length) {
    const build = all => [...args, ...outs.flatMap(o => ['-map', `0:a:${o.i}`, ...(o.copy && !all ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']), '-vn', o.out])];
    let r = await run(ffmpeg, build(false));
    if (r.code !== 0 && outs.some(o => o.copy)) r = await run(ffmpeg, build(true)); // kopírovanie neprešlo → všetko prekódovať
    if (r.code !== 0) throw new Error(lastLine(r.err) || 'Stopy sa nepodarilo pripraviť');
  }
  if (skipLevels) {
    for (const t of tracks) { try { t.levels = hasLvl(t) ? fs.readFileSync(t.file.replace(/\.m4a$/, '.lvl')).toString('base64') : ''; } catch (e) { t.levels = ''; } }
    return { ...meta, tracks, levelsPending: !tracks.every(hasLvl) };
  }
  // obálka hlasitosti pre metre v editore: špička každých 50 ms, 0–255 (všetky stopy naraz)
  await Promise.all(tracks.map(async t => {
    const lv = t.file.replace(/\.m4a$/, '.lvl');
    try {
      if (!fs.existsSync(lv)) fs.writeFileSync(lv, await envelope(ffmpeg, t.file));
      t.levels = fs.readFileSync(lv).toString('base64');
    } catch (e) { t.levels = ''; }
  }));
  return { ...meta, tracks };
}
function envelope(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    const RATE = 8000, STEP = 400; // 8 kHz mono zachytí aj výšky, 400 vzoriek = 50 ms
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { windowsHide: true });
    const chunks = [];
    p.stdout.on('data', d => chunks.push(d));
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) return reject(new Error('envelope'));
      const buf = Buffer.concat(chunks), n = Math.floor(buf.length / 2), out = Buffer.alloc(Math.ceil(n / STEP));
      for (let i = 0, k = 0; i < n; i += STEP, k++) {
        let pk = 0;
        for (let j = i; j < Math.min(n, i + STEP); j++) { const v = Math.abs(buf.readInt16LE(j * 2)); if (v > pk) pk = v; }
        out[k] = Math.min(255, Math.round(pk / 32768 * 255));
      }
      resolve(out);
    });
  });
}

/* HEVC so značkou hvc1: so štandardnou hev1 ho iPhone, iPad a Mac neprehrajú */
const hvc1 = enc => enc && /hevc|265/.test(enc.name) ? ['-tag:v', 'hvc1'] : [];
function videoEncArgs(enc) {
  if (enc && enc.fam === 'nvenc') return ['-c:v', enc.name, '-preset', 'p5', '-rc', 'vbr', '-cq', '18', '-b:v', '0', ...hvc1(enc)];
  if (enc && enc.fam === 'amf') return ['-c:v', enc.name, '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', ...hvc1(enc)];
  if (enc && enc.fam === 'qsv') return ['-c:v', enc.name, '-global_quality', '18', ...hvc1(enc)];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'];
}

/* uloženie z editora: sekvencia segmentov (aj z rôznych klipov) + overlaye + mix stôp
   job = { out, W, H, fps,
           segments: [{ file, in, out, audio }],      audio = počet zvukových stôp v tom klipe
           overlays: [{ png, start, end }],            čas na výslednej časovej osi
           tracks: [{ i, vol, title }],                ktoré stopy počuť (index podľa poradia)
           allTracks: [titles], keepTracks }           */
/* opt = { encArgs(enc) → argumenty enkodéra (export na MB), fixedEnc: neskúšať procesor }; ctl = { cancelled, track(proc) } */
async function exportSequence(ffmpeg, job, enc, onProgress, ctl, opt = {}) {
  const segs = job.segments.filter(s => s.out - s.in > 0.05);
  if (!segs.length) throw new Error('Časová os je prázdna');
  const W = job.W % 2 ? job.W + 1 : job.W, H = job.H % 2 ? job.H + 1 : job.H, F = job.fps || 60;
  // výrez (napr. 9:16 na výšku): každý úsek má vlastnú vodorovnú polohu výrezu, text a šípky sú už v súradniciach výrezu
  const CW = job.cropW ? Math.min(W, Math.max(16, Math.round(job.cropW / 2) * 2)) : W;
  const T = job.allTracks.length;
  const spd = s => Math.max(0.25, Math.min(4, Number(s.speed) || 1));
  const od = s => (s.out - s.in) / spd(s); // dĺžka úseku vo výsledku
  const total = segs.reduce((a, s) => a + od(s), 0);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-nostats'];
  segs.forEach(s => args.push('-ss', s.in.toFixed(3), '-t', (s.out - s.in).toFixed(3), '-i', s.file));
  // overlaye ako slučka obrázka po celú dĺžku → čas vstupu = čas výsledku (potrebné pre animácie)
  job.overlays.forEach(o => args.push('-loop', '1', '-framerate', String(F), '-t', total.toFixed(3), '-i', o.png));
  // posun zvukových stôp z editora (ms, kladné = stopa meškala → berie sa zvuk o kúsok neskôr): vlastný vstup s iným -ss
  let nIn = segs.length + job.overlays.length;
  const offs = job.offsets || {}, extra = {};
  const shiftIn = (k, s, ms) => {
    const key = k + '|' + ms;
    if (!(key in extra)) {
      const st = s.in + ms / 1000;
      args.push('-ss', Math.max(0, st).toFixed(3), '-t', (s.out - s.in - Math.min(0, st)).toFixed(3), '-i', s.file);
      extra[key] = { idx: nIn++, pad: st < 0 ? -st : 0 };
    }
    return extra[key];
  };
  const fc = [];
  const cin = [];
  // atempo zvláda 0.5–2, menšie/väčšie rýchlosti reťazíme
  const atempo = r => { const f = []; while (r < 0.5) { f.push('atempo=0.5'); r /= 0.5; } while (r > 2) { f.push('atempo=2'); r /= 2; } if (Math.abs(r - 1) > 1e-3) f.push(`atempo=${r.toFixed(4)}`); return f; };
  segs.forEach((s, k) => {
    const D = od(s), d = D.toFixed(3), r = spd(s), F2 = Math.min(0.5, D / 3);
    const n4 = v => Math.max(0, Math.min(1, Number(v) || 0)).toFixed(4);
    const rg = job.region && Number(job.region.w) > 0 && Number(job.region.h) > 0 ? { x: n4(job.region.x), y: n4(job.region.y), w: n4(job.region.w), h: n4(job.region.h) } : null;
    // oblasť záznamu (napr. len okno hry): výrez v pomere k rozmeru zdroja, potom zjednotenie na W×H
    const rgf = rg ? [`crop=trunc(iw*${rg.w}/2)*2:trunc(ih*${rg.h}/2)*2:trunc(iw*${rg.x}):trunc(ih*${rg.y})`] : [];
    const vf = [`setpts=(PTS-STARTPTS)/${r}`, `fps=${F}`, ...rgf, `scale=${W}:${H}:force_original_aspect_ratio=decrease`, `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`, 'setsar=1', 'format=yuv420p'];
    if (CW < W) vf.push(`crop=${CW}:${H}:${Math.max(0, Math.min(W - CW, Math.round((s.cropX != null ? Number(s.cropX) : (W - CW) / 2) / 2) * 2))}:0`);
    if (s.fadeIn) vf.push(`fade=t=in:st=0:d=${F2.toFixed(3)}`);
    if (s.fadeOut) vf.push(`fade=t=out:st=${(D - F2).toFixed(3)}:d=${F2.toFixed(3)}`);
    // rôzne rozlíšenia zjednotíme: zmenšiť do rámu + čierne pásy, rovnaké fps; rýchlosť cez setpts
    fc.push(`[${k}:v]${vf.join(',')}[v${k}]`);
    cin.push(`[v${k}]`);
    const af = [];
    if (s.fadeIn) af.push(`afade=t=in:st=0:d=${F2.toFixed(3)}`);
    if (s.fadeOut) af.push(`afade=t=out:st=${(D - F2).toFixed(3)}:d=${F2.toFixed(3)}`);
    for (let i = 0; i < T; i++) {
      const ms = Math.round(Number(offs[i]) || 0);
      // ktorá stopa súboru patrí do i-tej stopy strihu (klipy môžu mať stopy v inom poradí); -1 = klip ju nemá
      const si = Array.isArray(s.amap) ? (s.amap[i] == null ? -1 : Number(s.amap[i])) : i < (s.audio || 0) ? i : -1;
      if (si >= 0 && ms) {
        const x = shiftIn(k, s, ms);
        fc.push(`[${x.idx}:a:${si}]${['aformat=sample_rates=48000:channel_layouts=stereo', 'asetpts=PTS-STARTPTS', ...(x.pad ? [`adelay=${Math.round(x.pad * 1000)}:all=1`, 'asetpts=N/SR/TB'] : []), ...atempo(r), `apad=whole_dur=${d}`, `atrim=duration=${d}`, ...af].join(',')}[a${k}_${i}]`);
      } else if (si >= 0) fc.push(`[${k}:a:${si}]${['aformat=sample_rates=48000:channel_layouts=stereo', 'asetpts=PTS-STARTPTS', ...atempo(r), `apad=whole_dur=${d}`, `atrim=duration=${d}`, ...af].join(',')}[a${k}_${i}]`);
      else fc.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${d}[a${k}_${i}]`); // klip túto stopu nemá → ticho
      cin.push(`[a${k}_${i}]`);
    }
  });
  const couts = ['[cv]', ...Array.from({ length: T }, (_, i) => `[ca${i}]`)];
  fc.push(`${cin.join('')}concat=n=${segs.length}:v=1:a=${T}${couts.join('')}`);
  let v = 'cv';
  job.overlays.forEach((o, k) => {
    const s = Math.max(0, o.start), e = Math.min(total, o.end), S = s.toFixed(3), E = e.toFixed(3);
    const inp = `[${segs.length + k}:v]`;
    if (o.cx == null) { // starý formát: PNG cez celý obraz
      fc.push(`[${v}]${inp}overlay=0:0:eof_action=repeat:enable='between(t,${S},${E})'[o${k}]`);
    } else {
      // animácie (rovnaké krivky ako náhľad v editore): fade cez alfu, pop = zväčšenie s prestrelením, zdola = posun
      const f = ['format=rgba'];
      if (o.animIn && o.animIn !== 'none') f.push(`fade=t=in:st=${S}:d=${o.animIn === 'pop' ? 0.2 : 0.35}:alpha=1`);
      if (o.animOut === 'fade') f.push(`fade=t=out:st=${Math.max(s, e - 0.3).toFixed(3)}:d=0.3:alpha=1`);
      if (o.animIn === 'pop') {
        const P = `clip((t-${S})/0.35,0,1)`;
        const sc = `(0.5+0.5*(1+2.70158*pow(${P}-1,3)+1.70158*pow(${P}-1,2)))`;
        f.push(`scale=w='max(2,trunc(iw*${sc}/2)*2)':h='max(2,trunc(ih*${sc}/2)*2)':eval=frame`);
      }
      const dy = o.animIn === 'slide' ? `+pow(1-clip((t-${S})/0.4,0,1),3)*${(H * 0.05).toFixed(1)}` : '';
      fc.push(`${inp}${f.join(',')}[ov${k}]`);
      fc.push(`[${v}][ov${k}]overlay=x='${o.cx.toFixed(1)}-overlay_w/2':y='${o.cy.toFixed(1)}-overlay_h/2${dy}':eval=frame:enable='between(t,${S},${E})'[o${k}]`);
    }
    v = `o${k}`;
  });
  // export na cieľovú veľkosť: text a šípky sú v rozlíšení strihu, zmenší sa až výsledok
  const sc = job.outH > 0 && job.outH < H ? `scale=-2:${job.outH - (job.outH % 2)}:flags=lanczos,` : '';
  fc.push(`[${v}]${sc}format=yuv420p[vout]`);
  const maps = ['-map', '[vout]'];
  const titles = [];
  const on = job.tracks.filter(t => t.vol > 0 && t.i < T);
  const onSet = new Set(on.map(t => t.i));
  // každú spojenú stopu použi: do mixu, ako samostatnú stopu, oboje alebo nikam (anullsink)
  const mixIn = {}, keepIn = {};
  for (let i = 0; i < T; i++) {
    const inMix = onSet.has(i), keep = job.keepTracks;
    if (inMix && keep) { fc.push(`[ca${i}]asplit=2[cm${i}][ck${i}]`); mixIn[i] = `cm${i}`; keepIn[i] = `ck${i}`; }
    else if (inMix) mixIn[i] = `ca${i}`;
    else if (keep) keepIn[i] = `ca${i}`;
    else fc.push(`[ca${i}]anullsink`);
  }
  if (on.length) {
    on.forEach((t, k) => fc.push(`[${mixIn[t.i]}]volume=${t.vol.toFixed(3)}[m${k}]`));
    fc.push(on.length > 1 ? `${on.map((_, k) => `[m${k}]`).join('')}amix=inputs=${on.length}:duration=first:normalize=0[aout]` : `[m0]anull[aout]`);
    maps.push('-map', '[aout]');
    titles.push(on.length === T && T > 1 ? 'Mix' : on.map(t => t.title).join(' + '));
  }
  if (job.keepTracks) for (let i = 0; i < T; i++) { maps.push('-map', `[${keepIn[i]}]`); titles.push(job.allTracks[i]); }
  const head = [...args, '-filter_complex', fc.join(';'), ...maps];
  const tail = [];
  if (titles.length) tail.push('-c:a', 'aac', '-b:a', `${Number(job.abr) || 192}k`);
  titles.forEach((n, i) => tail.push(`-metadata:s:a:${i}`, `title=${n}`, `-metadata:s:a:${i}`, `handler_name=${n}`));
  tail.push('-movflags', '+faststart', job.out);
  // vstupy úsekov sú v args hneď za 7 úvodnými (po 6: -ss x -t y -i súbor) → pred prvých 8 dáme dekódovanie na grafike
  const hwHead = () => {
    const a = args.slice(0, 7);
    segs.forEach((_, k) => { if (k < 8) a.push('-hwaccel', 'auto'); a.push(...args.slice(7 + k * 6, 13 + k * 6)); });
    return [...a, ...args.slice(7 + segs.length * 6), '-filter_complex', fc.join(';'), ...maps];
  };
  const encFor = opt.encArgs || videoEncArgs;

  const tryRun = a => new Promise(resolve => {
    if (ctl && ctl.cancelled) return resolve({ code: -2, err: 'Zrušené' });
    let err = '', buf = '', f;
    try { f = FFArgs.fit(a); } catch (e) { return resolve({ code: -3, err: e.message }); }
    const p = spawn(ffmpeg, f.args, f.opts);
    if (ctl) ctl.track(p);
    p.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/out_time_us=(\d+)/g);
      if (m) { const us = Number(m[m.length - 1].split('=')[1]); if (onProgress) onProgress(Math.min(1, us / 1e6 / total)); buf = buf.slice(-200); }
    });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.on('error', e => { f.done(); resolve({ code: -1, err: e.message }); });
    p.on('close', code => { f.done(); resolve({ code, err }); });
  });
  // pokusy: dekódovanie na grafike → bez neho → procesor (x264)
  const tries = [[hwHead(), enc], [head, enc]];
  if (enc && enc.fam !== 'x264' && !opt.fixedEnc) tries.push([head, null]);
  let r;
  for (const [h, e] of tries) {
    r = await tryRun([...h, ...encFor(e), ...tail]);
    if (r.code === 0 || r.code === -3 || (ctl && ctl.cancelled)) break;
  }
  if (ctl && ctl.cancelled) throw new Error('Zrušené');
  if (r.code !== 0) throw new Error(lastLine(r.err) || 'Uloženie zlyhalo');
  return job.out;
}


/* ---------- kompresia na cieľovú veľkosť (napr. 20 MB pre Discord) ----------
   job = { file, out, targetMB, plan, tmpDir }; HW enkodér + kontrola veľkosti, keď prestrelí, ide znova s menším tokom.
   Bez HW (alebo keď nevyjde) x264 v dvoch prechodoch, ten trafí veľkosť najpresnejšie. */
/* HDR (PQ / HLG) → SDR (BT.709): tonemap na procesore, kódovanie na grafike ak ide, zvuk sa len skopíruje.
   Vznikne nový súbor, pôvodný ostane. 203 nit = referenčná „biela“ HDR podľa BT.2408. */
async function toSdr(ffmpeg, job, enc, onProgress) {
  const info = await probe(ffmpeg, job.file);
  const D = info.duration || 1;
  const vf = 'zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0:peak=5,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
  const tags = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  const attempt = (v, a) => new Promise(resolve => {
    let err = '', buf = '';
    if (job.ctl && job.ctl.cancelled) return resolve({ code: -2, err: 'Zrušené' });
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-nostats', '-i', job.file, '-map', '0:v:0', '-map', '0:a?', '-vf', vf, ...v, ...tags, ...a, '-movflags', '+faststart', job.out], { windowsHide: true });
    if (job.ctl) job.ctl.track(p);
    p.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/out_time_us=(\d+)/g);
      if (m && onProgress) { onProgress(Math.min(1, Number(m[m.length - 1].split('=')[1]) / 1e6 / D)); buf = buf.slice(-200); }
    });
    p.stderr.on('data', d => { err = (err + d).slice(-3000); });
    p.on('error', e => resolve({ code: -1, err: e.message }));
    p.on('close', code => resolve({ code, err }));
  });
  const tries = [];
  if (enc && enc.fam !== 'x264' && /264/.test(enc.name)) tries.push([videoEncArgs(enc), ['-c:a', 'copy']]);
  tries.push([['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'], ['-c:a', 'copy']], [['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'], ['-c:a', 'aac', '-b:a', '192k']]);
  let last = null;
  for (const [v, a] of tries) {
    try { fs.rmSync(job.out, { force: true }); } catch (e) { }
    const r = await attempt(v, a);
    if (r.code === 0) { let size = 0; try { size = fs.statSync(job.out).size; } catch (e) { } if (size > 0) return { out: job.out, size, encoder: v[1] }; }
    last = r;
  }
  throw new Error(lastLine(last && last.err) || 'Prevod na SDR zlyhal');
}

/* HW enkodér s riadeným tokom na cieľovú veľkosť (kbit/s); použije kompresia aj export advanced editora */
function targetEncArgs(enc, vk, fps) {
  const v = ['-c:v', enc.name, '-b:v', `${vk}k`, '-maxrate', `${Math.round(vk * 1.3)}k`, '-bufsize', `${vk * 2}k`];
  if (enc.fam === 'nvenc') v.push('-preset', 'p6', '-tune', 'hq', '-rc', 'vbr', '-multipass', 'fullres', '-spatial-aq', '1');
  else if (enc.fam === 'amf') v.push('-rc', 'vbr_peak', '-quality', 'quality');
  else if (enc.fam === 'qsv') v.push('-preset', 'slower');
  v.push('-g', String(fps * 4), ...hvc1(enc));
  return v;
}
async function compressClip(ffmpeg, job, enc, onProgress) {
  const { plan } = job;
  const limit = job.targetMB * 1e6;
  const info = await probe(ffmpeg, job.file);
  const D = info.duration || 1;
  const vf = `scale=-2:${plan.height}:flags=lanczos,fps=${plan.fps},format=yuv420p`;
  const audio = plan.akbps > 0 && info.audio > 0 ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', `${plan.akbps}k`, '-ac', '2'] : ['-an'];
  const runP = (args, part, parts) => new Promise(resolve => {
    let err = '', buf = '';
    if (job.ctl && job.ctl.cancelled) return resolve({ code: -2, err: 'Zrušené' });
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-nostats', ...args], { windowsHide: true });
    if (job.ctl) job.ctl.track(p); // export sa dá zrušiť (zabije tento proces)
    p.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/out_time_us=(\d+)/g);
      if (m) { const us = Number(m[m.length - 1].split('=')[1]); if (onProgress) onProgress(Math.min(1, (part + Math.min(1, us / 1e6 / D)) / parts)); buf = buf.slice(-200); }
    });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.on('error', e => resolve({ code: -1, err: e.message }));
    p.on('close', code => resolve({ code, err }));
  });
  const size = () => { try { return fs.statSync(job.out).size; } catch (e) { return 0; } };

  // 1) HW enkodér s riadeným tokom, max 3 pokusy
  if (enc && enc.fam !== 'x264') {
    let vk = plan.vkbps;
    for (let attempt = 0; attempt < 3; attempt++) {
      const v = targetEncArgs(enc, vk, plan.fps);
      const r = await runP(['-i', job.file, '-map', '0:v:0', '-vf', vf, ...v, ...audio, '-movflags', '+faststart', job.out], 0, 1);
      if (job.ctl && job.ctl.cancelled) throw new Error('Zrušené');
      if (r.code !== 0) break; // HW nejde → x264
      const got = size();
      if (got > 0 && got <= limit) return { out: job.out, size: got, encoder: enc.name };
      vk = Math.max(100, Math.floor(vk * (limit / got) * 0.93));
    }
  }
  // 2) x264, dva prechody
  fs.mkdirSync(job.tmpDir, { recursive: true });
  const log = path.join(job.tmpDir, 'pass');
  const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  let vk = plan.vkbps;
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = ['-i', job.file, '-map', '0:v:0', '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-b:v', `${vk}k`, '-passlogfile', log, '-g', String(plan.fps * 4)];
    let r = await runP([...base, '-pass', '1', '-an', '-f', 'mp4', nul], 0, 2);
    if (job.ctl && job.ctl.cancelled) throw new Error('Zrušené');
    if (r.code !== 0) throw new Error(lastLine(r.err) || 'Kompresia zlyhala');
    r = await runP([...base, '-pass', '2', ...audio, '-movflags', '+faststart', job.out], 1, 2);
    if (job.ctl && job.ctl.cancelled) throw new Error('Zrušené');
    if (r.code !== 0) throw new Error(lastLine(r.err) || 'Kompresia zlyhala');
    const got = size();
    if (got <= limit) return { out: job.out, size: got, encoder: 'libx264' };
    vk = Math.max(100, Math.floor(vk * (limit / got) * 0.94));
  }
  return { out: job.out, size: size(), encoder: 'libx264', over: true };
}

module.exports = { segArgs, targetEncArgs, toSdr, compressClip, Engine, thumbnail, probe, trim, extractTracks, trackLevels, exportSequence, detectBars, SEG, stamp, videoEncArgs };
