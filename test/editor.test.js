const test = require('node:test'), assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { FF, tmp, ff, video, tone } = require('./pomoc');
const { exportSequence, probe, videoEncArgs } = require('../src/main/engine');
const { exportProject, buildArgs } = require('../src/main/project-export');
const FFArgs = require('../src/main/ffargs');
const Mix = require('../src/shared/mix');
global.window = global.window || {}; require('../src/renderer/kf.js');
const KF = global.window.KF;

const X264 = { name: 'libx264', fam: 'x264' };
const clip = (file, start, a, b, more = {}) => ({ file, start, in: a, out: b, speed: 1, srcW: 320, srcH: 180, fit: 'fit', zoom: 1, cx: 0.5, cy: 0.5, colorFades: [], alpha: [], motion: { s: '1', x: '0', y: '0', r: '0' }, ...more });
const sound = (file, stream, start, a, b, more = {}) => ({ file, stream, lane: 'a' + stream, start, in: a, out: b, speed: 1, vol: 1, ...more });
/* priemerný jas snímky v čase t (0–255) */
function luma(file, t) {
  const r = spawnSync(FF, ['-hide_banner', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'signalstats,metadata=print', '-f', 'null', '-'], { encoding: 'utf8' });
  return parseFloat((/YAVG=([\d.]+)/.exec(r.stderr) || [])[1]);
}

test('dlhý strih: 90 úsekov s tromi stopami sa vyexportuje (limit príkazu na Windowse)', async () => {
  const d = tmp(), f = video(path.join(d, 'VALORANT 2026-12-21 20-00-00 dlhší názov klipu.mp4'), 4, [300, 700, 1100]), out = path.join(d, 'von.mp4');
  const v = [], a = [], N = 90, L = 0.1;
  for (let i = 0; i < N; i++) { const s = (i % 30) / 10; v.push(clip(f, i * L, s, s + L)); for (const k of [0, 1, 2]) a.push(sound(f, k, i * L, s, s + L)); }
  const job = { out, W: 320, H: 180, fps: 30, duration: N * L, video: v, audio: a, overlays: [] };
  assert.ok(FFArgs.size(buildArgs(job, videoEncArgs(X264))) > FFArgs.LIMIT, 'test má skúšať naozaj dlhý príkaz');
  // takto sa ffmpeg spúšťal predtým: Windows taký príkaz odmietne
  if (process.platform === 'win32') assert.strictEqual((spawnSync(FF, buildArgs(job, videoEncArgs(X264))).error || {}).code, 'ENAMETOOLONG');
  await exportProject(FF, job, X264, videoEncArgs);
  assert.ok(Math.abs((await probe(FF, out)).duration - N * L) < 0.2);
  assert.ok(tone(out, 0, 1100) > -30);
});
test('jednoduchý editor: veľa úsekov', async () => {
  const d = tmp(), f = video(path.join(d, 'Minecraft 2026-12-21 20-00-00 dlhší názov klipu.mp4'), 4, [300, 700, 1100, 1500]), out = path.join(d, 'von.mp4'), N = 60;
  const segments = Array.from({ length: N }, (_, i) => ({ file: f, in: (i % 30) / 10, out: (i % 30) / 10 + 0.1, speed: 1, audio: 4 }));
  await exportSequence(FF, { W: 320, H: 180, fps: 30, segments, overlays: [], tracks: [0, 1, 2, 3].map(i => ({ i, vol: 1, title: 'S' + i })), allTracks: ['a', 'b', 'c', 'd'], out }, X264);
  assert.ok(Math.abs((await probe(FF, out)).duration - N * 0.1) < 0.3);
});
test('príkaz: krátky ostane, aký je, dlhý ide cez súbor a po skončení sa uprace', () => {
  const s = ['-i', 'a.mp4', '-filter_complex', 'x', 'b.mp4']; assert.deepStrictEqual(FFArgs.fit(s).args, s);
  const f = FFArgs.fit(['-i', path.resolve('a.mp4'), '-filter_complex', 'y'.repeat(50000), 'b.mp4']), k = f.args.indexOf('-filter_complex_script');
  assert.strictEqual(fs.readFileSync(f.args[k + 1], 'utf8').length, 50000); f.done(); assert.ok(!fs.existsSync(f.args[k + 1]));
  const many = Array.from({ length: 200 }, (_, i) => ['-ss', '1.000', '-t', '1.000', '-i', path.resolve('/v/' + 'dlhý priečinok '.repeat(8), `klip ${i}.mp4`)]).flat();
  const m = FFArgs.fit([...many, '-filter_complex', 'z', 'b.mp4']); assert.ok(FFArgs.size(m.args) < FFArgs.LIMIT); assert.ok(m.opts.cwd); m.done();
  assert.throws(() => FFArgs.fit(Array(5000).fill('dlhý argument')), /priveľa úsekov/);
});
test('výraz pohybu pre ffmpeg sedí s náhľadom a je krátky', () => {
  const run = (e, t) => Function('t', 'lt', 'gte', 'iff', 'return ' + e.replace(/\bif\(/g, 'iff('))(t, (a, b) => +(a < b), (a, b) => +(a >= b), (c, a, b) => (c ? a : b));
  for (const ease of Object.keys(KF.EASES)) for (const [a, b] of [[1, 1.6], [-0.4, 0.4]]) {
    const tr = [{ t: 0.5, v: a, ease }, { t: 3, v: b, ease }, { t: 4, v: a }], e = KF.expr(tr, 0, 't');
    for (let t = 0; t < 5; t += 1 / 60) assert.ok(Math.abs(run(e, t) - KF.value(tr, t, 0)) < 1e-3, `${ease} v čase ${t}`);
  }
  assert.ok(KF.exprOf({ kind: 'video', kf: { scale: [{ t: 0, v: 1, ease: 'inout' }, { t: 1800, v: 1.18 }] } }, 'scale', '(t-0.0000)').length < 4000, 'nájazd na polhodinovom klipe');
});
test('nájazd kamery cez celý klip sa vyexportuje a naozaj približuje', async () => {
  const d = tmp(), f = path.join(d, 'stvorec.mp4'), out = path.join(d, 'von.mp4');
  ff(['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=12', '-vf', 'drawbox=x=110:y=40:w=100:h=100:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
  const it = { kind: 'video', kf: { scale: [{ t: 0, v: 1, ease: 'inout' }, { t: 12, v: 1.5 }], x: [{ t: 0, v: -0.03, ease: 'back' }, { t: 12, v: 0.03 }] } };
  await exportProject(FF, { out, W: 320, H: 180, fps: 30, duration: 12, audio: [], overlays: [], video: [clip(f, 0, 0, 12, { motion: { s: KF.exprOf(it, 'scale', '(t-0.0000)'), x: KF.exprOf(it, 'x', '(t-0.0000)'), y: '0', r: '0' } })] }, X264, videoEncArgs);
  const area = t => luma(out, t) - 16, r = area(11.8) / area(0.1);
  assert.ok(Math.abs(r - 2.25) < 0.15, 'plocha má narásť 2,25× a narástla ' + r.toFixed(2));
});
test('spomalenie pod 0,25× má v exporte celú dĺžku', async () => {
  const d = tmp(), f = path.join(d, 'biela.mp4'), out = path.join(d, 'von.mp4');
  ff(['-f', 'lavfi', '-i', 'color=white:s=320x180:r=60:d=1', '-f', 'lavfi', '-i', 'sine=500:r=48000:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f]);
  await exportProject(FF, { out, W: 320, H: 180, fps: 30, duration: 4, overlays: [], video: [clip(f, 0, 0, 0.5, { speed: 0.125 })], audio: [sound(f, 0, 0, 0, 0.5, { speed: 0.125 })] }, X264, videoEncArgs);
  assert.ok(luma(out, 3.5) > 200, 'na konci je čierna');
});
test('spájanie klipov so stopami v inom poradí: Discord je Discord v oboch', async () => {
  const d = tmp(), A = video(path.join(d, 'a.mp4'), 2, [300, 700, 1100]), B = video(path.join(d, 'b.mp4'), 2, [300, 1100]), out = path.join(d, 'von.mp4');
  const rows = ['Systém (bez Discordu)', 'Hra', 'Discord'], map = t => Mix.mapTracks(rows, t);
  assert.deepStrictEqual(map(['Systém (bez Discordu)', 'Discord']), [0, -1, 1]);
  const segments = [{ file: A, in: 0, out: 2, audio: 3, amap: map(rows) }, { file: B, in: 0, out: 2, audio: 2, amap: map(['Systém (bez Discordu)', 'Discord']) }];
  await exportSequence(FF, { W: 320, H: 180, fps: 30, segments, overlays: [], tracks: [{ i: 2, vol: 1, title: 'Discord' }], allTracks: rows, out }, X264);
  const half = path.join(d, 'druha.mp4'); ff(['-ss', '2.3', '-i', out, '-c:v', 'copy', '-c:a', 'aac', half]);
  assert.ok(tone(half, 0, 1100) > -30, 'v druhom klipe chýba Discord');
});
test('ktoré stopy by zneli dvakrát', () => {
  assert.deepStrictEqual(Mix.doubled(['Systém (bez Discordu)', 'Hra', 'Discord', 'Mikrofón']), ['Hra']);
  assert.deepStrictEqual(Mix.doubled(['Systém', 'Hra', 'Discord', 'Mikrofón']), ['Hra', 'Discord']);
  assert.deepStrictEqual(Mix.doubled(['Hra', 'Mikrofón']), []);
  assert.deepStrictEqual(Mix.mapTracks(['Mix (všetko)', 'Systém', 'Mikrofón'], ['Stopa 1']), [0, -1, -1]);
  assert.deepStrictEqual(Mix.mapTracks(['Mix (všetko)', 'Systém', 'Mikrofón'], ['Systém', 'Mikrofón']), [0, -1, 1]);
});

/* hlasitosť tónu v úseku výsledku (dB) */
function toneAt(file, track, hz, from, len) {
  const r = spawnSync(FF, ['-hide_banner', '-ss', String(from), '-t', String(len), '-i', file, '-map', `0:a:${track}`, '-af', `bandpass=f=${hz}:width_type=h:w=40,bandpass=f=${hz}:width_type=h:w=40,volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
  return parseFloat((/mean_volume: (-?[\d.]+)/.exec(r.stderr) || [])[1]);
}
test('stopa, ktorá na začiatku strihu nič nemá, je v exporte počuť a na správnom mieste', async () => {
  // Discord zmazaný z prvého kúska a hudba pridaná až neskôr (jediná položka na stope): predtým obe z exportu zmizli
  const d = tmp(), f = video(path.join(d, 'a.mp4'), 8, [300, 1500]), m = video(path.join(d, 'm.mp4'), 8, [3100]);
  const base = { W: 320, H: 180, fps: 30, duration: 6, overlays: [], lanes: [{ id: 'hra', title: 'Hra' }, { id: 'dc', title: 'Discord' }, { id: 'hud', title: 'Hudba' }],
    video: [clip(f, 0, 1, 3), clip(f, 2, 3, 5), clip(f, 4, 5, 7)],
    audio: [sound(f, 0, 0, 1, 3, { lane: 'hra' }), sound(f, 0, 2, 3, 5, { lane: 'hra' }), sound(f, 0, 4, 5, 7, { lane: 'hra' }),
      sound(f, 1, 2, 3, 5, { lane: 'dc' }), sound(f, 1, 4, 5, 7, { lane: 'dc' }), sound(m, 0, 3, 0, 3, { lane: 'hud' })] };
  const out = path.join(d, 'cele.mp4');
  await exportProject(FF, { ...base, out, keepTracks: true }, X264, videoEncArgs);
  // 0 = mix, 1 = Hra, 2 = Discord, 3 = Hudba
  for (const [tr, hz, at] of [[0, 300, 0.5], [0, 1500, 2.5], [0, 1500, 4.5], [0, 3100, 3.5], [2, 1500, 2.5], [3, 3100, 3.5]]) assert.ok(toneAt(out, tr, hz, at, 0.8) > -40, `stopa ${tr}, tón ${hz} v ${at} s: ${toneAt(out, tr, hz, at, 0.8)} dB`);
  for (const [tr, hz, at] of [[0, 1500, 0.8], [0, 3100, 1.9]]) assert.ok(toneAt(out, tr, hz, at, 0.8) < -55, `tón ${hz} nemá v ${at} s ešte znieť`);
  // len úsek medzi In a Out
  const cut = path.join(d, 'usek.mp4');
  await exportProject(FF, { ...base, out: cut, from: 1.5, duration: 5 }, X264, videoEncArgs);
  assert.ok(toneAt(cut, 0, 1500, 0.8, 0.8) > -40 && toneAt(cut, 0, 3100, 1.8, 0.8) > -40, 'úsek In/Out');
  assert.ok(toneAt(cut, 0, 3100, 0.3, 0.8) < -55, 'hudba v úseku nezačína skôr');
});
test('jednoduchý editor: stopa posunutá pred začiatok klipu nezmizne', async () => {
  const d = tmp(), f = video(path.join(d, 'a.mp4'), 4, [300, 1500]), out = path.join(d, 'von.mp4');
  await exportSequence(FF, { out, W: 320, H: 180, fps: 30, segments: [{ file: f, in: 0, out: 3, audio: 2 }], overlays: [], allTracks: ['Hra', 'Discord'], offsets: { 1: -400 },
    tracks: [{ i: 0, vol: 1, title: 'Hra' }, { i: 1, vol: 1, title: 'Discord' }] }, X264);
  assert.ok(toneAt(out, 0, 1500, 1, 1) > -40, `Discord: ${toneAt(out, 0, 1500, 1, 1)} dB`);
});
test('pás miniatúr: správny počet políčok z kľúčových snímok', async () => {
  const d = tmp(), f = video(path.join(d, 'a.mp4'), 9), r = await require('../src/main/strip').make(FF, f, 9, path.join(d, 'strips'), 'abc');
  const i = await probe(FF, r.file);
  assert.deepStrictEqual([r.n, i.width, i.height], [5, r.n * r.tw, 54]);
  assert.ok(fs.existsSync(path.join(d, 'strips', 'abc.json')) && !fs.existsSync(path.join(d, 'strips', 'abc.tmp.jpg')));
});
