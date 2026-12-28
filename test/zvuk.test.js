/* pomocník fxaudio: identifikátory rozhraní Windowsu a vyrovnanie hlasitosti.
   Zlý identifikátor nespadne, Windows len povie „nepoznám“: do 1.2.7 preto vyrovnanie potichu nič nerobilo. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { quiet, tmp } = require('./pomoc');
const { Engine } = require('../src/main/engine');
const N = path.join(__dirname, '..', 'native');
/* z hlavičiek Windows SDK */
const IID = {
  IMMDeviceEnumerator: 'a95664d2-9614-4f35-a746-de8db63617e6', IAudioClient: '1cb9ad4c-dbfa-4c32-b178-c2f568a703b2', IAudioCaptureClient: 'c8adbd64-e71e-48a0-a4de-185c395cd317',
  IAudioSessionManager2: '77aa99a0-1bd6-484f-8bc7-2c654c9a9b6f', ISimpleAudioVolume: '87ce5498-68d6-44e5-9215-6da47ef883d8',
  IAudioSessionControl2: 'bfb7ff88-7239-4fc9-8fa2-07c950be9c6d', IAudioMeterInformation: 'c02216f6-8c67-4b5b-9d00-d008e73e0064'
};
test('identifikátory rozhraní sedia v zdrojáku aj v pribalenom fxaudio.exe', () => {
  const src = fs.readFileSync(path.join(N, 'fxaudio.c'), 'utf8'), exe = fs.readFileSync(path.join(N, 'fxaudio.exe'));
  for (const [name, id] of Object.entries(IID)) {
    const m = src.match(new RegExp(`DEFINE_GUID\\(IID_${name}_, ([^)]+)\\)`)); assert.ok(m, name);
    const v = m[1].split(',').map(x => parseInt(x)), h = (n, l) => n.toString(16).padStart(l, '0');
    assert.strictEqual(`${h(v[0], 8)}-${h(v[1], 4)}-${h(v[2], 4)}-${h(v[3], 2)}${h(v[4], 2)}-${v.slice(5).map(x => h(x, 2)).join('')}`, id, name);
    const b = Buffer.alloc(16); b.writeUInt32LE(v[0], 0); b.writeUInt16LE(v[1], 4); b.writeUInt16LE(v[2], 6); v.slice(3).forEach((x, i) => { b[8 + i] = x; });
    assert.ok(exe.includes(b), `${name} nie je vo fxaudio.exe (treba ho skompilovať nanovo)`);
  }
});
test('naplno sa nahráva hra, chat aj Systém, mikrofón nie; dá sa to vypnúť', () => {
  const d = tmp(), e = new Engine({ ffmpeg: 'x', fxaudio: 'x', tmpRoot: d, recRoot: d, log: quiet });
  const full = (t, s = {}) => e.helperArgs(t, s, 'p').includes('--full-volume');
  const sys = { id: 'system', kind: 'device', flow: 'render' }, game = { id: 'game', kind: 'foreground' }, dc = { id: 'discord', kind: 'process', exe: 'Discord.exe' }, mic = { id: 'mic', kind: 'device', flow: 'capture' };
  assert.deepStrictEqual([sys, { ...sys, without: 'Discord.exe' }, game, dc, mic].map(t => full(t)), [true, true, true, true, false]);
  assert.deepStrictEqual([sys, game, dc].map(t => full(t, { fullVolume: false })), [false, false, false]);
});
test('hlasitosť appky ide do okna ako obyčajné dáta', () => {
  const d = tmp(), e = new Engine({ ffmpeg: 'x', fxaudio: 'x', tmpRoot: d, recRoot: d, log: quiet }); let got;
  e.tracks = { game: { status: 'bound', level: 0 } }; e.on('track', t => { got = t; });
  e.onHelper({ id: 'game' }, { ev: 'appvol', v: 15 });
  assert.strictEqual(structuredClone(got).appVol, 15); assert.deepStrictEqual(structuredClone(e.tracks.game), { status: 'bound', level: 0, appVol: 15 });
});
