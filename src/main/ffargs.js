/* Dlhé príkazy pre ffmpeg. Windows dovolí príkaz najviac 32 767 znakov a strih s desiatkami úsekov alebo s animáciou ich má viac
   (spawn potom skončí na ENAMETOOLONG a export vôbec nezačne). Preto:
   1. graf filtrov ide do dočasného súboru (-filter_complex_script),
   2. keď to nestačí, vstupy sa zapíšu krátko: priečinok, kde ich je najviac, je pracovný a ostane len názov súboru. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const LIMIT = 32000, SAFE = 8000;
const size = args => args.reduce((n, a) => n + String(a).length + 3, 0); // 3 = medzera a úvodzovky

/* → { args, opts (pre spawn), done() } ; done() zmaže dočasný súbor, keď ffmpeg skončí */
function fit(args) {
  const out = args.slice(), opts = { windowsHide: true };
  let tmp = null;
  if (size(out) > SAFE) {
    const i = out.indexOf('-filter_complex');
    if (i >= 0) {
      tmp = path.join(os.tmpdir(), `lat-graf-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
      fs.writeFileSync(tmp, out[i + 1]);
      out.splice(i, 2, '-filter_complex_script', tmp);
    }
  }
  const done = () => { if (tmp) { try { fs.unlinkSync(tmp); } catch (e) { } tmp = null; } };
  if (size(out) > LIMIT / 2) {
    const at = [], count = new Map();
    out.forEach((a, k) => { if (a === '-i' && path.isAbsolute(String(out[k + 1]))) { at.push(k + 1); const d = path.dirname(out[k + 1]); count.set(d, (count.get(d) || 0) + 1); } });
    const best = [...count].sort((a, b) => b[1] - a[1])[0];
    if (best) { opts.cwd = best[0]; for (const k of at) if (path.dirname(out[k]) === best[0]) out[k] = './' + path.basename(out[k]); }
  }
  if (size(out) > LIMIT) { done(); throw new Error('Strih má priveľa úsekov na jeden export. Rozdeľ ho cez In a Out na dve časti.'); }
  return { args: out, opts, done };
}

module.exports = { fit, size, LIMIT };
