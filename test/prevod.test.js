/* prevod AV1 → H.264/HEVC: nahradenie originálu, stopy, zlyhanie, otvorený klip, prerušenie */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { FF, quiet, tmp, ff, video, tone } = require('./pomoc');
const { Converter, vcodec, encArgs } = require('../src/main/convert');
const { probe } = require('../src/main/engine');
const Partial = require('../src/main/partial');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const X264 = { fam: 'x264', name: 'libx264' };

function av1(file, secs = 3, tones = [440, 880]) {
  const src = video(file.replace(/\.mp4$/, '-src.mp4'), secs, tones);
  ff(['-i', src, '-map', '0', '-c:v', 'libaom-av1', '-cpu-used', '8', '-crf', '40', '-g', '60', '-c:a', 'copy', ...tones.flatMap((_, i) => [`-metadata:s:a:${i}`, `handler_name=Stopa ${i + 1}`]), file]);
  fs.unlinkSync(src);
  fs.utimesSync(file, new Date(1.7e12), new Date(1.7e12));
  return file;
}
function setup(over = {}) {
  const meta = {}, log = { done: [], fail: [], ev: [] };
  const c = new Converter({
    ffmpeg: FF, log: quiet, pick: () => X264, inUse: async () => false, meta: () => meta,
    setMeta: (p, m) => { if (m == null) delete meta[p]; else meta[p] = { ...meta[p], ...m }; },
    event: e => log.ev.push(e), done: (j, r) => log.done.push(r), fail: (j, e) => log.fail.push(e.message),
    task: () => { const ps = []; const k = { cancelled: false, track: p => ps.push(p), cancel() { k.cancelled = true; ps.forEach(p => p.kill('SIGKILL')); }, done() { } }; return k; }, ...over
  });
  c.poll = 200;
  return { c, meta, log };
}
const parts = d => fs.readdirSync(d).filter(Partial.isPart);

test('kodek sa prečíta z hlavičky súboru', async () => {
  const d = tmp();
  assert.equal(await vcodec(av1(path.join(d, 'a.mp4'), 1, [440])), 'av1');
  assert.equal(await vcodec(video(path.join(d, 'b.mp4'), 1)), 'h264');
  ff(['-i', path.join(d, 'b.mp4'), '-c:v', 'libx265', '-x265-params', 'log-level=error', '-movflags', '+faststart', path.join(d, 'c.mp4')]);
  assert.equal(await vcodec(path.join(d, 'c.mp4')), 'hevc');
  fs.writeFileSync(path.join(d, 'x.mp4'), 'nie je video'); assert.equal(await vcodec(path.join(d, 'x.mp4')), '');
  assert.equal(await vcodec(path.join(d, 'nie.mp4')), '');
});

test('AV1 klip sa nahradí H.264: všetky stopy, názvy, dĺžka aj dátum ostanú', async () => {
  const d = tmp(), f = av1(path.join(d, 'klip.mp4')), a = await probe(FF, f), { c, meta, log } = setup();
  meta[f] = { game: 'CS2', conv: 'h264' };
  await c.add(f, 'h264').promise;
  const b = await probe(FF, f);
  assert.deepEqual(log.fail, []); assert.equal(b.vcodec, 'h264'); assert.equal(b.audio, 2);
  assert.ok(Math.abs(b.duration - a.duration) < 0.1); assert.deepEqual(b.titles, a.titles); assert.match(b.titles.join(), /Stopa 2/);
  assert.equal(fs.statSync(f).mtimeMs, 1.7e12);
  assert.ok(tone(f, 0, 440) > -30 && tone(f, 1, 880) > -30);
  assert.equal(meta[f].conv, undefined); assert.equal(meta[f].game, 'CS2');
  assert.deepEqual(parts(d), []); assert.equal(c.jobs.length, 0);
});

test('keď prevod zlyhá, originál ostane bajt po bajte rovnaký', async () => {
  const d = tmp(), f = av1(path.join(d, 'klip.mp4'), 1, [440]);
  const b = fs.readFileSync(f); fs.writeFileSync(f, b.subarray(0, Math.floor(b.length / 2))); // odseknutý súbor
  const cut = fs.readFileSync(f), { c, log } = setup();
  await c.add(f, 'h264').promise;
  assert.equal(log.fail.length, 1); assert.ok(fs.readFileSync(f).equals(cut)); assert.deepEqual(parts(d), []);
});

test('otvorený klip sa nenahradí, kým ho nezavrieš, a ostatné medzitým idú ďalej', async () => {
  const d = tmp(), f = av1(path.join(d, 'a.mp4'), 1, [440]), g = av1(path.join(d, 'b.mp4'), 1, [440]);
  let open = true; const { c, log } = setup({ inUse: async p => open && p === f });
  const j = c.add(f, 'h264'), k = c.add(g, 'h264');
  await k.promise;
  assert.equal(await vcodec(g), 'h264'); assert.equal(await vcodec(f), 'av1'); assert.ok(j.waiting);
  await assert.rejects(c.wait(f), /otvorený/);
  open = false; await j.promise;
  assert.equal(await vcodec(f), 'h264'); assert.equal(log.done.length, 2); assert.deepEqual(parts(d), []);
});

test('zmazanie alebo ukončenie počas prevodu: nič po ňom neostane a po reštarte sa dokončí', async () => {
  const d = tmp(), f = av1(path.join(d, 'a.mp4'), 6, [440]), one = setup();
  one.meta[f] = { conv: 'h264' };
  one.c.add(f, 'h264'); while (!parts(d).length) await sleep(5);
  await one.c.stop();
  assert.equal(await vcodec(f), 'av1'); assert.deepEqual(parts(d), []); assert.deepEqual(one.log.fail, []); assert.equal(one.meta[f].conv, 'h264');
  const two = setup(); Object.assign(two.meta, one.meta);
  two.c.resume(); await two.c.wait(f);
  assert.equal(await vcodec(f), 'h264');
  const g = av1(path.join(d, 'b.mp4'), 6, [440]);
  two.c.add(g, 'h264'); while (!parts(d).length) await sleep(5);
  await two.c.release(g); fs.unlinkSync(g);
  assert.equal(two.c.jobs.length, 0); assert.deepEqual(parts(d), []); assert.deepEqual(two.log.fail, []);
});

test('ručný prevod spraví kópiu a originál nechá', async () => {
  const d = tmp(), f = av1(path.join(d, 'a.mp4'), 1, [440]), out = path.join(d, 'a (H.264).mp4'), { c } = setup();
  await c.add(f, 'h264', { copy: true, out }).promise;
  assert.equal(await vcodec(f), 'av1'); assert.equal(await vcodec(out), 'h264');
});

test('HEVC má značku hvc1 (inak ho iPhone a Mac neprehrajú) a strop podľa originálu', () => {
  const a = encArgs({ fam: 'nvenc', name: 'hevc_nvenc' }, { fps: 60 }, 20000).join(' ');
  assert.match(a, /-tag:v hvc1/); assert.match(a, /-maxrate 26000k/);
  assert.doesNotMatch(encArgs({ fam: 'nvenc', name: 'h264_nvenc' }, { fps: 60 }, 20000).join(' '), /hvc1/);
});
