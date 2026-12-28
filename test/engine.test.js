const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { FF, quiet, tmp, ff, video, segments, tone } = require('./pomoc');
const { Engine, probe, thumbnail } = require('../src/main/engine');
const Partial = require('../src/main/partial'), TS = require('../src/main/tsprobe');

const SYS = { id: 'system', name: 'Systém (bez Discordu)', without: 'Discord.exe' }, GAME = { id: 'game', name: 'Hra' }, VOICE = { id: 'discord', name: 'Discord' }, MIC = { id: 'mic', name: 'Mikrofón' };
/* engine s hotovými segmentmi, akoby buffer práve bežal */
function engine(tracks, secs = 6, tones, codec) {
  const root = tmp(), dir = path.join(root, 'buf', String(Date.now()));
  segments(dir, secs, tones || tracks.map((_, i) => 300 + i * 400), codec);
  const e = new Engine({ ffmpeg: FF, fxaudio: 'nic', tmpRoot: path.join(root, 'buf'), recRoot: path.join(root, 'rec'), log: quiet });
  e.settings = { mixTrack: true, bufferEnabled: true, bufferSeconds: 60, fps: 60 };
  e.dir = dir; e.trackOrder = tracks; e.dirTracks.set(dir, tracks);
  e.proc = { exitCode: null }; e.state = 'on'; e.wanted = true;
  return { e, root, out: path.join(root, 'klipy') };
}
const mp4s = d => fs.readdirSync(d).filter(f => f.endsWith('.mp4'));

test('klip sa poskladá a nič rozpracované po ňom neostane', async () => {
  const { e, out } = engine([SYS, GAME, VOICE, MIC]);
  const r = await e.saveClip(out, 60), i = await probe(FF, r.path);
  assert.deepStrictEqual(mp4s(out), [path.basename(r.path)]);
  assert.ok(Math.abs(i.duration - 6) < 0.3, 'dĺžka ' + i.duration);
  assert.deepStrictEqual(i.titles, ['Mix (všetko)', 'Systém (bez Discordu)', 'Hra', 'Discord', 'Mikrofón']);
});
test('mix obsahuje Discord aj s vypnutým mikrofónom', async () => {
  const { e, out } = engine([SYS, GAME, VOICE]); // 300, 700, 1100 Hz
  const r = await e.saveClip(out, 60);
  assert.strictEqual((await probe(FF, r.path)).titles[0], 'Mix (všetko)');
  assert.ok(tone(r.path, 0, 300) > -30, 'chýba systém');
  assert.ok(tone(r.path, 0, 1100) > -30, 'chýba Discord');
});
test('keď je zapnutý len Systém, mix sa nerobí', async () => {
  const { e, out } = engine([{ id: 'system', name: 'Systém' }]);
  assert.deepStrictEqual((await probe(FF, (await e.saveClip(out, 60)).path)).titles, ['Systém']);
});
/* časy snímok a začiatok zvuku, ako ich vidí prehrávač */
function times(file) {
  const out = a => require('child_process').spawnSync(FF, ['-v', 'error', '-i', file, ...a, '-f', 'framecrc', '-'], { encoding: 'utf8' }).stdout.split('\n');
  const tb = +(out(['-map', '0:v', '-c', 'copy']).find(l => l.startsWith('#tb')).split('/')[1]);
  return out(['-map', '0:v', '-c', 'copy']).filter(l => /^\d/.test(l)).map(l => +l.split(',')[2] / tb).sort((a, b) => a - b);
}
test('buffer v AV1: klip má obraz aj všetky stopy a snímky idú rovnomerne', async () => {
  const { e, out } = engine([SYS, MIC], 7, null, 'av1');
  e.warns = []; e.log = { ...quiet, warn: (...a) => e.warns.push(a.join(' ')) };
  const rg = TS.range(path.join(e.dir, 'seg000001.ts')); // druhý segment: 2–4 s (+1 s posun)
  assert.ok(Math.abs(rg.vFirst - 3) < 0.03 && Math.abs(rg.vLast - 4.98) < 0.03 && Math.abs(rg.aFirst - 3) < 0.1 && Math.abs(rg.aLast - 5) < 0.1, JSON.stringify(rg));
  // posledný segment sa ešte zapisuje: chýba mu kus na konci
  const last = e.segments().pop(), f = path.join(e.dir, last.f); fs.truncateSync(f, fs.statSync(f).size - 3000);
  const r = await e.saveClip(out, 60), i = await probe(FF, r.path);
  assert.strictEqual(i.vcodec, 'av1'); assert.deepStrictEqual(i.titles, ['Mix (systém + mikrofón)', 'Systém (bez Discordu)', 'Mikrofón']);
  assert.deepStrictEqual(e.warns, []); // časy segmentov sa dajú prečítať a nadväzujú
  assert.ok(i.duration > 6 && i.duration < 7.2, 'dĺžka ' + i.duration);
  const t = times(r.path), d = t.slice(1).map((x, k) => x - t[k]);
  assert.ok(t.length > 360, 'snímok ' + t.length); assert.ok(Math.max(...d) < 0.018 && Math.min(...d) > 0.015, `medzery ${Math.min(...d)}–${Math.max(...d)}`);
  assert.ok(tone(r.path, 1, 300) > -30 && tone(r.path, 2, 700) > -30);
  assert.strictEqual(require('child_process').spawnSync(FF, ['-v', 'error', '-i', r.path, '-f', 'null', '-'], { encoding: 'utf8' }).stderr, '');
});
test('neúspešné skladanie nenechá v knižnici súbor', async () => {
  const { e, out } = engine([SYS]);
  for (const s of e.segments()) fs.writeFileSync(path.join(e.dir, s.f), 'x'.repeat(5000));
  await assert.rejects(e.saveClip(out, 60));
  assert.deepStrictEqual(fs.readdirSync(out), []);
});
test('klip cez reštart bufferu sa spojí', async () => {
  const { e, out, root } = engine([SYS, MIC], 4);
  const old = { dir: e.dir, endedAt: Date.now(), trackOrder: e.trackOrder };
  const d2 = path.join(root, 'buf', String(Date.now() + 1000)); segments(d2, 4, [300, 700]);
  e.past = [old]; e.dir = d2; e.dirTracks.set(d2, e.trackOrder);
  const r = await e.saveClip(out, 60), i = await probe(FF, r.path);
  assert.ok(Math.abs(i.duration - 8) < 0.5, 'dĺžka ' + i.duration);
  assert.strictEqual(mp4s(out).length, 1);
});
test('dvojité zastavenie uloží nahrávku raz', async () => {
  const { e, out } = engine([SYS, MIC]);
  await e.startRecording(); e.recording.parts[0].startIdx = 0;
  const [a, b] = await Promise.all([e.stopRecording(out), new Promise(r => setTimeout(r, 150)).then(() => e.stopRecording(out))]);
  assert.strictEqual(a.path, b.path);
  assert.strictEqual(mp4s(out).length, 1);
  assert.deepStrictEqual(fs.readdirSync(e.recRoot), [], 'bezpečná kópia sa mala uvoľniť');
});
test('nastavenia zmenené počas nahrávania sa použijú po nej', async () => {
  const { e, out } = engine([SYS]);
  let used = null; e.stop = async () => { e.proc = null; }; e.start = async s => { used = s; };
  await e.startRecording(); e.recording.parts[0].startIdx = 0;
  assert.strictEqual(await e.restart({ ...e.settings, fps: 30 }), false);
  assert.strictEqual(used, null, 'počas nahrávky sa nereštartuje');
  await e.stopRecording(out); await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(used && used.fps, 30);
});
test('nahrávka po páde appky sa obnoví aj s hrou', async () => {
  const { e, root, out } = engine([SYS, MIC]);
  e.tracks.game = { status: 'bound', name: 'cs2.exe' };
  await e.startRecording(); e.recording.parts[0].startIdx = 0; e.secureRec(true); // a tu appka spadne
  const n = new Engine({ ffmpeg: FF, fxaudio: 'nic', tmpRoot: path.join(root, 'buf'), recRoot: e.recRoot, log: quiet });
  const [r] = await n.recoverRecordings(out);
  assert.strictEqual(r.game, 'Counter-Strike 2');
  assert.ok((await probe(FF, r.path)).duration > 5);
});
test('náhľad: krátke video áno, poškodené nie', async () => {
  const d = tmp(), s = video(path.join(d, 's.mp4'), 0.5), bad = path.join(d, 'bad.mp4');
  // nedokončené mp4: chýba hlavička (moov), ako keď sa ffmpeg zabije uprostred
  const b = fs.readFileSync(video(path.join(d, 'l.mp4'), 3)); b.write('zzzz', b.indexOf('moov')); fs.writeFileSync(bad, b);
  assert.strictEqual(await thumbnail(FF, s, path.join(d, 's.jpg')), true);
  assert.ok(fs.statSync(path.join(d, 's.jpg')).size > 0);
  assert.strictEqual(await thumbnail(FF, bad, path.join(d, 'b.jpg')), false);
});
test('video s desiatkami titulkov: rozmery, dĺžka aj zvuk', async () => {
  const d = tmp(), srt = path.join(d, 'a.srt'), f = path.join(d, 'film.mkv'), N = 30;
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nx\n');
  const l = [...Array(N).keys()];
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2', '-f', 'lavfi', '-i', 'sine=d=2', ...l.flatMap(() => ['-i', srt]), '-map', '0', '-map', '1', ...l.flatMap(i => ['-map', String(i + 2)]), '-c:v', 'libx264', '-c:a', 'aac', '-c:s', 'srt', ...l.flatMap(i => [`-metadata:s:s:${i}`, 'title=Titulky s dlhším názvom ' + i, `-metadata:s:s:${i}`, 'STATISTIKA=nejaký dlhší údaj z programu']), f]);
  const i = await probe(FF, f);
  assert.deepStrictEqual([i.width, i.height, i.audio], [320, 180, 1]); assert.ok(i.duration > 1.5);
});
test('hotové video neprepíše iné s rovnakým menom', async () => {
  const d = tmp(), out = path.join(d, 'a.mp4'); fs.writeFileSync(out, 'pôvodné');
  const r = await Partial.writeVia(out, async p => fs.writeFileSync(p, 'nové'));
  assert.strictEqual(path.basename(r), 'a (2).mp4'); assert.strictEqual(fs.readFileSync(out, 'utf8'), 'pôvodné');
  await assert.rejects(Partial.writeVia(path.join(d, 'b.mp4'), async p => { fs.writeFileSync(p, 'x'); throw new Error('zrušené'); }));
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['a (2).mp4', 'a.mp4']);
});
test('upratanie zvyškov: staré preč, práve rozpracované nechaj', () => {
  const d = tmp(), a = path.join(d, 'a.lat-part.mp4'), b = path.join(d, 'b.lat-part.mp4'); [a, b, path.join(d, 'c.mp4')].forEach(f => fs.writeFileSync(f, 'x'));
  fs.utimesSync(a, new Date(0), new Date(0));
  assert.strictEqual(Partial.sweep([d], Date.now() - 60000), 1);
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['b.lat-part.mp4', 'c.mp4']);
});
