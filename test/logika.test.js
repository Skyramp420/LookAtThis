const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { tmp, quiet } = require('./pomoc');
const { mixIds } = require('../src/shared/mix');
const { ThumbGate } = require('../src/main/thumb-gate');
const { decide } = require('../src/main/diskguard');
const Store = require('../src/main/store');
const Compress = require('../src/shared/compress');

test('čo ide do mixu', () => {
  assert.deepStrictEqual(mixIds(['system', 'game', 'discord', 'mic'], true), ['system', 'discord', 'mic']);
  assert.deepStrictEqual(mixIds(['system', 'game', 'discord', 'mic'], false), ['system', 'mic']); // chat je už v Systéme
  assert.deepStrictEqual(mixIds(['system', 'discord'], true), ['system', 'discord']);
  assert.deepStrictEqual(mixIds(['game', 'discord', 'mic'], false), ['game', 'discord', 'mic']);
  assert.deepStrictEqual(mixIds(['system', 'game'], true), []);
  assert.deepStrictEqual(mixIds(['mic'], false), []);
});
test('poškodené video sa neskúša dokola', () => {
  const g = new ThumbGate(), t0 = 1e12, st = { mtimeMs: t0 - 1e7, size: 10 };
  let runs = 0; for (let t = t0; t < t0 + 3600e3; t += 100) if (g.allow('a', st, t)) { runs++; g.fail('a', st, t); }
  assert.strictEqual(runs, 3);
  assert.ok(g.broken('a', st, t0 + 3600e3));
  assert.ok(g.allow('a', { mtimeMs: t0, size: 20 }, t0 + 3700e3), 'zmenený súbor sa skúsi znova');
});
test('súbor, ktorý sa kopíruje, sa skúša najviac raz za 5 s', () => {
  const g = new ThumbGate(), t0 = 1e12; let runs = 0;
  for (let t = t0; t < t0 + 60e3; t += 100) { const st = { mtimeMs: t, size: t }; if (g.allow('a', st, t)) { runs++; g.fail('a', st, t); } }
  assert.ok(runs <= 12, 'pokusov ' + runs);
});
test('miesto na disku', () => {
  const G = 1e9;
  assert.strictEqual(decide({ freeTmp: 100 * G, freeClips: null, recording: false }), 'ok');
  assert.strictEqual(decide({ freeTmp: 1 * G, freeClips: null, recording: false }), 'warn');
  assert.strictEqual(decide({ freeTmp: 50 * G, freeClips: 50 * G, sameDisk: true, recording: true, recBytes: 20 * G }), 'ok');
  assert.strictEqual(decide({ freeTmp: 20 * G, freeClips: 20 * G, sameDisk: true, recording: true, recBytes: 19.5 * G }), 'stop');
  assert.strictEqual(decide({ freeTmp: 20 * G, freeClips: 500 * G, sameDisk: false, recording: true, recBytes: 60 * G }), 'ok');
  assert.strictEqual(decide({ freeTmp: 0.5 * G, freeClips: 500 * G, sameDisk: false, recording: true, recBytes: 60 * G }), 'stop');
  assert.strictEqual(decide({ freeTmp: null, freeClips: null, recording: true, recBytes: 60 * G }), 'ok'); // nedá sa zistiť → nezasahuj
});
test('poškodený zoznam klipov sa obnoví zo zálohy', () => {
  const d = tmp(), f = path.join(d, 'clips.json');
  let s = Store.create(d, d, quiet); s.setMeta('a.mp4', { fav: true }); s.flush();
  s = Store.create(d, d, quiet); assert.ok(fs.existsSync(f + '.bak'));
  fs.writeFileSync(f, '\0\0\0\0');
  s = Store.create(d, d, quiet);
  assert.strictEqual(s.meta()['a.mp4'].fav, true); assert.strictEqual(s.metaLost, false); assert.strictEqual(s.metaRestored, true);
  fs.writeFileSync(f, '{'); fs.writeFileSync(f + '.bak', '');
  assert.strictEqual(Store.create(d, d, quiet).metaLost, true);
  assert.strictEqual(Store.create(tmp(), d, quiet).metaLost, false, 'nová inštalácia nie je strata');
});
test('zmenšenie na 20 MB má zmysluplný plán', () => {
  const p = Compress.plan({ duration: 60, width: 2560, height: 1440, fps: 60, targetMB: 20 });
  assert.ok(p.ok && p.height >= 720 && (p.vkbps + p.akbps) * 60 / 8 / 1000 < 20);
  assert.strictEqual(Compress.plan({ duration: 3600, width: 1920, height: 1080, fps: 60, targetMB: 10 }).ok, false);
});
