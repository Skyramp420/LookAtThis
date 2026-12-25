/* Export z advanced editora (časová os s voľne umiestnenými položkami na stopách).

   job = {
     out, W, H, fps, duration,
     video:   [{ file, start, in, out, speed, srcW, srcH, fit: 'fit'|'cover', zoom, cx, cy, fadeIn, fadeOut, interp,
                 adj: { b, c, s } (jas, kontrast, sýtosť; 1 = bez zmeny), opacity (0–1) }],
     audio:   [{ file, stream, lane, start, in, out, speed, vol, fadeIn, fadeOut, fadeInD, fadeOutD }],
     lanes:   [{ id, title }]            poradie samostatných stôp (keepTracks)
     overlays:[{ png, cx, cy, start, end, animIn, animOut }],
     keepTracks,
     from                                  voliteľne: export len úseku [from, duration] (značky In/Out)
   }
   Video: čierne plátno W×H, na ňom každá položka v jej čase (overlay s posunom PTS).
   Zvuk:  každá položka zvlášť (vlastný -ss/-t), posun cez adelay, mix po stopách → hlavný mix
          (+ voliteľne každá stopa ako samostatná zvuková stopa pre strihový program).
   Úsek (from = A > 0): graf beží v čase osi, na konci každej vetvy sa orež od A a posunie na 0.
          Položky, ktoré začínajú dávno pred A, sa rovno posunú v zdroji (-ss), aby sa nedekódovalo zbytočne. */
const { spawn } = require('child_process');
const FFArgs = require('./ffargs');

const even = x => Math.max(2, Math.round(x / 2) * 2);
const clamp01 = x => Math.max(0, Math.min(1, Number(x)));
const spd = x => Math.max(0.1, Math.min(4, Number(x) || 1)); // rovnaký rozsah ako v editore
const n3 = x => Number(x).toFixed(3);
const fs = require('fs'), path = require('path');
/* Farby: nahrávky z grafiky (NVENC z RGB) sú v matici BT.601 a majú to zapísané; export skladal obraz na plátno bez značky,
   takže výsledok bol BT.601 bez označenia a prehrávače ho pri HD čítali ako BT.709 (červená do oranžova, posunutá zelená).
   Teraz má výsledok maticu prvého videa na osi (CM) a je tak aj označený. Klipy s inou maticou sa do nej prevedú
   (bez značky sa berú ako v prehliadači: HD = 709, menšie = 601) a každý krok cez RGB (otočenie, priehľadnosť, farby,
   text, obrázky) sa prevádza výslovne v tej istej matici. Prevod matice je drahý, preto sa nerobí, keď netreba. */
let CM = 'bt709';
const TO = () => `scale=out_color_matrix=${CM}:out_range=tv`;
const FROM = () => `scale=in_color_matrix=${CM}:in_range=tv`;
const TAG = () => `setparams=colorspace=${CM === 'bt601' ? 'bt470bg' : 'bt709'}:color_primaries=bt709:color_trc=bt709:range=tv`;
const inMatrix = it => it.matrix === 'bt601' ? 'bt601' : it.matrix === 'bt709' ? 'bt709' : (Number(it.srcH) > 0 && Number(it.srcH) < 720 ? 'bt601' : 'bt709');
/* text z editora: PNG do dočasného priečinka + všetko, čo k nemu patrí (poloha, animácia, keyframy polohy/veľkosti/otočenia).
   Jedno miesto pre hlavný proces aj testy — predtým sa tu keyframy textu strácali a text sa exportoval nehybný. */
function prepOverlays(list, dir) {
  return (list || []).map((o, i) => {
    const f = path.join(dir, `t${i}.png`);
    fs.writeFileSync(f, Buffer.from(String(o.png).replace(/^data:image\/png;base64,/, ''), 'base64'));
    const ex = k => o[k] == null ? null : String(o[k]);
    return { png: f, start: Number(o.start), end: Number(o.end), cx: Number(o.cx), cy: Number(o.cy), animIn: o.animIn || 'none', animOut: o.animOut || 'none',
      xe: ex('xe'), ye: ex('ye'), se: ex('se'), re: ex('re') };
  });
}
/* farby klipu ako v náhľade (CSS brightness → contrast → saturate v sRGB): presne tie isté vzorce, takže export sedí s náhľadom */
function adjFilters(adj, alpha) {
  if (!adj) return [];
  const lim = (x, a, b) => Math.max(a, Math.min(b, Number.isFinite(Number(x)) ? Number(x) : 1));
  const B = lim(adj.b, 0, 3), C = lim(adj.c, 0, 3), S = lim(adj.s, 0, 3);
  const f = [];
  if (Math.abs(B - 1) < 1e-3 && Math.abs(C - 1) < 1e-3 && Math.abs(S - 1) < 1e-3) return f;
  if (alpha) f.push('format=gbrap'); // obrázok: už je v RGB, priehľadnosť si musí nechať
  else f.push(FROM(), 'format=gbrp');
  if (Math.abs(B - 1) >= 1e-3 || Math.abs(C - 1) >= 1e-3) {
    const e = `clip((clip(val*${B.toFixed(4)},0,255)-127.5)*${C.toFixed(4)}+127.5,0,255)`;
    f.push(`lutrgb=r='${e}':g='${e}':b='${e}'`);
  }
  if (Math.abs(S - 1) >= 1e-3) {
    const m = [0.213 + 0.787 * S, 0.715 - 0.715 * S, 0.072 - 0.072 * S, 0.213 - 0.213 * S, 0.715 + 0.285 * S, 0.072 - 0.072 * S, 0.213 - 0.213 * S, 0.715 - 0.715 * S, 0.072 + 0.928 * S].map(x => x.toFixed(5));
    f.push(`colorchannelmixer=rr=${m[0]}:rg=${m[1]}:rb=${m[2]}:gr=${m[3]}:gg=${m[4]}:gb=${m[5]}:br=${m[6]}:bg=${m[7]}:bb=${m[8]}`);
  }
  return f;
}
/* výrazy z editora (keyframy): len čísla, t, operátory a funkcie ffmpeg (if, lt, gte, …) — nič iné do filtra nepustíme */
const safeE = (e, def) => { const s = String(e == null ? def : e).trim(); return /^[0-9a-z_.+\-*/(),\s]*$/i.test(s) && s.length < 400000 ? s : String(def); };
const isConst = (e, v) => { const n = Number(e); return Number.isFinite(n) && Math.abs(n - v) < 1e-6; };
function atempo(r) {
  const f = [];
  while (r < 0.5) { f.push('atempo=0.5'); r /= 0.5; }
  while (r > 2) { f.push('atempo=2'); r /= 2; }
  if (Math.abs(r - 1) > 1e-3) f.push(`atempo=${r.toFixed(4)}`);
  return f;
}

/* filtre pre jednu video položku: rýchlosť, fps, zmenšenie/orez do rámu (rovnako ako náhľad v editore) */
function videoChain(it, W, H, F) {
  const len = it.out - it.in, r = spd(it.speed), od = len / r;
  const z = Math.max(1, Math.min(4, Number(it.zoom) || 1));
  const cx = it.cx == null ? 0.5 : clamp01(it.cx), cy = it.cy == null ? 0.5 : clamp01(it.cy);
  // rýchlosť: konštantná, alebo speed ramp (výstupný čas ako funkcia času zdroja T)
  // plynulé spomalenie: medzisnímky dopočíta minterpolate (pohybom), až po zmenšení, aby nepočítal v 4K
  const mi = `minterpolate=fps=${F}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`;
  const f = it.map ? ['setpts=PTS-STARTPTS', `setpts='(${safeE(it.map, 'T')})/TB'`] : [`setpts=(PTS-STARTPTS)/${r}`];
  if (!it.interp) f.push(`fps=${F}`);
  // prechod potrebuje záber pred/za klipom, ktorý v zdroji nie je → podrž prvú/poslednú snímku
  if (it.freezeHead > 0.001 || it.freezeTail > 0.001) f.push(`tpad=start_mode=clone:start_duration=${n3(it.freezeHead || 0)}:stop_mode=clone:stop_duration=${n3(it.freezeTail || 0)}`);
  const tw = W * z, th = H * z;
  if (it.srcW > 0 && it.srcH > 0) {
    // presné čísla: zmenši zdroj do (cover = vyplniť, fit = zmestiť) rámu × zoom, vyrež okno W×H podľa cx/cy, zvyšok čierny
    const s = it.fit === 'cover' ? Math.max(tw / it.srcW, th / it.srcH) : Math.min(tw / it.srcW, th / it.srcH);
    const sw = even(it.srcW * s), sh = even(it.srcH * s);
    const cw = Math.min(sw, W), ch = Math.min(sh, H);
    const x = Math.round((sw - cw) * cx / 2) * 2, y = Math.round((sh - ch) * cy / 2) * 2;
    f.push(it.image ? `scale=${sw}:${sh}` : `scale=${sw}:${sh}:in_color_matrix=${inMatrix(it)}:out_color_matrix=${CM}`);
    if (cw < sw || ch < sh) f.push(`crop=${cw}:${ch}:${x}:${y}`);
    if (it.interp) f.push(mi);
    const aj = adjFilters(it.adj, it.image);
    f.push(...aj);
    // z RGB (obrázok, úprava farieb) späť do YUV výslovne v BT.709
    if (it.image || aj.length) f.push(TO(), it.layer ? 'format=yuva420p' : 'format=yuv420p');
    if (cw < W || ch < H) { if (it.layer) f.push('format=yuva420p'); f.push(`pad=${W}:${H}:${(W - cw) / 2 | 0}:${(H - ch) / 2 | 0}:color=${it.layer ? 'black@0' : 'black'}`); }
  } else {
    const aj = adjFilters(it.adj, it.image);
    f.push(`scale=${even(tw)}:${even(th)}:force_original_aspect_ratio=${it.fit === 'cover' ? 'increase' : 'decrease'}:force_divisible_by=2${it.image ? '' : `:in_color_matrix=${inMatrix(it)}:out_color_matrix=${CM}`}`,
      `crop='min(iw,${W})':'min(ih,${H})':'(iw-min(iw,${W}))*${cx}':'(ih-min(ih,${H}))*${cy}'`,
      ...(it.interp ? [mi] : []), ...aj, ...(it.image || aj.length ? [TO(), it.layer ? 'format=yuva420p' : 'format=yuv420p'] : []),
      ...(it.layer ? ['format=yuva420p'] : []), `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${it.layer ? 'black@0' : 'black'}`);
  }
  // vrstva nad hlavným videom: okolie ostane priehľadné (pod ním je vidno spodné video, ako v náhľade)
  f.push('setsar=1', it.layer ? 'format=yuva420p' : 'format=yuv420p');
  const F2 = Math.min(0.5, od / 3);
  if (it.fadeIn) f.push(`fade=t=in:st=0:d=${n3(F2)}`);
  if (it.fadeOut) f.push(`fade=t=out:st=${n3(od - F2)}:d=${n3(F2)}`);
  f.push(`setpts=PTS+${n3(it.start)}/TB`);
  // stmievania (aj prechody cez čiernu/bielu) a priehľadnosť prechodu — v čase osi
  for (const c of it.colorFades || []) if (c.d > 0.005) f.push(`fade=t=${c.t === 'out' ? 'out' : 'in'}:st=${n3(c.st)}:d=${n3(c.d)}:color=${c.c === 'white' ? 'white' : 'black'}`);
  // priehľadnosť v čase: prechod (objavenie) a roztmievanie / stmievanie vrstvy nad videom (vrstva sa stráca, nečernie)
  const al = (it.alpha || []).filter(a => a.d > 0.005);
  if (al.length) { f.push(FROM(), 'format=rgba'); for (const a of al) f.push(`fade=t=${a.t === 'out' ? 'out' : 'in'}:st=${n3(a.st)}:d=${n3(a.d)}:alpha=1`); f.push(TO(), 'format=yuva420p'); }
  const op = it.opacity == null ? 1 : clamp01(it.opacity);
  if (op < 0.999) f.push('format=yuva420p', `lut=a='val*${op.toFixed(3)}'`);
  return f;
}

const rangeFrom = job => { const D = Math.max(0.2, Number(job.duration) || 0); return Math.max(0, Math.min(D - 0.1, Number(job.from) || 0)); };
/* video položka, ktorá začína dávno pred A: posuň jej začiatok v zdroji (bez speed rampy, tam je mapa času) */
function skipVideo(it, A) {
  if (!(A > 0) || it.map) return it;
  const r = spd(it.speed), fh = it.freezeHead || 0, body = (it.out - it.in) / r;
  const skip = A - it.start - 0.5; // pol sekundy rezerva, presne oreže trim
  if (skip <= fh + 0.01 || skip >= fh + body - 0.05) return it;
  return { ...it, in: it.in + (skip - fh) * r, start: it.start + skip, freezeHead: 0 };
}
/* zvuková položka, ktorá začína pred A: to isté (bez speed rampy a keyframov hlasitosti, tie rátajú čas od začiatku položky) */
function skipAudio(a, A) {
  if (!(A > 0) || (Array.isArray(a.chunks) && a.chunks.length) || a.volE) return a;
  const r = spd(a.speed), od = a.dur > 0 ? a.dur : (a.out - a.in) / r;
  const skip = A - a.start - 0.5;
  // preskočiť sa dá len to, čo je za zosilnením na začiatku (inak by sa zosilnenie v úseku stratilo)
  if (skip <= Math.max(0.5, a.fadeIn ? Number(a.fadeInD) || 0 : 0) || skip >= od - 0.05) return a;
  return { ...a, in: a.in + skip * r, start: a.start + skip, dur: od - skip, fadeIn: false };
}

const HW_MAX = 8; // HW dekóderov naraz (každý drží v grafike vlastné snímky); ďalšie vstupy dekóduje procesor
function buildArgs(job, encArgs, opt = {}) {
  const W = even(job.W), H = even(job.H), F = job.fps || 60;
  const video = (job.video || []).filter(v => v.out - v.in > 0.03);
  const audio = (job.audio || []).filter(a => a.out - a.in > 0.03 && a.vol > 0);
  const D = Math.max(0.2, Number(job.duration) || 0);
  const A = rangeFrom(job), OD = D - A; // OD = dĺžka výstupu
  // matica výsledku = matica prvého videa (nahrávky z jednej appky ju majú rovnakú, takže sa nič neprevádza)
  const firstV = video.find(v => !v.image); CM = firstV ? inMatrix(firstV) : 'bt709';
  // výrazy v čase výstupu → čas osi (t sa po orezaní úseku začína od 0, os od A)
  const shT = e => A > 0 ? String(e).replace(/\bt\b/g, `(t+${n3(A)})`) : String(e);
  const cutTail = A > 0 ? [`trim=start=${n3(A)}`, `setpts=PTS-${n3(A)}/TB`] : [];
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-nostats'];
  const fc = [];
  let nIn = 0;

  // obraz
  fc.push(`color=c=black:s=${W}x${H}:r=${F}:d=${n3(OD)},format=yuv420p[base]`);
  let v = 'base';
  video.map(it => skipVideo(it, A)).forEach((it, k) => {
    // dekódovanie na grafike: pri 1440p60 záznamoch inak procesor nestíha a export sa ťahá
    // obrázok (logo, meme): jedna snímka dookola na dĺžku položky; video: úsek zo zdroja, dekódovanie na grafike
    if (it.image) args.push('-loop', '1', '-framerate', String(F), '-t', n3(it.out - it.in), '-i', it.file);
    else {
      if (opt.hw && k < HW_MAX) args.push('-hwaccel', 'auto');
      args.push('-ss', n3(it.in), '-t', n3(it.out - it.in), '-i', it.file);
    }
    const idx = nIn++;
    const f = videoChain(it, W, H, F);
    // pohyb z keyframov: otočenie a priblíženie okolo stredu, potom posun (rovnako ako náhľad)
    const m = it.motion || {}, S = safeE(m.s, 1), X = safeE(m.x, 0), Y = safeE(m.y, 0), R = safeE(m.r, 0);
    let ov = 'overlay=eof_action=pass:repeatlast=0';
    if (!isConst(R, 0)) f.push(FROM(), 'format=rgba', `rotate=a='(${R})*PI/180':ow='hypot(iw,ih)':oh='hypot(iw,ih)':c=black@0`, TO(), 'format=yuva420p');
    if (!isConst(S, 1)) f.push(`scale=w='max(2,trunc(iw*(${S})/2)*2)':h='max(2,trunc(ih*(${S})/2)*2)':eval=frame`);
    if (!isConst(R, 0) || !isConst(S, 1) || !isConst(X, 0) || !isConst(Y, 0))
      ov = `overlay=x='(main_w-overlay_w)/2+(${shT(X)})*main_w':y='(main_h-overlay_h)/2+(${shT(Y)})*main_h':eval=frame:eof_action=pass:repeatlast=0`;
    f.push(...cutTail);
    fc.push(`[${idx}:v]${f.join(',')}[vi${k}]`);
    fc.push(`[${v}][vi${k}]${ov}[vb${k}]`);
    v = `vb${k}`;
  });

  // text (PNG) s animáciami — rovnaké krivky ako náhľad
  (job.overlays || []).forEach((o, k) => {
    args.push('-loop', '1', '-framerate', String(F), '-t', n3(OD), '-i', o.png);
    const idx = nIn++;
    const s = Math.max(0, o.start), e = Math.min(D, o.end), S = n3(s), E = n3(e);
    // obrázok beží od A (čas osi), aby fade/keyframy sedeli; na konci sa posunie späť na čas výstupu
    const f = A > 0 ? [`setpts=PTS+${n3(A)}/TB`, 'format=rgba'] : ['format=rgba'];
    if (o.animIn && o.animIn !== 'none') f.push(`fade=t=in:st=${S}:d=${o.animIn === 'pop' ? 0.2 : 0.35}:alpha=1`);
    if (o.animOut === 'fade') f.push(`fade=t=out:st=${n3(Math.max(s, e - 0.3))}:d=0.3:alpha=1`);
    // keyframy textu (poloha ako zlomok obrazu, veľkosť, otočenie); bez nich statická poloha cx/cy
    const XE = o.xe != null ? safeE(o.xe, 0.5) : null, YE = o.ye != null ? safeE(o.ye, 0.8) : null, SE = safeE(o.se, 1), RE = safeE(o.re, 0);
    if (!isConst(RE, 0)) f.push(`rotate=a='(${RE})*PI/180':ow='hypot(iw,ih)':oh='hypot(iw,ih)':c=black@0`);
    // do YUV v matici výsledku ešte pred zmenou veľkosti po snímkach (farebný text v tých istých farbách ako v náhľade)
    f.push(TO(), 'format=yuva420p');
    const pop = o.animIn === 'pop' ? (() => { const P = `clip((t-${S})/0.35,0,1)`; return `(0.5+0.5*(1+2.70158*pow(${P}-1,3)+1.70158*pow(${P}-1,2)))`; })() : null;
    if (pop || !isConst(SE, 1)) {
      const sc = [pop, isConst(SE, 1) ? null : `(${SE})`].filter(Boolean).join('*');
      f.push(`scale=w='max(2,trunc(iw*${sc}/2)*2)':h='max(2,trunc(ih*${sc}/2)*2)':eval=frame`);
    }
    const dy = o.animIn === 'slide' ? `+pow(1-clip((t-${S})/0.4,0,1),3)*${(H * 0.05).toFixed(1)}` : '';
    const ox = XE != null ? `(${XE})*${W}` : Number(o.cx).toFixed(1), oy = YE != null ? `(${YE})*${H}` : Number(o.cy).toFixed(1);
    if (A > 0) f.push(`setpts=PTS-${n3(A)}/TB`);
    fc.push(`[${idx}:v]${f.join(',')}[tx${k}]`);
    fc.push(`[${v}][tx${k}]` + shT(`overlay=x='${ox}-overlay_w/2':y='${oy}-overlay_h/2${dy}':eval=frame:enable='between(t,${S},${E})'`) + `[to${k}]`);
    v = `to${k}`;
  });
  // export na cieľovú veľkosť: plátno ostane v rozlíšení projektu (text a polohy sedia), zmenší sa až na konci
  const sc = job.outH > 0 && job.outH < H ? `scale=-2:${even(job.outH)}:flags=lanczos,` : '';
  fc.push(`[${v}]${sc}format=yuv420p,${TAG()}[vout]`);

  // zvuk: položky → stopy → mix
  const byLane = new Map(), opened = new Map(); // stopy toho istého úseku klipu čítajú z jedného vstupu (menej otvorených súborov, kratší príkaz)
  audio.map(a => skipAudio(a, A)).forEach((a, k) => {
    const key = [a.file, n3(a.in), n3(a.out - a.in)].join('|'), st = Number(a.stream) || 0;
    let inp = (opened.get(key) || []).find(x => !x.used.has(st));
    if (!inp) { args.push('-ss', n3(a.in), '-t', n3(a.out - a.in), '-i', a.file); inp = { idx: nIn++, used: new Set() }; opened.set(key, [...(opened.get(key) || []), inp]); }
    inp.used.add(st);
    const idx = inp.idx;
    const r = spd(a.speed), od = a.dur > 0 ? a.dur : (a.out - a.in) / r, F2 = Math.min(0.5, od / 3);
    // dĺžku určuje editor (už obmedzenú na polovicu položky); tu len poistka na dĺžku toho, čo sa naozaj kóduje
    const Fi = a.fadeInD > 0 ? Math.min(a.fadeInD, od) : F2, Fo = a.fadeOutD > 0 ? Math.min(a.fadeOutD, od) : F2;
    const f = ['aformat=sample_rates=48000:channel_layouts=stereo', 'asetpts=PTS-STARTPTS', ...atempo(r)];
    let pre = '';
    // speed ramp: úseky s vlastným tempom za sebou
    if (Array.isArray(a.chunks) && a.chunks.length > 1) {
      const N = a.chunks.length;
      pre = `[${idx}:a:${a.stream || 0}]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,asplit=${N}${a.chunks.map((_, j) => `[r${k}_${j}]`).join('')};` +
        a.chunks.map((c, j) => `[r${k}_${j}]atrim=start=${n3(c.s0)}:end=${n3(c.s1)},asetpts=PTS-STARTPTS${atempo(c.r).map(x => ',' + x).join('')}[q${k}_${j}]`).join(';') + ';' +
        `${a.chunks.map((_, j) => `[q${k}_${j}]`).join('')}concat=n=${N}:v=0:a=1`;
      f.splice(0, f.length);
    } else if (Array.isArray(a.chunks) && a.chunks.length === 1) { f.splice(2, f.length - 2, ...atempo(a.chunks[0].r)); }
    if (Math.abs(a.vol - 1) > 1e-3) f.push(`volume=${Number(a.vol).toFixed(3)}`);
    if (a.volE) f.push(`volume='${safeE(a.volE, 1)}':eval=frame`); // hlasitosť z keyframov (t = čas od začiatku úseku)
    if (a.fadeIn) f.push(`afade=t=in:st=0:d=${n3(Fi)}`);
    if (a.fadeOut) f.push(`afade=t=out:st=${n3(od - Fo)}:d=${n3(Fo)}`);
    // adelay dá vloženému tichu neplatný čas a orezanie na dĺžku (atrim) potom zahodí celú stopu, ak v nej nič nezačína od nuly → čas nanovo podľa vzoriek
    if (a.start > 0.0005) f.push(`adelay=${Math.round(a.start * 1000)}:all=1`, 'asetpts=N/SR/TB');
    if (pre) fc.push(`${pre}${f.length ? ',' + f.join(',') : ''}[ai${k}]`);
    else fc.push(`[${idx}:a:${a.stream || 0}]${f.join(',')}[ai${k}]`);
    if (!byLane.has(a.lane)) byLane.set(a.lane, []);
    byLane.get(a.lane).push(`[ai${k}]`);
  });
  const laneOrder = (job.lanes || []).filter(l => byLane.has(l.id));
  for (const id of byLane.keys()) if (!laneOrder.some(l => l.id === id)) laneOrder.push({ id, title: id });
  const keep = !!job.keepTracks && laneOrder.length > 1;
  const mixIn = [], keepOut = [];
  laneOrder.forEach((l, i) => {
    const ins = byLane.get(l.id);
    const mixed = ins.length > 1 ? `${ins.join('')}amix=inputs=${ins.length}:duration=longest:normalize=0,` : `${ins[0]}`;
    const body = ins.length > 1 ? mixed : `${ins[0]}anull,`;
    fc.push(`${body}apad=whole_dur=${n3(D)},` + (A > 0 ? `atrim=start=${n3(A)}:end=${n3(D)},asetpts=PTS-STARTPTS` : `atrim=duration=${n3(D)}`) + `[L${i}]`);
    if (keep) { fc.push(`[L${i}]asplit=2[Lm${i}][Lk${i}]`); mixIn.push(`[Lm${i}]`); keepOut.push({ lab: `[Lk${i}]`, title: l.title }); }
    else mixIn.push(`[L${i}]`);
  });
  const maps = ['-map', '[vout]'];
  const titles = [];
  if (mixIn.length) {
    fc.push(mixIn.length > 1 ? `${mixIn.join('')}amix=inputs=${mixIn.length}:duration=longest:normalize=0[amix]` : `${mixIn[0]}anull[amix]`);
    maps.push('-map', '[amix]'); titles.push('Mix');
    keepOut.forEach(k => { maps.push('-map', k.lab); titles.push(k.title); });
  }
  const tail = ['-t', n3(OD), '-r', String(F), '-colorspace', CM === 'bt601' ? 'bt470bg' : 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
  if (titles.length) tail.push('-c:a', 'aac', '-b:a', `${Number(job.abr) || 192}k`);
  titles.forEach((n, i) => tail.push(`-metadata:s:a:${i}`, `title=${n}`, `-metadata:s:a:${i}`, `handler_name=${n}`));
  if (titles.length) tail.push('-disposition:a:0', 'default');
  tail.push('-metadata', 'comment=LookAtThis · advanced editor', '-movflags', '+faststart', job.out);
  return [...args, '-filter_complex', fc.join(';'), ...maps, ...encArgs, ...tail];
}

function run(ffmpeg, args, D, onProgress, ctl) {
  return new Promise(resolve => {
    if (ctl && ctl.cancelled) return resolve({ code: -2, err: 'Zrušené' });
    let err = '', buf = '', f;
    try { f = FFArgs.fit(args); } catch (e) { return resolve({ code: -3, err: e.message }); }
    const p = spawn(ffmpeg, f.args, f.opts);
    if (ctl) ctl.track(p);
    p.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/out_time_us=(\d+)/g);
      if (m) { const us = Number(m[m.length - 1].split('=')[1]); if (onProgress) onProgress(Math.min(1, us / 1e6 / D)); buf = buf.slice(-200); }
    });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    p.on('error', e => { f.done(); resolve({ code: -1, err: e.message }); });
    p.on('close', code => { f.done(); resolve({ code, err }); });
  });
}

/* videoEncArgs(enc) z engine; keď HW enkodér zlyhá, skúsi to procesor */
/* ctl (voliteľné): { cancelled, track(proc) } — export sa dá zrušiť zabitím procesu */
async function exportProject(ffmpeg, job, enc, videoEncArgs, onProgress, ctl) {
  if (!(job.video || []).length && !(job.audio || []).length && !(job.overlays || []).length) throw new Error('Časová os je prázdna');
  const OD = Math.max(0.2, Number(job.duration) || 0) - rangeFrom(job);
  const cancelled = () => ctl && ctl.cancelled;
  // pokusy: HW dekódovanie + zvolený enkodér → bez HW dekódovania → procesor (x264)
  const tries = [[enc, true], [enc, false]];
  if (enc && enc.fam !== 'x264' && !job.fixedEnc) tries.push([null, false]);
  let r;
  for (const [e, hw] of tries) {
    r = await run(ffmpeg, buildArgs(job, videoEncArgs(e), { hw }), OD, onProgress, ctl);
    if (r.code === 0 || r.code === -3 || cancelled()) break;
  }
  if (cancelled()) throw new Error('Zrušené');
  if (r.code !== 0) throw new Error((String(r.err).trim().split(/\r?\n/).pop()) || 'Export zlyhal');
  return job.out;
}

module.exports = { exportProject, buildArgs, videoChain, prepOverlays, adjFilters };
