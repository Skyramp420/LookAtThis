/* Pás miniatúr pre časovú os advanced editora: jeden JPEG s n políčkami vedľa seba.
   ffmpeg rozbalí len kľúčové snímky (-skip_frame nokey), takže dvojminútový 1440p klip je hotový za zlomok sekundy.
   Predtým ich robil prehrávač v okne: 60 skokov po celom videu, práve keď chceš začať strihať. */
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { probe } = require('./engine');

const TH = 54;
async function make(ffmpeg, file, duration, dir, key) {
  const info = await probe(ffmpeg, file), D = duration || info.duration;
  if (!(D > 0) || !(info.width > 0) || !(info.height > 0)) throw new Error('miniatúry: neznáma dĺžka alebo rozmer');
  const n = Math.max(4, Math.min(80, Math.ceil(D / 2))), tw = Math.max(8, Math.round(TH * info.width / info.height / 2) * 2);
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, key + '.jpg'), tmp = path.join(dir, key + '.tmp.jpg');
  const vf = `fps=${(n / D).toFixed(6)}:start_time=0,scale=${tw}:${TH}:flags=area,tpad=stop=-1:stop_mode=clone,tile=${n}x1`;
  const r = await new Promise(res => {
    let err = '';
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-skip_frame', 'nokey', '-i', file, '-map', '0:v:0', '-vf', vf, '-frames:v', '1', '-q:v', '3', tmp], { windowsHide: true });
    p.stderr.on('data', d => { err = (err + d).slice(-800); });
    p.on('error', e => res({ code: -1, err: e.message })); p.on('close', code => res({ code, err }));
  });
  if (r.code !== 0 || !fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch (e) { } throw new Error('miniatúry: ' + (r.err.trim().split(/\r?\n/).pop() || r.code)); }
  fs.renameSync(tmp, out);
  fs.writeFileSync(path.join(dir, key + '.json'), JSON.stringify({ n, tw, th: TH }));
  return { file: out, n, tw, th: TH };
}
module.exports = { make };
