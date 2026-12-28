/* Nastavenia v jednom JSON súbore v AppData\Roaming\LookAtThis */
const fs = require('fs');
const path = require('path');

const DEFAULT_EXCLUDE = [
  'explorer.exe', 'electron.exe', 'LookAtThis.exe', 'ClipIt.exe', 'Discord.exe', 'SteelSeriesGG.exe', 'SteelSeriesSonar.exe', 'SteelSeriesEngine.exe',
  'obs64.exe', 'ShellExperienceHost.exe', 'StartMenuExperienceHost.exe', 'SearchHost.exe', 'Taskmgr.exe', 'LockApp.exe', 'Claude.exe'
];

function defaults(videosDir) {
  return {
    clipsDir: path.join(videosDir, 'LookAtThis'),
    bufferEnabled: true,
    bufferSeconds: 60,
    monitor: 0,
    fps: 60,
    resolution: 'native',
    quality: 'high',
    qualityMbps: 20,
    hdrMode: 'auto',
    hdrBright: 'normal',
    encoder: 'auto',
    codec: 'h264',
    av1To: 'h264', // klip nahratý v AV1 sa po uložení prevedie: 'h264' | 'hevc' | 'off'
    cursor: true,
    tracks: [
      { id: 'system', on: true, name: 'Systém', kind: 'device', flow: 'render', deviceId: '', deviceName: '' },
      { id: 'game', on: true, name: 'Hra', kind: 'foreground', exe: '' },
      { id: 'discord', on: true, name: 'Discord', kind: 'process', exe: 'Discord.exe' },
      { id: 'mic', on: true, name: 'Mikrofón', kind: 'device', flow: 'capture', deviceId: '', deviceName: '' }
    ],
    games: [],
    exclude: DEFAULT_EXCLUDE.slice(),
    mixTrack: true,
    fullVolume: true, // hra a chat sa nahrajú naplno, aj keď ich stíšiš v mixéri hlasitosti Windowsu
    sysNoVoice: true, // hlasový chat (stopa Discord) nebude aj v stope Systém
    playerSources: [], // záložka Prehrávač: { type: 'file' | 'folder', path } — odkazy, nič sa nekopíruje
    gameNames: {},
    hotkeys: { clip: 'Alt+F10', record: 'Alt+F9', short: '', mark: '' },
    autoWinCrop: false,
    obsBridge: false,
    obsPath: '',
    obsPort: 4455,
    obsPassword: '',
    obsEncoder: '',
    hidingGames: ['valorant-win64-shipping.exe'], // hry, čo sa skrývajú pred snímaním → OBS sa spustí hneď s nimi
    ignoreRecorders: [],
    hotkeysAdmin: false,
    rawInput: true,
    shortSeconds: 15,
    cleanupGB: 0,
    updateChannel: 'stable',
    launchAtLogin: true,
    closeToTray: true,
    sounds: true,
    clipSound: 'beep',
    soundVolume: 0.6,
    overlay: true,
    overlayCorner: 'tr',
    overlayStyle: 'eye',
    powerSave: 'auto',
    notify: true,
    accent: '#ff9f0a',
    appearance: 'auto',
    onboarded: false
  };
}

/* prečítaj JSON; keď je poškodený (výpadok prúdu pri zápise), vezmi zálohu .bak a pokazený súbor odlož ako .bad.
   Vráti { data, from: 'main' | 'bak' | 'none', lost } — lost = súbor existoval, ale nedá sa prečítať ani on, ani záloha */
function readSafe(file) {
  const isObj = x => x && typeof x === 'object' && !Array.isArray(x);
  const read = f => { const x = JSON.parse(fs.readFileSync(f, 'utf8')); if (!isObj(x)) throw new Error('neplatný obsah'); return x; };
  const had = fs.existsSync(file);
  if (!had) return { data: null, from: 'none', lost: false };
  try { return { data: read(file), from: 'main', lost: false }; } catch (e) { }
  try { fs.copyFileSync(file, file + '.bad'); } catch (e) { }
  try { return { data: read(file + '.bak'), from: 'bak', lost: false }; } catch (e) { }
  return { data: null, from: 'none', lost: true };
}
const BAK_EVERY = 3600e3;

function create(dir, videosDir, log = { info() { }, warn() { } }) {
  const file = path.join(dir, 'settings.json');
  const meta = path.join(dir, 'clips.json');
  let data = defaults(videosDir);
  let clipMeta = {};
  const rs = readSafe(file), rm = readSafe(meta);
  const bakAt = {};
  for (const [f, r] of [[file, rs], [meta, rm]]) {
    if (r.from === 'bak') log.warn(`${path.basename(f)} bol poškodený, obnovený zo zálohy`);
    if (r.lost) log.warn(`${path.basename(f)} je poškodený a záloha nie je, začínam odznova`);
    if (r.from === 'main') { try { fs.copyFileSync(f, f + '.bak'); bakAt[f] = Date.now(); } catch (e) { } }
  }
  if (rs.data) {
    const saved = rs.data;
    data = { ...data, ...saved, hotkeys: { ...data.hotkeys, ...(saved.hotkeys || {}) } };
    // stopy: doplň chýbajúce, zachovaj uložené
    const byId = Object.fromEntries((Array.isArray(saved.tracks) ? saved.tracks : []).map(t => [t.id, t]));
    data.tracks = defaults(videosDir).tracks.map(t => ({ ...t, ...(byId[t.id] || {}) }));
  }
  if (rm.data) clipMeta = rm.data;

  let t = null, tm = null;
  /* zápis cez dočasný súbor, ktorý sa pred premenovaním naozaj dostane na disk (fsync); raz za hodinu sa predošlá verzia odloží ako záloha */
  const write = (f, obj) => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const fd = fs.openSync(f + '.tmp', 'w');
      try { fs.writeFileSync(fd, JSON.stringify(obj, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (Date.now() - (bakAt[f] || 0) > BAK_EVERY && fs.existsSync(f)) { try { JSON.parse(fs.readFileSync(f, 'utf8')); fs.copyFileSync(f, f + '.bak'); bakAt[f] = Date.now(); } catch (e) { } }
      fs.renameSync(f + '.tmp', f);
    } catch (e) { log.warn(`${path.basename(f)} sa neuložil: ${e.message}`); }
  };
  return {
    get: () => data,
    set(patch) { data = { ...data, ...patch }; clearTimeout(t); t = setTimeout(() => write(file, data), 150); return data; },
    flush() { clearTimeout(t); write(file, data); clearTimeout(tm); write(meta, clipMeta); },
    meta: () => clipMeta,
    setMeta(p, m) { if (m == null) delete clipMeta[p]; else clipMeta[p] = { ...(clipMeta[p] || {}), ...m }; clearTimeout(tm); tm = setTimeout(() => write(meta, clipMeta), 300); },
    defaults: () => defaults(videosDir),
    metaLost: rm.lost, metaRestored: rm.from === 'bak',
    DEFAULT_EXCLUDE
  };
}

module.exports = { create };
