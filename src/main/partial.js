/* Rozpracované videá: ffmpeg píše do „názov.lat-part.mp4“ a na konečné meno sa súbor premenuje, až keď je celý.
   Keď sa appka alebo PC medzitým vypne, v knižnici neostane nedokončené video, ktoré sa nedá otvoriť. */
const fs = require('fs');
const path = require('path');

const PART = /\.lat-part(\.tmp)?\.mp4$/i;
const isPart = f => PART.test(String(f));
const partOf = out => out.replace(/\.mp4$/i, '') + '.lat-part.mp4';
const rm = f => { try { fs.unlinkSync(f); } catch (e) { } };

/* premenuj hotový súbor na konečné meno. Nikdy neprepíše iné video a chvíľu počká, keď ho drží antivírus. */
async function finish(part, out) {
  const base = out.replace(/\.mp4$/i, '');
  let to = out, k = 2;
  while (fs.existsSync(to)) to = `${base} (${k++}).mp4`;
  for (let i = 0; ; i++) {
    try { fs.renameSync(part, to); return to; } catch (e) {
      if (i >= 10 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      await new Promise(r => setTimeout(r, 100 + i * 100));
    }
  }
}
/* make(part) vyrobí video; vráti skutočnú konečnú cestu. Pri chybe po sebe uprace. */
async function writeVia(out, make) {
  const part = partOf(out);
  try { await make(part); return await finish(part, out); } catch (e) { rm(part); throw e; }
}
/* čo ostalo po páde appky; before = maž len súbory staršie ako tento čas (štart appky), nie práve rozpracované */
function sweep(dirs, before = Date.now()) {
  let n = 0;
  for (const d of dirs) {
    let names = []; try { names = fs.readdirSync(d); } catch (e) { continue; }
    for (const f of names) if (isPart(f)) { const p = path.join(d, f); try { if (fs.statSync(p).mtimeMs < before) { rm(p); n++; } } catch (e) { } }
  }
  return n;
}

module.exports = { isPart, partOf, finish, writeVia, sweep };
