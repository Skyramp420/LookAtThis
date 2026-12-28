/* spoločné pre testy: ffmpeg, dočasný priečinok, umelé segmenty bufferu */
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const FF = process.env.FFMPEG_BIN || require('ffmpeg-static');
const quiet = { info() { }, warn() { }, error() { } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lat-test-'));
function ff(args) {
  const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg: ' + r.stderr);
}
/* video s tónmi v jednotlivých stopách (Hz) */
const inputs = (secs, tones) => ['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=60:d=${secs}`, ...tones.flatMap(h => ['-f', 'lavfi', '-i', `sine=${h}:r=48000:d=${secs}`]),
  '-map', '0:v', ...tones.flatMap((_, i) => ['-map', `${i + 1}:a`]), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '120', '-pix_fmt', 'yuv420p', '-c:a', 'aac'];
function video(file, secs, tones = [440]) { ff([...inputs(secs, tones), file]); return file; }
function segments(dir, secs, tones, codec) {
  fs.mkdirSync(dir, { recursive: true });
  // presne tak, ako ich zapisuje buffer (AV1 v MP4 kúskoch, ostatné v TS)
  if (codec === 'av1') return ff([...inputs(secs, tones).map(x => x === 'libx264' ? 'libaom-av1' : x === '-preset' ? '-cpu-used' : x === 'ultrafast' ? '8' : x), '-crf', '40', '-lag-in-frames', '0',
    ...require('../src/main/engine').segArgs('av1_nvenc'), path.join(dir, 'seg%06d.ts')]);
  ff([...inputs(secs, tones), '-f', 'segment', '-segment_time', '2', '-segment_time_delta', '0.05', '-segment_format', 'mpegts', path.join(dir, 'seg%06d.ts')]);
}
/* hlasitosť tónu (dB) v zvukovej stope */
function tone(file, track, hz) {
  const r = spawnSync(FF, ['-hide_banner', '-i', file, '-map', `0:a:${track}`, '-af', `bandpass=f=${hz}:width_type=h:w=20,bandpass=f=${hz}:width_type=h:w=20,volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
  return parseFloat((/max_volume: (-?[\d.]+)/.exec(r.stderr) || [])[1]);
}
module.exports = { FF, quiet, tmp, ff, video, segments, tone };
