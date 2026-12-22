/* Stráženie miesta na disku. Nahrávka sa počas behu píše do dočasných segmentov a po zastavení sa z nich poskladá
   jeden súbor, takže na konci treba ešte raz toľko miesta. Keď by sa už nezmestila, zastavíme ju, kým sa dá uložiť. */
const fs = require('fs');
const GB = 1e9;
const WARN = 5 * GB, RESERVE = 1 * GB;

/* o = { freeTmp, freeClips (null = nevieme), sameDisk, recording, recBytes } → 'ok' | 'warn' | 'stop' */
function decide(o) {
  const tmp = o.freeTmp == null ? Infinity : o.freeTmp, clips = o.freeClips == null ? Infinity : o.freeClips;
  if (!o.recording) return Math.min(tmp, clips) < WARN / 2.5 ? 'warn' : 'ok';
  const spareClips = clips - (o.recBytes || 0);                       // čo ostane po uložení nahrávky
  const spareTmp = o.sameDisk ? spareClips : tmp;
  const spare = Math.min(spareClips, spareTmp);
  return spare < RESERVE ? 'stop' : spare < WARN ? 'warn' : 'ok';
}
async function free(dir) { try { const s = await fs.promises.statfs(dir); return s.bavail * s.bsize; } catch (e) { return null; } }
async function sameDisk(a, b) { try { const [x, y] = await Promise.all([fs.promises.stat(a), fs.promises.stat(b)]); return x.dev === y.dev; } catch (e) { return false; } }

module.exports = { decide, free, sameDisk, WARN, RESERVE };
