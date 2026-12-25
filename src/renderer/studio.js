/* Advanced editor (LookAtThis).
   Načíta sa až pri prvom otvorení (Studio.load), takže appku nezaťažuje, kým ho nepoužiješ.

   Projekt = časová os s voľne umiestnenými položkami na stopách:
     lanes: video · text · zvukové stopy podľa klipov (Systém, Hra, Discord, Mikrofón…) · hudba
     items: { id, lane, kind: 'video'|'audio'|'text', start (s na osi), in/out (s v zdroji), speed, g (skupina = video + jeho zvuk) }
   Náhľad: <video> pre každý klip + <audio> pre každú stopu (synchronizované s hodinami editora), text na plátne.
   Export: main → project-export.js (ffmpeg), rovnaké výpočty výrezu a animácií ako náhľad.
   Projekt sa priebežne ukladá (localStorage), takže zatvorenie nič nezahodí. */
window.Studio = (function () {
  const { $, $$, esc, I, toast, fileUrl, menu } = UI;
  const FMT = {
    '16:9': { r: 16 / 9, sub: 'YouTube' },
    '9:16': { r: 9 / 16, sub: 'Shorts, TikTok, Reels' },
    '1:1': { r: 1, sub: 'Instagram, Discord' }
  };
  const AUDIO_C = ['#30d158', '#ffb340', '#bf5af2', '#64d2ff', '#ff375f', '#ffd60a', '#8e8e93', '#40c8e0'];
  const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
  /* obrázky (logo, meme, vodoznak): na osi sa správajú ako video položka bez zvuku a bez rýchlosti.
     „Zdroj“ má fiktívnu dĺžku a položka začína v jeho strede, takže sa dá ľubovoľne naťahovať na obe strany. */
  const IMG_RE = /\.(png|jpe?g|webp|bmp)$/i, IMG_D = 100000, IMG_IN = 50000;
  const isImg = pth => IMG_RE.test(String(pth || ''));
  const HEAD_W = 176;
  const LANE_H = { video: 62, text: 30, audio: 44 };
  const STYLES = {
    gamer: { l: 'Gamer', font: '"Arial Black", "Segoe UI Black", sans-serif', w: 900, color: '#ffffff', outline: true, box: false, glow: false, upper: true },
    clean: { l: 'Čistý', font: '"Inter Variable", "Segoe UI", system-ui, sans-serif', w: 700, color: '#ffffff', outline: false, box: false, glow: false, upper: false, shadow: true },
    caption: { l: 'Titulky', font: '"Inter Variable", "Segoe UI", system-ui, sans-serif', w: 700, color: '#ffffff', outline: false, box: true, glow: false, upper: false },
    meme: { l: 'Meme', font: 'Impact, "Arial Black", sans-serif', w: 400, color: '#ffffff', outline: true, box: false, glow: false, upper: true },
    neon: { l: 'Neón', font: '"Arial Black", "Segoe UI Black", sans-serif', w: 900, color: '#bf5af2', outline: false, box: false, glow: true, upper: true }
  };
  const COLORS = ['#ffffff', '#ffd60a', '#ff9f0a', '#ff453a', '#30d158', '#64d2ff', '#bf5af2', '#1d1d1f'];
  const ANIM_IN = [{ v: 'none', l: 'Žiadna' }, { v: 'fade', l: 'Objaví sa' }, { v: 'pop', l: 'Vyskočí' }, { v: 'slide', l: 'Zdola' }];
  const ANIM_OUT = [{ v: 'none', l: 'Žiadna' }, { v: 'fade', l: 'Zmizne' }];
  const IC = {
    ioIn: '<svg viewBox="0 0 16 16"><path d="M5 2.5v11M5 2.5h4M5 13.5h4M8 8h5.5M11 5.5 13.5 8 11 10.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    ioOut: '<svg viewBox="0 0 16 16"><path d="M11 2.5v11M11 2.5H7M11 13.5H7M8 8H2.5M5 5.5 2.5 8 5 10.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    tf: '<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 1.6"/><rect x="1.8" y="1.8" width="3.4" height="3.4" rx=".8" fill="currentColor"/><rect x="10.8" y="1.8" width="3.4" height="3.4" rx=".8" fill="currentColor"/><rect x="1.8" y="10.8" width="3.4" height="3.4" rx=".8" fill="currentColor"/><rect x="10.8" y="10.8" width="3.4" height="3.4" rx=".8" fill="currentColor"/></svg>',
    graph: '<svg viewBox="0 0 16 16"><path d="M2 13.5C5 13.5 5.5 2.5 8 2.5s3 11 6 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="2.6" r="1.6" fill="currentColor"/></svg>',
    fitv: '<svg viewBox="0 0 16 16"><path d="M8 1.8v12.4M5.5 4.3 8 1.8l2.5 2.5M5.5 11.7 8 14.2l2.5-2.5M2.5 8h11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chev: '<svg viewBox="0 0 16 16"><path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    loop: '<svg viewBox="0 0 16 16"><path d="M3 7.5V7a3 3 0 0 1 3-3h6.5M10.5 2l2 2-2 2M13 8.5V9a3 3 0 0 1-3 3H3.5M5.5 14l-2-2 2-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    x: '<svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    trAdd: '<svg viewBox="0 0 16 16"><path d="M8 4v8M4 8h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    trOn: '<svg viewBox="0 0 16 16"><path d="M3 3.5h4.5L5.5 8l2 4.5H3zM13 3.5H8.5L10.5 8l-2 4.5H13z" fill="currentColor"/></svg>',
    kf: '<svg viewBox="0 0 16 16"><path d="M8 2.2 13.8 8 8 13.8 2.2 8z" fill="currentColor"/></svg>',
    kfo: '<svg viewBox="0 0 16 16"><path d="M8 2.6 13.4 8 8 13.4 2.6 8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    kprev: '<svg viewBox="0 0 16 16"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    knext: '<svg viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    exp: '<svg viewBox="0 0 16 16"><path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 13.5h11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    undo: '<svg viewBox="0 0 20 20"><path d="M7 5 3.5 8.5 7 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 8.5h7.5a4.5 4.5 0 0 1 0 9H9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    redo: '<svg viewBox="0 0 20 20"><path d="M13 5l3.5 3.5L13 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 8.5H8.5a4.5 4.5 0 0 0 0 9H11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    sel: '<svg viewBox="0 0 16 16"><path d="M3 2l9 5-4 1.3L6.5 13z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    split: '<svg viewBox="0 0 16 16"><circle cx="4.5" cy="4.5" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="4.5" cy="11.5" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.2 5.6 13.5 12M6.2 10.4 13.5 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    del: '<svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    text: '<svg viewBox="0 0 16 16"><path d="M3 4V2.8h10V4M8 2.8v10.4M6 13.2h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    image: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="5.6" cy="6.4" r="1.2" fill="currentColor"/><path d="M2.8 11.6 6.4 8.4l2.4 2 2-1.8 2.6 2.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    music: '<svg viewBox="0 0 16 16"><path d="M6 12V3.5l7-1.5V10.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4.3" cy="12" r="1.8" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="11.3" cy="10.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
    magnet: '<svg viewBox="0 0 16 16"><path d="M3.5 2.5v5a4.5 4.5 0 0 0 9 0v-5M3.5 5h3M9.5 5h3M6.5 2.5v5a1.5 1.5 0 0 0 3 0v-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
    prev: '<svg viewBox="0 0 16 16"><path d="M11 3 6 8l5 5M4 3v10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 16 16"><path d="M5 3l5 5-5 5M12 3v10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    link: '<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    tFrame: '<svg viewBox="0 0 16 16"><rect x="2" y="3.2" width="12" height="9.6" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 9.8V6.2h3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    tSpeed: '<svg viewBox="0 0 16 16"><path d="M3.4 12.2a6 6 0 1 1 9.2 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M8 9l2.6-3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="9.2" r="1.3" fill="currentColor"/></svg>',
    tColor: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2.3a5.7 5.7 0 0 1 0 11.4z" fill="currentColor"/></svg>',
    tMove: '<svg viewBox="0 0 16 16"><path d="M2.6 12.4C4.6 5 9 9.6 12 4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2.2 2.4"/><path d="M12.4 1.6 15 4.2l-2.6 2.6-2.6-2.6z" fill="currentColor"/><circle cx="2.8" cy="12.6" r="1.6" fill="currentColor"/></svg>',
    tSound: '<svg viewBox="0 0 16 16"><path d="M2.5 6.2v3.6h2.3L8 12.6V3.4L4.8 6.2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10.4 6.1a2.7 2.7 0 0 1 0 3.8M12.3 4.2a5.4 5.4 0 0 1 0 7.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    tLanes: '<svg viewBox="0 0 16 16"><path d="M4 2.5v11M8 2.5v11M12 2.5v11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="4" cy="6" r="1.8" fill="currentColor"/><circle cx="8" cy="10" r="1.8" fill="currentColor"/><circle cx="12" cy="5" r="1.8" fill="currentColor"/></svg>',
    tPop: '<svg viewBox="0 0 16 16"><path d="M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4M3.7 3.7l1.6 1.6M10.7 10.7l1.6 1.6M12.3 3.7l-1.6 1.6M5.3 10.7l-1.6 1.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    copy: '<svg viewBox="0 0 20 20"><rect x="6.5" y="6.5" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M13.5 4.5v-.5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 4v7A1.5 1.5 0 0 0 5 12.5h.5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>'
  };

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const clamp01 = x => clamp(x, 0, 1);
  const uid = () => Math.random().toString(36).slice(2, 9);
  const clone = o => JSON.parse(JSON.stringify(o));
  const tc = s => { s = Math.max(0, s); const m = Math.floor(s / 60), r = s - m * 60; return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`; };
  const tShort = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'zvuk';
  const easeBack = p => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);

  /* ---------- text: rovnaké kreslenie pre náhľad aj export ---------- */
  const mctx = document.createElement('canvas').getContext('2d');
  function textLook(it) { return { ...(STYLES[it.style] || STYLES.gamer), ...(it.color ? { color: it.color } : {}) }; }
  function textMetrics(it, H) {
    const st = textLook(it), size = Math.max(8, (it.size || 0.08) * H);
    const txt = st.upper ? String(it.text || '').toUpperCase() : String(it.text || '');
    const lines = txt.split('\n');
    mctx.font = `${st.w} ${size}px ${st.font}`;
    const w = Math.max(...lines.map(l => mctx.measureText(l || ' ').width));
    const lh = size * 1.15;
    return { st, size, lines, w, h: lh * lines.length, lh, padX: size * 0.42, padY: size * 0.24 };
  }
  function drawText(g, it, cx, cy, H) {
    const M = textMetrics(it, H), st = M.st;
    g.save();
    if (st.box) {
      const bw = M.w + M.padX * 2, bh = M.h + M.padY * 2;
      g.fillStyle = 'rgba(0,0,0,.62)'; g.beginPath(); g.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, M.size * 0.28); g.fill();
    }
    g.font = `${st.w} ${M.size}px ${st.font}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    M.lines.forEach((ln, i) => {
      const y = cy - M.h / 2 + M.lh * (i + 0.5);
      if (st.shadow) { g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = M.size * 0.18; g.shadowOffsetY = M.size * 0.04; }
      if (st.outline) { g.lineWidth = Math.max(2, M.size * 0.14); g.strokeStyle = '#000'; g.strokeText(ln, cx, y); }
      if (st.glow) { g.shadowColor = st.color; g.shadowBlur = M.size * 0.35; g.fillStyle = st.color; g.fillText(ln, cx, y); }
      g.fillStyle = st.color; g.fillText(ln, cx, y);
      g.shadowBlur = 0; g.shadowOffsetY = 0;
    });
    g.restore();
    return M;
  }
  function animAt(it, time, H) {
    let op = 1, sc = 1, dy = 0;
    const ai = it.animIn || 'none';
    if (ai !== 'none') {
      op *= clamp01((time - it.start) / (ai === 'pop' ? 0.2 : 0.35));
      if (ai === 'pop') sc = 0.5 + 0.5 * easeBack(clamp01((time - it.start) / 0.35));
      if (ai === 'slide') dy = Math.pow(1 - clamp01((time - it.start) / 0.4), 3) * H * 0.05;
    }
    if (it.animOut === 'fade') op *= clamp01((it.end - time) / 0.3);
    return { op, sc, dy };
  }
  /* tesný PNG textu v rozlíšení exportu (stred = cx, cy) */
  function textPng(it0, W, H, k = 1) {
    // k = stála veľkosť z úprav v náhľade: text sa vykreslí rovno väčší (ostrý), nie zväčšením hotového obrázka
    const it = k === 1 ? it0 : { ...it0, size: (it0.size || 0.08) * k };
    const M = textMetrics(it, H), st = M.st;
    const extra = (st.glow ? M.size * 0.6 : 0) + (st.outline ? M.size * 0.14 : 0) + (st.shadow ? M.size * 0.3 : 0) + 4;
    const bw = (st.box ? M.w + M.padX * 2 : M.w) + extra * 2, bh = (st.box ? M.h + M.padY * 2 : M.h) + extra * 2;
    const c = document.createElement('canvas'); c.width = Math.ceil(bw / 2) * 2; c.height = Math.ceil(bh / 2) * 2;
    drawText(c.getContext('2d'), it, c.width / 2, c.height / 2, H);
    return { png: c.toDataURL('image/png'), cx: (it.x ?? 0.5) * W, cy: (it.y ?? 0.8) * H };
  }

  /* ---------- načítanie modulu ---------- */
  let editorOpen = false;
  /* Web Audio pre náhľad: hlasitosť nad 100 % (prvok <audio> sám vie najviac 100 %).
     Najprv sa raz overí, že zvuk cez Web Audio naozaj prechádza (pri zákaze prístupu k súborom by bol tichý);
     kým to nie je potvrdené, alebo keď to nejde, hrá náhľad po starom (najviac 100 %). */
  let WA = null;
  const wa = () => WA || (WA = (() => { try { return { ctx: new AudioContext(), ok: null, testing: false, fails: 0 }; } catch (e) { return { ctx: null, ok: false, testing: false, fails: 0 }; } })());
  function waGain(a) {
    const w = wa(); if (!w.ctx || w.ok !== true) return null;
    if (a._wag === undefined) { try { const n = w.ctx.createMediaElementSource(a), g = w.ctx.createGain(); n.connect(g); g.connect(w.ctx.destination); a._wag = g; } catch (e) { a._wag = null; } }
    if (a._wag && w.ctx.state === 'suspended') w.ctx.resume().catch(() => { });
    return a._wag || null;
  }
  /* skúška na hlasnom mieste stopy: skúšobný prvok hrá do analyzátora (von nejde nič); nuly = Web Audio je tu nepoužiteľné */
  function waProbe(url, pos) {
    const w = wa(); if (!w.ctx || w.ok != null || w.testing) return;
    w.testing = true;
    const te = new Audio(url); te.preload = 'auto';
    let n, iv = 0, tries = 0, heard = 0;
    const fin = ok => {
      clearInterval(iv); try { te.pause(); te.removeAttribute('src'); te.load(); if (n) n.disconnect(); } catch (e) { }
      w.testing = false;
      if (ok === true) w.ok = true; else if (ok === false && ++w.fails >= 3) w.ok = false;
      if (w.ok != null) try { api.log('info', 'advanced editor: zvuk náhľadu ' + (w.ok ? 'cez Web Audio (hlasitosť nad 100 % počuť)' : 'po starom, Web Audio tu neprechádza (najviac 100 %)')); } catch (e) { }
    };
    try {
      n = w.ctx.createMediaElementSource(te);
      const an = w.ctx.createAnalyser(), g0 = w.ctx.createGain(), buf = new Float32Array(2048);
      an.fftSize = 2048; g0.gain.value = 0; n.connect(an); an.connect(g0); g0.connect(w.ctx.destination);
      if (w.ctx.state === 'suspended') w.ctx.resume().catch(() => { });
      te.currentTime = pos; te.play().catch(() => { });
      iv = setInterval(() => {
        tries++;
        if (!te.paused && te.currentTime > pos + 0.05) {
          an.getFloatTimeDomainData(buf); heard++;
          if (buf.some(v => Math.abs(v) > 1e-4)) fin(true); else if (heard >= 7) fin(false);
        } else if (tries > 40) fin(null);
      }, 100);
    } catch (e) { fin(false); }
  }
  let clipboard = null; // skopírované položky (Ctrl+C); prežije zavretie editora, takže sa dá vkladať aj do iného projektu

  /* input: { clips: [klip z knižnice], segs?, overlays?, mixer?, aspect?, t? } z jednoduchého editora alebo knižnice;
     opts: { projectId (otvoriť/pridať do existujúceho, inak nový projekt), library: () => klipy, fromRect, fromImage, onClose } */
  async function open(input = {}, opts = {}) {
    if (editorOpen) return;
    editorOpen = true;
    let tfOn = false; try { tfOn = localStorage.getItem('studio.tf') === '1'; } catch (e) { }
    const lib = opts.library || (() => []);
    let P = { v: 1, name: 'Montáž', fmt: '16:9', fps: 60, lanes: [], items: [], sources: {} };
    const src = new Map();   // path → zdroj (metadáta + prehrávače)
    let kfSel = null; // vybraný keyframe { id, t }
    let inspIt = null; // položka, ktorú ukazuje inšpektor
    let ge = null;    // otvorený graf { it, k, sel: Set<keyframe>, vr: [min, max], drag }
    let trSel = null; // vybraný prechod = id klipu B
    let sel = new Set(), tab = 'klip', snapOn = true, t = 0, playing = false, raf = 0, clock0 = 0, t0 = 0;
    let pps = 40, W = 1920, H = 1080, exporting = false, closed = false;
    const undo = [], redo = [];

    /* ---------- DOM ---------- */
    const root = document.createElement('div');
    root.className = 'st-wrap';
    root.innerHTML = `
      <div class="st" id="stRoot" role="dialog" aria-label="Advanced editor">
        <header class="st-top">
          <button class="btn st-back" id="stClose" title="Zavrieť (projekt ostane uložený)">${IC.back}<span>Späť</span></button>
          <span class="st-brand">Advanced editor</span>
          <div class="st-hist">
            <button class="st-ico" id="stUndo" title="Späť (Ctrl+Z)" aria-label="Späť">${IC.undo}</button>
            <button class="st-ico" id="stRedo" title="Znova (Ctrl+Y)" aria-label="Znova">${IC.redo}</button>
          </div>
          <input class="st-name" id="stName" spellcheck="false" aria-label="Názov projektu">
          <div class="seg st-fmt" id="stFmt" role="group" aria-label="Formát videa">${Object.keys(FMT).map(f => `<button type="button" data-v="${f}" title="${FMT[f].sub}">${f}</button>`).join('')}</div>
          <button class="btn primary" id="stExport">${IC.exp}<span>Exportovať</span></button>
          <div class="st-win">
            <button class="st-ico" id="stMin" aria-label="Minimalizovať" title="Minimalizovať"><svg viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" stroke-width="1"/></svg></button>
            <button class="st-ico" id="stMax" aria-label="Maximalizovať" title="Maximalizovať"><svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1"/></svg></button>
          </div>
        </header>
        <div class="st-mid">
          <aside class="st-left">
            <div class="seg st-ltabs" id="stLTabs" role="tablist"><button type="button" data-v="media" class="on">Médiá</button><button type="button" data-v="text">Text</button><button type="button" data-v="fx">Efekty</button></div>
            <div class="st-lpane" id="stMedia"></div>
            <div class="st-lpane" id="stTextLib" hidden></div>
            <div class="st-lpane" id="stFx" hidden></div>
          </aside>
          <div class="st-split v" data-s="mw" title="Ťahaj pre zmenu šírky (dvojklik = pôvodná)"></div>
          <div class="st-split v r" data-s="iw" title="Ťahaj pre zmenu šírky (dvojklik = pôvodná)"></div>
          <section class="st-stage" id="stStage">
            <div class="st-view" id="stView">
            <div class="st-frame" id="stFrame">
              <div class="st-vids" id="stVids"></div>
              <div class="st-black" id="stBlack"></div>
              <canvas class="st-txt" id="stTxt"></canvas>
              <div class="st-empty" id="stEmpty">Pretiahni sem klip z ľavého panela<br><small>alebo daj „+“ pri klipe</small></div>
              <div class="st-prep" id="stPrep" hidden><div class="st-prep-stack"><i></i><i></i><i></i></div><b>Pripravujem projekt</b><small id="stPrepN"></small><span class="st-prep-bar"><i></i></span></div>
              <div class="st-tfo" id="stTfo" hidden><div class="st-tfb" id="stTfb"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i><b data-h="rot"></b></div></div>
            </div>
            <button type="button" class="st-vz" id="stVz" hidden title="Priblíženie náhľadu (len pre teba, do videa sa nezapíše). Klik = celý obraz.">100 %</button>
            </div>
            <div class="st-trans">
              <span class="st-time"><span class="st-tc" id="stTime">00:00.00</span></span>
              <button class="st-ico" id="stPrev" aria-label="Na začiatok" title="Na začiatok (Home)">${IC.prev}</button>
              <button class="st-ico" id="stFb" aria-label="O snímku späť" title="O snímku späť (←)">${IC.kprev}</button>
              <button class="st-play" id="stPlay" aria-label="Prehrať (medzerník)">${I.play}</button>
              <button class="st-ico" id="stFf" aria-label="O snímku dopredu" title="O snímku dopredu (→)">${IC.knext}</button>
              <button class="st-ico" id="stNext" aria-label="Na koniec" title="Na koniec (End)">${IC.next}</button>
              <span class="st-tc dim" id="stDur">00:00.00</span>
              <span class="st-kctl" id="stKctl" hidden>
                <button type="button" class="st-ico sm" id="stKp" aria-label="Predošlý keyframe" title="Predošlý keyframe ([)">${IC.kprev}</button>
                <button type="button" class="st-kbtn" id="stKey" aria-label="Keyframe">${IC.kfo}<span id="stKlbl">Animovať</span></button>
                <button type="button" class="st-ico sm" id="stKn" aria-label="Ďalší keyframe" title="Ďalší keyframe (])">${IC.knext}</button>
              </span>
              ${UI.volCtl()}
              <button class="st-ico" id="stFs" aria-label="Celá obrazovka (F)" title="Prehrať na celú obrazovku (F)"><svg viewBox="0 0 16 16"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
              <span class="st-zc" title="Priblíženie náhľadu (len pre teba, do videa sa nezapíše) · Ctrl + koliesko"><button type="button" class="st-ico" id="stZo" aria-label="Oddialiť náhľad">−</button><button type="button" class="st-zv" id="stZv" title="Celý obraz">100 %</button><button type="button" class="st-ico" id="stZi" aria-label="Priblížiť náhľad">+</button></span>
              <button class="st-hq st-tfbtn${tfOn ? ' on' : ''}" id="stTf" title="Úpravy v náhľade (V): posun, veľkosť a otočenie priamo v obraze">${IC.tf}</button>
              <button class="st-hq${UI.previewFull() ? ' on' : ''}" id="stHq" title="Náhľad v plnej kvalite (inak rýchla kópia v 720p). Export je vždy v plnej kvalite.">HD</button>
            </div>
            <div class="st-fprog" id="stFprog"><i id="stFfill"></i></div>
            <div class="st-pv" id="stPv" hidden></div>
          </section>
          <aside class="st-insp" id="stInsp"></aside>
        </div>
        <div class="st-tlbar">
          <div class="st-split h" data-s="th" title="Ťahaj pre zmenu výšky časovej osi (dvojklik = pôvodná)"></div>
          <button class="st-tool" id="stSplit" title="Rozdeliť na prehrávacej hlave (S)">${IC.split}<span>Rozdeliť</span><kbd>S</kbd></button>
          <button class="st-tool" id="stDel" title="Odstrániť vybrané (Delete, Shift+Delete zavrie medzeru)">${IC.del}<span>Odstrániť</span></button>
          <button class="st-tool" id="stAddMusic" title="Pridať hudbu zo súboru">${IC.music}<span>Hudba</span></button>
          <button class="st-tool" id="stAddImg" title="Pridať obrázok, logo alebo meme (PNG, JPG, WebP) na vrstvu nad videom">${IC.image}<span>Obrázok</span></button>
          <span class="st-sep"></span>
          <button class="st-tool" id="stIn" title="Začiatok úseku na prehrávacej hlave (I) · Shift+I = skok naň">${IC.ioIn}<span>In</span><kbd>I</kbd></button>
          <button class="st-tool" id="stOut" title="Koniec úseku na prehrávacej hlave (O) · Shift+O = skok naň">${IC.ioOut}<span>Out</span><kbd>O</kbd></button>
          <span class="st-iochip" id="stIOchip" hidden><span id="stIOlen"></span><button type="button" id="stIOadd" title="Uložiť úsek do zoznamu (P) · všetky sa dajú vyexportovať naraz" aria-label="Uložiť úsek">${IC.trAdd}</button><button type="button" id="stIOloop" title="Prehrať úsek dokola (Shift+medzerník)" aria-label="Prehrať úsek dokola">${IC.loop}</button><button type="button" id="stIOx" title="Zrušiť In/Out (Alt+X)" aria-label="Zrušiť In a Out">${IC.x}</button></span>
          <button type="button" class="st-rgchip" id="stRgchip" hidden title="Uložené úseky · každý sa exportuje ako samostatné video"></button>
          <span class="grow"></span>
          <span class="st-load" id="stLoad" hidden></span>
          <span class="st-hint" id="stHint"></span>
          <button class="st-ico st-keysb" id="stKeys" title="Klávesové skratky (?)" aria-label="Klávesové skratky">?</button>
          <button class="st-tool${snapOn ? ' on' : ''}" id="stSnap" title="Prichytávanie (N)">${IC.magnet}<span>Prichytávanie</span></button>
          <input type="range" id="stZoom" min="0" max="100" step="any" value="30" aria-label="Priblíženie časovej osi" title="Priblíženie (Ctrl + koliesko)">
        </div>
        <div class="st-tl" id="stTl">
          <div class="st-heads" id="stHeads"></div>
          <div class="st-scroll" id="stScroll">
            <div class="st-canvas" id="stCanvas">
              <div class="st-ruler" id="stRuler"><div class="st-ticks" id="stTicks"></div></div>
              <div class="st-lanes" id="stLanes"></div>
              <div class="st-iodim" id="stIOdim" hidden><i class="l"></i><i class="r"></i></div>
              <div class="st-snap" id="stSnapLine" hidden></div>
              <div class="st-drop" id="stDrop" hidden></div>
              <div class="st-head" id="stHead"><i></i></div>
            </div>
          </div>
          <div class="st-hbar" id="stHbar"><i></i></div>
          <div class="st-ge" id="stGe" hidden></div>
        </div>
        <div class="st-layer" id="stLayer" hidden></div>
      </div>`;
    document.body.appendChild(root);
    document.body.classList.add('st-open'); // ťahacia lišta okna pod editorom inak zhltne kliky (Electron app-region)
    const q = s => root.querySelector(s);
    const frame = q('#stFrame'), vids = q('#stVids'), txtCv = q('#stTxt'), stage = q('#stStage');
    const headEl = q('#stHead'), timeEl = q('#stTime'), fsFill = q('#stFfill');
    /* výplň posuvníka podľa hodnoty (predtým bola napevno v polovici) */
    function fillRange(r) { if (!r) return; const mn = Number(r.min || 0), mx = Number(r.max || 100), v = Number(r.value); r.style.setProperty('--f', String(clamp((v - mn) / ((mx - mn) || 1), 0, 1))); }
    const fillAll = el => $$('input[type=range]', el).forEach(fillRange);
    root.addEventListener('input', e => { if (e.target.matches && e.target.matches('input[type=range]')) fillRange(e.target); }, true);
    const scroll = q('#stScroll'), canvas = q('#stCanvas'), lanesEl = q('#stLanes'), heads = q('#stHeads'), ruler = q('#stRuler'), ticks = q('#stTicks');

    /* ---------- projekt: stopy ---------- */
    const lane = id => P.lanes.find(l => l.id === id);
    function baseLanes() {
      if (!lane('v')) P.lanes.unshift({ id: 'v', kind: 'video', name: 'Video' });
      if (!lane('t')) P.lanes.splice(1, 0, { id: 't', kind: 'text', name: 'Text' });
      normalizeLanes();
    }
    const laneFor = (title, grp = 'v') => lane('a:' + norm(title) + (grp !== 'v' ? '@' + grp : ''));
    /* zvuková stopa klipu: patrí do zvukovej skupiny svojej video stopy (grp = id video stopy) */
    function audioLaneFor(title, music, grp = 'v') {
      const id = music ? 'music' : 'a:' + norm(title) + (grp !== 'v' ? '@' + grp : '');
      let l = lane(id);
      if (!l) {
        // farba podľa názvu stopy (Hra má všade rovnakú farbu)
        const same = P.lanes.find(x => x.kind === 'audio' && !x.music && x.grp && x.name === title);
        const n = P.lanes.filter(x => x.kind === 'audio' && !x.music && x.grp === 'v').length;
        l = { id, kind: 'audio', name: music ? 'Hudba' : title, vol: music ? 0.5 : 1, mute: false, solo: false, music: !!music, c: music ? '#ff9f0a' : same ? same.c : AUDIO_C[n % AUDIO_C.length] };
        if (!music) l.grp = grp;
        // skupina drží pokope; skupiny pod sebou v poradí video stôp (hlavná prvá), vlastné stopy a hudba dole
        const last = P.lanes.map(x => x.grp).lastIndexOf(grp);
        if (!music && last >= 0) P.lanes.splice(last + 1, 0, l);
        else {
          const mi = P.lanes.findIndex(x => x.music || (x.kind === 'audio' && !x.grp && !music));
          if (music || mi < 0) P.lanes.push(l); else P.lanes.splice(mi, 0, l);
        }
      }
      return l;
    }
    /* staršie projekty: stopy klipov patria do skupiny hlavného videa */
    function normalizeLanes() {
      for (const l of P.lanes) if (l.kind === 'audio' && !l.music && !l.custom && !l.grp) l.grp = 'v';
      for (const l of P.lanes) if (l.grp && l.grp !== 'v' && !lane(l.grp)) delete l.grp; // video stopa zmizla
      P.aopen = P.aopen || {};
    }
    // hlavná skupina „Zvuk“, vrstvy „Zvuk 2“, „Zvuk 3“… (číslo = číslo video vrstvy; celý názov v popise)
    const grpName = g => g === 'v' ? 'Zvuk' : `Zvuk ${layerOf(g) + 1}`;
    const laneLabel = l => l.grp && l.grp !== 'v' ? `${l.name} · ${(lane(l.grp) || {}).name || ''}` : l.name;
    /* riadky časovej osi: stopy, zvukové skupiny zbalené do jedného riadku (rozbalené = hlavička + jej stopy) */
    function rows() {
      const out = [], seen = new Set();
      for (const l of P.lanes) {
        if (l.kind === 'audio' && l.grp) {
          if (seen.has(l.grp)) continue;
          seen.add(l.grp);
          const ls = P.lanes.filter(x => x.kind === 'audio' && x.grp === l.grp);
          const open = !!(P.aopen && P.aopen[l.grp]);
          out.push({ grp: l.grp, lanes: ls, open });
          if (open) for (const x of ls) out.push({ lane: x, sub: true });
        } else out.push({ lane: l });
      }
      return out;
    }
    /* bloky zbalenej skupiny: stopy jedného klipu (rovnaká skupina g a rovnaký úsek) = jeden blok */
    function blocks(g) {
      const ids = new Set(P.lanes.filter(x => x.grp === g).map(x => x.id)), map = new Map();
      for (const it of P.items) {
        if (!ids.has(it.lane)) continue;
        const k = (it.g || it.id) + '|' + it.start.toFixed(2) + '|' + end(it).toFixed(2);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(it);
      }
      return [...map.values()].map(items => ({ items, start: Math.min(...items.map(i => i.start)), end: Math.max(...items.map(end)) })).sort((a, b) => a.start - b.start);
    }
    /* riadky stôp (hlavička + stopa), ktoré sa vysúvajú/zasúvajú */
    const rowEls = ids => [...ids].flatMap(id => [heads.querySelector(`.st-lh[data-lane="${CSS.escape(id)}"]`), lanesEl.querySelector(`.st-lane[data-lane="${CSS.escape(id)}"]`)]).filter(Boolean);
    const calm = () => !document.hasFocus() || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
    function unfoldRows(ids) { if (calm()) return; for (const n of rowEls(ids)) { n.classList.remove('fold'); n.classList.add('unfold'); n.addEventListener('animationend', () => n.classList.remove('unfold'), { once: true }); } }
    function foldRows(ids, then) {
      const ns = rowEls(ids);
      if (!ns.length || calm()) { then(); return; }
      for (const n of ns) n.classList.add('fold');
      setTimeout(then, 230);
    }
    /* rozbalenie zvukovej skupiny: stopy sa plynulo vyrolujú, pri zbalení zarolujú späť */
    let folding = false;
    function toggleGroup(g) {
      if (folding) return;
      P.aopen = P.aopen || {};
      const ids = P.lanes.filter(x => x.grp === g).map(x => x.id);
      if (!P.aopen[g]) { P.aopen[g] = true; persist(); renderTimeline(); unfoldRows(ids); return; }
      const hd = heads.querySelector(`.st-lh.grp[data-grp="${CSS.escape(g)}"]`); if (hd) hd.classList.remove('open'); // šípka sa otočí hneď
      folding = true;
      foldRows(ids, () => { folding = false; P.aopen[g] = false; persist(); renderTimeline(); });
    }
    /* ---------- viac stôp ----------
       Video: hlavná stopa „v“ (magnetická, klipy idú za sebou) + vrstvy nad ňou (voľné umiestnenie, kreslia sa navrch).
       Zvuk: stopy podľa stôp klipu, hudba a vlastné stopy. Vrstva 0 = hlavná, čím vyššie v zozname, tým vyššia vrstva. */
    const vLanes = () => P.lanes.filter(l => l.kind === 'video');
    const videoItems = () => P.items.filter(i => i.kind === 'video');
    const tLanes = () => P.lanes.filter(l => l.kind === 'text');
    /* texty v poradí kreslenia: spodná textová stopa prvá, vrchná navrchu (ako video vrstvy) */
    const textItems = () => { const ord = tLanes().map(l => l.id).reverse(); return P.items.filter(i => i.kind === 'text').sort((a, b) => ord.indexOf(a.lane) - ord.indexOf(b.lane) || a.start - b.start); };
    function layerOf(id) { const vl = vLanes(), i = vl.findIndex(l => l.id === id); return i < 0 ? 0 : vl.length - 1 - i; }
    /* nová prázdna stopa: video navrch (nad všetky video stopy), text nad ostatné texty, zvuk nad hudbu */
    function addLane(kind) {
      let l;
      if (kind === 'text') {
        l = { id: 't' + uid(), kind: 'text', name: `Text ${tLanes().length + 1}`, custom: true };
        P.lanes.splice(Math.max(0, P.lanes.findIndex(x => x.kind === 'text')), 0, l);
      } else if (kind === 'video') {
        const n = vLanes().length + 1;
        l = { id: 'v' + uid(), kind: 'video', name: `Video ${n}`, custom: true };
        P.lanes.splice(Math.max(0, P.lanes.findIndex(x => x.kind === 'video')), 0, l);
      } else {
        const n = P.lanes.filter(x => x.kind === 'audio' && x.custom && !/~\d+$/.test(x.id)).length + 1;
        const k = P.lanes.filter(x => x.kind === 'audio').length;
        l = { id: 'a:x' + uid(), kind: 'audio', name: `Zvuk ${n}`, vol: 1, mute: false, solo: false, c: AUDIO_C[k % AUDIO_C.length], custom: true };
        const mi = P.lanes.findIndex(x => x.music);
        if (mi < 0) P.lanes.push(l); else P.lanes.splice(mi, 0, l);
      }
      commit(); renderTimeline(); unfoldRows([l.id]);
      hint(kind === 'video' ? `${l.name}: vrstva nad videom · pretiahni sem klip` : kind === 'text' ? `${l.name}: ďalší text v tom istom čase · pretiahni sem text alebo stlač T` : `${l.name}: pretiahni sem zvuk alebo hudbu`);
      return l;
    }
    function removeLane(id) {
      const l = lane(id); if (!l || id === 'v' || id === 't') return;
      if (itemsOn(id).length) { hint('Na stope sú klipy, najprv ich presuň alebo zmaž'); return; }
      if (l.kind === 'video' && P.lanes.some(x => x.grp === id && itemsOn(x.id).length)) { hint('Zvuk z tejto vrstvy je ešte na osi, najprv ho presuň alebo zmaž'); return; }
      foldRows([id], () => { P.lanes = P.lanes.filter(x => x.id !== id && x.grp !== id); commit(); renderTimeline(); hint(`Stopa ${l.name} odstránená`); });
    }
    function renameLane(id) {
      const h = heads.querySelector(`.st-lh[data-lane="${CSS.escape(id)}"] span`), l = lane(id); if (!h || !l) return;
      const inp = document.createElement('input');
      inp.className = 'st-lname'; inp.value = l.name; inp.spellcheck = false;
      h.replaceWith(inp); inp.focus(); inp.select();
      let done = false;
      const fin = ok => { if (done) return; done = true; const v = inp.value.trim().slice(0, 40); if (ok && v && v !== l.name) { l.name = v; commit(); } renderTimeline(); };
      inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
      inp.addEventListener('blur', () => fin(true));
    }
    /* najbližší voľný začiatok na voľnej stope pre úsek dĺžky L (pri `at` alebo hneď za prekážkou) */
    function freeStart(id, at, L, skip) {
      const os = itemsOn(id).filter(o => !skip || !skip.has(o));
      const ok = s0 => s0 >= -1e-6 && !os.some(o => o.start < s0 + L - 1e-3 && end(o) > s0 + 1e-3);
      if (ok(at)) return at;
      const c = [];
      for (const o of os) c.push(end(o), o.start - L);
      return c.filter(ok).sort((x, y) => Math.abs(x - at) - Math.abs(y - at))[0] ?? Math.max(at, ...os.map(end));
    }
    /* ktoré stopy z klipu použiť: Mix vynecháme, keď sú aj samostatné stopy (inak by bol zvuk dvakrát) */
    function usableTracks(s) {
      const tr = s.tracks || [];
      const only = tr.filter(x => !(/^mix/i.test(x.title || '') && tr.length > 1));
      return only.map(x => ({ ...x, title: tr.length === 1 && /^stopa/i.test(x.title || '') ? 'Zvuk' : x.title }));
    }

    /* ---------- čas ---------- */
    const sp = it => it.speed || 1;
    /* ---------- speed ramp: rýchlosť sa mení v čase (keyframy „speed“) ----------
       Zvuk prepojený s videom preberá krivku videa. Z krivky sa spočíta tabuľka: čas na osi → čas zdroja. */
    const rampSrc = it => it.kind === 'audio' && it.g ? (P.items.find(x => x.g === it.g && x.kind === 'video') || it) : it;
    const ramped = it => it.kind !== 'text' && KF.animated(rampSrc(it), 'speed');
    /* klip je niekde spomalený (pod 1×) → dá sa dopočítať medzisnímky */
    const slowed = it => ramped(it) ? rampSrc(it).kf.speed.some(k => k.v < 0.99) : sp(it) < 0.99;
    function spAt(it, T) { const r = rampSrc(it); return clamp(KF.at(r, 'speed', T + (it.start - r.start)), 0.1, 4); }
    const RT = 1 / 120, rampCache = new WeakMap();
    function rampTable(it) {
      const r = rampSrc(it), sig = JSON.stringify(r.kf && r.kf.speed) + '|' + (r.speed || 1) + '|' + it.in + '|' + it.out + '|' + (it.start - r.start);
      let c = rampCache.get(it); if (c && c.sig === sig) return c;
      const max = it.out - it.in, S = [0];
      let acc = 0, L = 0;
      for (let k = 0; k < 432000; k++) { // max 1 h
        const v = spAt(it, (k + 0.5) * RT), next = acc + v * RT;
        if (next >= max) { L = k * RT + (max - acc) / v; S.push(max); break; }
        acc = next; S.push(acc);
      }
      c = { sig, S, L: L || S.length * RT }; rampCache.set(it, c); return c;
    }
    /* čas zdroja pre čas T od začiatku položky (pri ramp z tabuľky, inak lineárne) */
    function srcPos(it, T) {
      if (!ramped(it)) return it.in + T * sp(it);
      const tb = rampTable(it), x = clamp(T, 0, tb.L) / RT, i = Math.floor(x), f = x - i;
      const a = tb.S[Math.min(i, tb.S.length - 1)], b = tb.S[Math.min(i + 1, tb.S.length - 1)];
      return it.in + a + (b - a) * f;
    }
    const len = it => it.kind === 'text' ? it.end - it.start : ramped(it) ? rampTable(it).L : (it.out - it.in) / sp(it);
    /* zdroj aj mimo položky (predĺženie pri prechode): okrajovou rýchlosťou, orezané na dĺžku zdroja */
    function srcAtRender(it, t) {
      const T = t - it.start, L = len(it), s = src.get(it.src), D = (s && s.duration) || it.out;
      if (T < 0) return Math.max(0, it.in + T * spAt(it, 0));
      if (T > L) return Math.min(D - 0.02, it.out + (T - L) * spAt(it, L));
      return srcPos(it, T);
    }
    const end = it => it.start + len(it);
    /* dĺžka roztmievania / stmievania (w = 'In' | 'Out'): nastavená, inak ako doteraz (max 0,5 s, najviac tretina položky) */
    const fadeD = (it, w) => { const L = len(it); const d = it['fade' + w + 'D']; return d > 0 ? Math.min(d, L / 2) : Math.min(0.5, L / 3); };
    const duration = () => Math.max(0, ...P.items.map(end));
    const itemsOn = id => P.items.filter(it => it.lane === id).sort((a, b) => a.start - b.start);
    const fitMode = it => it.fit || (P.fmt === '16:9' ? 'fit' : 'cover');
    function outSize() {
      const v = P.items.find(i => i.kind === 'video' && !isImg(i.src)), s = v && src.get(v.src); // veľkosť projektu určuje video, nie obrázok
      const sh = (s && s.height) || 1080;
      if (P.fmt === '16:9') { const h = sh >= 1440 ? 1440 : 1080; return [Math.round(h * 16 / 9 / 2) * 2, h]; }
      if (P.fmt === '9:16') return [1080, 1920];
      return [1080, 1080];
    }

    /* ---------- zdroje ----------
       known: všetky zdroje projektu (aj tie, čo sa ešte načítavajú alebo chýbajú na disku) — z neho sa ukladá projekt,
       takže uloženie počas načítavania už nič nezahodí. offline: súbory, ktoré sa nepodarilo otvoriť (položky ostanú). */
    let prefetch = null;
    const trkPre = new Map(); // path → rozbehnuté extractTracks (z prefetchu pri otváraní projektu)
    const known = new Map(), offline = new Set();
    const baseName = p => String(p || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const srcName = p => (src.get(p) || known.get(p) || {}).name || baseName(p);
    /* najviac n naraz (ffmpeg v hlavnom procese) */
    function limiter(n) {
      let active = 0; const wait = [];
      const next = () => { if (active >= n || !wait.length) return; active++; const [fn, res, rej] = wait.shift(); fn().then(res, rej).finally(() => { active--; next(); }); };
      return fn => new Promise((res, rej) => { wait.push([fn, res, rej]); next(); });
    }
    const trkLimit = limiter(3);
    let lvT = 0;
    function loadSource(meta, music) {
      const ex = src.get(meta.path);
      if (ex) return ex.loadP || Promise.resolve(ex);
      const pr = loadSourceNow(meta, music);
      const s0 = src.get(meta.path); if (s0) s0.loadP = pr;
      pr.then(x => { if (x) delete x.loadP; }, () => { });
      return pr;
    }
    async function loadSourceNow(meta, music) {
      if (src.has(meta.path)) return src.get(meta.path);
      known.set(meta.path, { ...(known.get(meta.path) || {}), path: meta.path, name: meta.name || (known.get(meta.path) || {}).name || baseName(meta.path), music: !!music });
      offline.delete(meta.path);
      const s = { path: meta.path, name: meta.name || meta.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), duration: meta.duration || 0, width: meta.width || 0, height: meta.height || 0, fps: meta.fps || 60, tracks: [], levels: [], music: !!music, audio: new Map(), audioX: new Map(), thumbs: [], ready: false };
      src.set(meta.path, s);
      if (isImg(meta.path)) return loadImageNow(s);
      try {
        const r = await (trkPre.get(meta.path) || trkLimit(() => api.action('extractTracks', { path: meta.path, fast: true })));
        trkPre.delete(meta.path);
        known.get(meta.path).duration = r.duration || s.duration;
        s.duration = r.duration || s.duration; s.width = r.width || s.width; s.height = r.height || s.height; s.fps = r.fps || s.fps;
        s.tracks = r.tracks || [];
        const toLv = list => s.tracks.map((tr, k) => { const x = list.find(y => y.i === tr.i) || list[k] || tr; try { return x.levels ? Uint8Array.from(atob(x.levels), c => c.charCodeAt(0)) : null; } catch (e) { return null; } });
        s.levels = toLv(s.tracks);
        // priebeh zvuku sa dopočíta na pozadí (pri dlhých nahrávkach to bolo niekoľko sekúnd čakania navyše)
        if (r.levelsPending) api.action('trackLevels', { path: meta.path }).then(tl => {
          if (closed || !tl || !tl.length) return;
          s.levels = toLv(tl);
          clearTimeout(lvT); lvT = setTimeout(() => { if (!closed) renderTimeline(); }, 150);
        }).catch(() => { });
      } catch (e) {
        trkPre.delete(meta.path);
        if (!music) { src.delete(meta.path); offline.add(meta.path); throw e; }
        // hudba v kontajneri, ktorý sa nedá skopírovať do m4a (napr. wav) → prehráme pôvodný súbor
        try { const pr = await api.action('probe', { path: meta.path }); s.duration = pr.duration || 0; } catch (x) { }
        s.tracks = [{ i: 0, title: 'Hudba', file: meta.path }];
      }
      if (closed) return s; // editor sa medzitým zavrel: nevyrábaj nové prehrávače (zvuk by hral na pozadí)
      if (music) s.tracks = s.tracks.slice(0, 1).map(x => ({ ...x, title: 'Hudba' }));
      if (!music) {
        const v = document.createElement('video');
        v.preload = 'auto'; v.muted = true; v.playsInline = true; v.src = fileUrl(s.path);
        v.addEventListener('loadedmetadata', () => { if (!s.width) { s.width = v.videoWidth; s.height = v.videoHeight; } if (!s.duration) s.duration = v.duration; }, { once: true });
        vids.appendChild(v); s.video = v;
        // náhľadová kópia (720p, kľúčová snímka každých 0,25 s, kóduje grafika): okamžité skoky a nízka záťaž;
        // náhľady na časovej osi sa robia z nej (rýchlejšie)
        // pás náhľadov z minula je hneď; nový sa robí až z proxy (rýchlejšie skoky)
        const px = UI.useProxy(v, s.path);
        // miniatúry vyrobí ffmpeg naraz len z kľúčových snímok; skákanie prehrávačom je záloha
        loadThumbStrip(s).then(ok => ok || api.action('thumbStripMake', { path: s.path, duration: s.duration }).then(() => loadThumbStrip(s)).catch(() => false)).then(ok => { if (!ok && !closed) px.then(() => makeThumbs(s)).catch(() => makeThumbs(s)); });
        askScrub();
      }
      for (const tr of s.tracks) { const a = new Audio(fileUrl(tr.file)); a.preload = 'auto'; s.audio.set(tr.i, a); }
      s.ready = true;
      return s;
    }
    async function loadImageNow(s) {
      s.image = true; s.duration = IMG_D; s.imgs = [];
      Object.assign(known.get(s.path), { duration: IMG_D, image: true });
      const im = new Image(); im.decoding = 'async'; im.draggable = false; im.alt = ''; im.src = fileUrl(s.path);
      try { await im.decode(); } catch (e) { src.delete(s.path); offline.add(s.path); throw new Error('Obrázok sa nedá otvoriť'); }
      s.width = im.naturalWidth || 1; s.height = im.naturalHeight || 1;
      if (closed) return s;
      im.style.visibility = 'hidden'; vids.appendChild(im); s.imgs.push(im);
      // náhľad na časovej osi: ten istý obrázok vedľa seba
      const th = 54, tw = Math.max(8, Math.round(th * s.width / s.height)), c = document.createElement('canvas');
      c.width = tw; c.height = th;
      try { c.getContext('2d').drawImage(im, 0, 0, tw, th); s.thumbs = [c]; s.thumbW = tw; s.thumbN = 1; } catch (e) { }
      s.ready = true; requestDraw();
      return s;
    }
    /* uložený pás náhľadov (JPEG z disku) → políčka pre časovú os; false = treba vyrobiť */
    async function loadThumbStrip(s) {
      try {
        const m = await api.action('thumbStripGet', { path: s.path });
        if (!m || !m.n || !m.tw || closed) return false;
        const img = new Image(); img.decoding = 'async'; img.src = fileUrl(m.file);
        await img.decode();
        if (closed) return true;
        const th = m.th || 54;
        for (let k = 0; k < m.n; k++) {
          const c = document.createElement('canvas'); c.width = m.tw; c.height = th;
          c.getContext('2d').drawImage(img, k * m.tw, 0, m.tw, th, 0, 0, m.tw, th);
          s.thumbs[k] = c;
        }
        s.thumbW = m.tw; s.thumbN = m.n; requestDraw();
        return true;
      } catch (e) { return false; }
    }
    function saveThumbStrip(s, n, tw, th) {
      if (s.thumbs.filter(Boolean).length < n) return; // nekompletný (zavretý editor, chyba) — radšej nabudúce znova
      const c = document.createElement('canvas'); c.width = tw * n; c.height = th;
      const g = c.getContext('2d');
      for (let k = 0; k < n; k++) g.drawImage(s.thumbs[k], k * tw, 0);
      let jpg; try { jpg = c.toDataURL('image/jpeg', 0.82); } catch (e) { return; }
      api.action('thumbStripSave', { path: s.path, n, tw, th, jpg }).catch(() => { });
    }
    async function makeThumbs(s) {
      if (!s.duration) await new Promise(r => setTimeout(r, 300));
      const D = s.duration; if (!D) return;
      const n = Math.max(4, Math.min(80, Math.ceil(D / 2)));
      const fv = document.createElement('video'); fv.muted = true; fv.preload = 'auto'; fv.src = fileUrl((s.video && s.video._proxy) || s.path);
      try { await new Promise((res, rej) => { fv.addEventListener('loadeddata', res, { once: true }); fv.addEventListener('error', rej, { once: true }); }); } catch (e) { fv.removeAttribute('src'); fv.load(); return; }
      if (closed) { fv.removeAttribute('src'); fv.load(); return; }
      const th = 54, tw = Math.round(th * (fv.videoWidth || 16) / (fv.videoHeight || 9));
      s.thumbW = tw; s.thumbN = n;
      for (let k = 0; k < n && !closed; k++) {
        await new Promise(res => { const done = () => res(); fv.addEventListener('seeked', done, { once: true }); setTimeout(done, 1200); fv.currentTime = Math.min(D - 0.05, (k + 0.5) * D / n); });
        const c = document.createElement('canvas'); c.width = tw; c.height = th;
        try { c.getContext('2d').drawImage(fv, 0, 0, tw, th); s.thumbs[k] = c; } catch (e) { }
        if (k % 8 === 7 || k === n - 1) requestDraw();
      }
      s.thumbN = n;
      fv.removeAttribute('src'); fv.load();
      if (!closed) saveThumbStrip(s, n, tw, th);
    }

    /* ---------- položky ---------- */
    function addClipAt(s, start, opt = {}) {
      const g = uid(), D = s.duration || 0.1;
      const a = opt.in || 0, b = opt.out != null ? opt.out : D, speed = opt.speed || 1;
      const vl = opt.lane && lane(opt.lane) && lane(opt.lane).kind === 'video' ? opt.lane : 'v';
      const v = { id: uid(), lane: vl, kind: 'video', src: s.path, start, in: a, out: b, speed, g, zoom: 1, cx: opt.cx ?? 0.5, cy: 0.5, fadeIn: !!opt.fadeIn, fadeOut: !!opt.fadeOut };
      P.items.push(v);
      const trs = usableTracks(s), twice = Mix.doubled(trs.map(x => x.title));
      for (const tr of trs) {
        // stopa, ktorú už obsahuje iná (Hra je aj v Systéme), začína stlmená, inak by znela dvakrát; existujúcej stopy sa nedotkneme
        const isNew = !laneFor(tr.title, vl), l = audioLaneFor(tr.title, false, vl);
        if (isNew && twice.includes(tr.title)) l.mute = true;
        P.items.push({ id: uid(), lane: l.id, kind: 'audio', src: s.path, ti: tr.i, start, in: a, out: b, speed, g, vol: 1, fadeIn: !!opt.fadeIn, fadeOut: !!opt.fadeOut });
      }
      return v;
    }
    /* časť obrazu {x, y, w, h} (0–1 zdroja) vyplní celý rám: použije sa Vyplniť + priblíženie + výrez */
    function placeRect(v, s, r) {
      const sw = s.width || 1920, sh = s.height || 1080, k = Math.max(W / (sw * r.w), H / (sh * r.h));
      v.fit = 'cover'; v.zoom = clamp(k / Math.max(W / sw, H / sh), 1, 4);
      const kk = v.zoom * Math.max(W / sw, H / sh), at = (c, size, full) => (size * kk - full < 1 ? 0.5 : clamp01((c * size * kk - full / 2) / (size * kk - full)));
      v.cx = at(r.x + r.w / 2, sw, W); v.cy = at(r.y + r.h / 2, sh, H);
    }
    /* vlož klip na čas `at`; keď by sa prekrýval s iným videom, posuň všetko za ním (ripple) */
    function insertClip(s, at, opt) {
      const D = ((opt && opt.out != null ? opt.out : s.duration) - ((opt && opt.in) || 0)) / ((opt && opt.speed) || 1);
      const vs = itemsOn('v');
      const hit = vs.find(it => at > it.start + 1e-3 && at < end(it) - 1e-3);
      if (hit) at = end(hit);
      const clash = vs.some(it => it.start < at + D - 1e-3 && end(it) > at + 1e-3);
      if (clash) { for (const it of P.items) if (it.start >= at - 1e-3) { it.start += D; if (it.kind === 'text') it.end += D; } shiftMarks(at, D); }
      return addClipAt(s, Math.max(0, at), opt);
    }
    const group = it => it.g ? P.items.filter(x => x.g === it.g) : [it];
    /* výber ako v strihových programoch: klik na video alebo jeho zvuk vyberie oboje, Alt = len tú položku */
    const groupSel = (it, alone) => new Set((alone ? [it] : group(it)).map(x => x.id));
    const tabFor = it => it.kind === 'audio' ? 'zvuk' : it.kind === 'text' ? 'text' : 'klip';

    /* ---------- história ---------- */
    const snapshot = () => JSON.stringify({ fmt: P.fmt, name: P.name, lanes: P.lanes, items: P.items, io: P.io || null, ranges: P.ranges || [] });
    function commit() {
      if (snapshot() === lastSnap) return; // nič sa nezmenilo (klik na posuvník, odchod z poľa) → žiadny krok späť
      undo.push(lastSnap); if (undo.length > 120) undo.shift();
      redo.length = 0; lastSnap = snapshot(); persist(); updHist();
    }
    let lastSnap = '';
    function restore(json) {
      const o = JSON.parse(json);
      P.fmt = o.fmt; P.name = o.name; P.lanes = o.lanes; P.items = o.items; P.io = o.io || null; P.ranges = o.ranges || [];
      sel = new Set([...sel].filter(id => P.items.some(i => i.id === id)));
      lastSnap = json; persist(); renderAll();
    }
    function doUndo() { if (!undo.length) return; redo.push(lastSnap); restore(undo.pop()); updHist(); }
    function doRedo() { if (!redo.length) return; undo.push(lastSnap); restore(redo.pop()); updHist(); }
    function updHist() { q('#stUndo').disabled = !undo.length; q('#stRedo').disabled = !redo.length; }
    let persistT = 0;
    const projectId = opts.projectId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    function projData() {
      const sources = {};
      for (const pth of new Set(P.items.filter(i => i.src).map(i => i.src))) {
        const sr = src.get(pth), k = known.get(pth) || {};
        sources[pth] = sr ? { path: pth, name: sr.name, duration: sr.duration || k.duration, music: sr.music } : { path: pth, name: k.name || baseName(pth), duration: k.duration, music: !!k.music };
      }
      return { v: 1, name: P.name, fmt: P.fmt, fps: P.fps, lanes: P.lanes, items: P.items, io: P.io || null, ranges: P.ranges || [], aopen: P.aopen || {}, sources, t, at: Date.now() };
    }
    /* projekt sa ukladá sám (súbor v AppData), pri zatvorení hneď */
    function persist(now) {
      clearTimeout(persistT);
      const go = () => { if (!P.items.length && !opts.projectId && !savedOnce) return; savedOnce = true; return api.action('projSave', { id: projectId, data: projData() }).catch(e => console.warn('projSave', e)); };
      if (now) return go(); else persistT = setTimeout(go, 600);
    }
    let savedOnce = false;
    Studio._flush = () => persist(true); // pri ukončení appky: posledné úpravy hneď na disk
    /* príprava projektu: keď načítanie klipov trvá dlhšie, ukáže sa v náhľade animácia s priebehom */
    let prepT = 0;
    function setLoading(n, total) {
      const el = q('#stLoad'), pr = q('#stPrep'); if (!el) return;
      const busy = total > 0 && n < total;
      el.hidden = !busy;
      if (busy) el.textContent = `Načítavam klipy ${n} / ${total}`;
      if (!pr) return;
      if (busy) {
        q('#stPrepN').textContent = total > 1 ? `${n} z ${total} klipov` : 'Chystám klip';
        pr.style.setProperty('--p', (total ? n / total : 0).toFixed(3));
        if (!prepT && pr.hidden) prepT = setTimeout(() => { prepT = 0; if (q('#stLoad') && !q('#stLoad').hidden) { pr.hidden = false; requestAnimationFrame(() => pr.classList.add('on')); } }, total > 1 ? 250 : 600);
      } else {
        clearTimeout(prepT); prepT = 0;
        if (!pr.hidden) { pr.classList.remove('on'); setTimeout(() => { if (!pr.classList.contains('on')) pr.hidden = true; }, 320); }
      }
    }

    /* ---------- vstup: z jednoduchého editora, z knižnice alebo uložený projekt ---------- */
    async function init() {
      if (opts.projectId) {
        try {
          const prev = await (prefetch || api.action('projLoad', { id: opts.projectId }));
          P = { ...P, ...prev, sources: {} };
          P.items = (P.items || []).filter(i => i && i.id && i.lane);
          savedOnce = true;
          for (const m of Object.values(prev.sources || {})) if (m && m.path) known.set(m.path, m);
          // každý zdroj, na ktorý sa odkazuje položka — aj keď ho zoznam zdrojov stratil (staršia chyba ukladania)
          const used = [...new Set(P.items.filter(i => i.src).map(i => i.src))];
          const lost = used.filter(pth => !known.has(pth));
          for (const pth of lost) { const it = P.items.find(i => i.src === pth), l = lane(it.lane); known.set(pth, { path: pth, name: baseName(pth), music: !!(l && l.music) }); }
          if (lost.length) api.log('warn', `advanced editor: projekt ${opts.projectId} – ${lost.length} zdrojov chýbalo v zozname, doplnené z položiek`);
          // os je vidno hneď, náhľady a zvuk sa dopĺňajú, ako sa zdroje načítajú
          baseLanes(); lastSnap = snapshot();
          t = clamp(prev.t || 0, 0, duration());
          [W, H] = outSize(); renderAll(); fitZoom(); seek(t); shownEarly = true;
          const missing = [];
          let next = 0, done = 0, redrawT = 0;
          setLoading(0, used.length);
          const worker = async () => {
            while (next < used.length && !closed) {
              const m = known.get(used[next++]);
              try { await loadSource(m, m.music); } catch (e) { missing.push(m.name || baseName(m.path)); api.log('warn', `advanced editor: zdroj sa nedá otvoriť ${m.path}: ${e.message}`); }
              done++; setLoading(done, used.length);
              clearTimeout(redrawT); redrawT = setTimeout(() => { if (!closed) { [W, H] = outSize(); layoutFrame(); renderTimeline(); syncMedia(true); } }, 120);
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, used.length) }, worker));
          setLoading(0, 0);
          if (closed) return;
          if (missing.length) toast('warn', missing.length === 1 ? 'Klip chýba na disku' : `${missing.length} klipy chýbajú na disku`, `${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''} · ostali na osi označené, export ich vynechá`);
        } catch (e) { toast('error', 'Projekt sa nepodarilo otvoriť', e.message); }
      }
      baseLanes();
      if (input.clips && input.clips.length) {
        if (!opts.projectId) P.name = input.name || 'Montáž';
        if (!opts.projectId && input.aspect && FMT[input.aspect]) P.fmt = input.aspect;
        let at = Math.max(0, ...itemsOn('v').map(end));
        // naraz (stopy sa pripravujú po troch), poradie na osi ostáva podľa vstupu
        let doneN = 0; setLoading(0, input.clips.length);
        await Promise.all(input.clips.map(async c => {
          try { await loadSource(c); } catch (e) { if (!closed) toast('error', 'Klip sa nepodarilo otvoriť', `${c.name || ''} ${e.message}`); }
          setLoading(++doneN, input.clips.length);
        }));
        setLoading(0, 0);
        if (closed) return;
        const segs = input.segs && input.segs.length ? input.segs : input.clips.map(c => ({ src: c.path }));
        const base = at;
        for (const sg of segs) {
          const sr = src.get(sg.src); if (!sr) continue;
          const v = addClipAt(sr, at, sg);
          if (sg.rect) { [W, H] = outSize(); placeRect(v, sr, sg.rect); }
          at = end(v);
        }
        // nastavenie stôp z jednoduchého editora (hlasitosť, vypnuté stopy, posun).
        // Mix tu nie je (skladá sa z ostatných stôp): keď v ňom hral Mix, hrajú všetky stopy, z ktorých je zložený.
        const mxs = input.mixer || [], big = mxs.find(x => Mix.kindOf(x.title || '') === 'mix' && x.on);
        for (const mx of mxs) {
          const l = laneFor(mx.title || ''); if (!l) continue;
          if (big && mx !== big) { l.vol = big.vol ?? 1; l.mute = Mix.doubled(P.lanes.filter(x => x.kind === 'audio' && x.grp === 'v').map(x => x.name)).includes(l.name); }
          else { l.vol = mx.vol ?? 1; l.mute = mx.on === false; }
          const off = ((big || mx).off || 0) / 1000;
          if (off) for (const a of P.items) if (a.lane === l.id && a.start >= base - 1e-3) { a.in = Math.max(0, a.in + off); a.out = Math.max(a.in + 0.1, a.out + off); }
        }
        if (!opts.projectId && input.t > 0) t = input.t; // hlava ostane na tom istom mieste ako v jednoduchom editore
        if (input.was45) toast('info', 'Formát 4:5 tu nie je', 'Použil som 9:16, formát zmeníš hore.');
        // text z jednoduchého editora (šípky zatiaľ nie)
        for (const o of input.overlays || []) {
          if (o.type !== 'text' || !String(o.text || '').trim()) continue;
          P.items.push({ id: uid(), lane: 't', kind: 'text', start: base + o.start, end: base + o.end, text: o.text, style: o.box ? 'caption' : o.font === 'impact' ? 'meme' : o.glow ? 'neon' : 'gamer', color: o.color || '#ffffff', size: clamp((o.size || 80) / (o.H || 1080), 0.03, 0.3), x: clamp01(o.x / (o.W || 1920)), y: clamp01(o.y / (o.H || 1080)), animIn: o.animIn || 'none', animOut: o.animOut || 'none' });
        }
        if (input.overlays && input.overlays.some(o => o.type === 'arrow')) toast('info', 'Šípky sa neprenášajú', 'Advanced editor zatiaľ šípky nemá, text áno.');
        if (opts.projectId) toast('ok', 'Pridané do projektu', `${input.clips.length} ${input.clips.length === 1 ? 'klip' : 'klipy'} na koniec`);
      }
      lastSnap = snapshot(); persist(true);
      [W, H] = outSize();
      renderAll();
      // pri otvorenom projekte bola os vidno už počas načítavania — nemeň priblíženie ani hlavu, s ktorými sa medzitým hýbalo
      if (!shownEarly || (input.clips && input.clips.length)) { fitZoom(); seek(t); } else seek(t);
    }
    let shownEarly = false;

    /* ---------- render: všetko ---------- */
    function renderAll() {
      [W, H] = outSize();
      q('#stName').value = P.name || 'Montáž';
      $$('#stFmt button', root).forEach(b => b.classList.toggle('on', b.dataset.v === P.fmt));
      layoutFrame(); renderMedia(); renderTimeline(); renderInsp(); updHist(); syncMedia(true); drawFrame();
      q('#stEmpty').hidden = P.items.some(i => i.kind === 'video');
      q('#stDur').textContent = tc(duration());
    }

    /* ---------- médiá (knižnica) ---------- */
    /* médiá: rovnaké filtre ako pri pridávaní klipu v jednoduchom editore (text, dátum, hra, zoradenie) */
    let mediaQ = '', mediaSort = 'new', mediaRange = null, mediaGame = '', mediaFolder = null; // null = všetky, '' = hlavný priečinok
    const SORT = { new: 'Najnovšie', old: 'Najstaršie', long: 'Najdlhšie', name: 'Podľa názvu' };
    const CMP = { new: (x, y) => (y.mtime || 0) - (x.mtime || 0), old: (x, y) => (x.mtime || 0) - (y.mtime || 0), long: (x, y) => (y.duration || 0) - (x.duration || 0), name: (x, y) => String(x.name).localeCompare(String(y.name), 'sk', { numeric: true }) };
    const nz = v => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    function mediaList() {
      const words = nz(mediaQ).trim().split(/\s+/).filter(Boolean);
      return lib().filter(c => !/\.mkv$/i.test(c.path)).filter(c => {
        if (mediaGame && (c.game || '') !== mediaGame) return false;
        if (mediaFolder != null && (c.folder || '') !== mediaFolder) return false;
        if (mediaRange && window.Cal && !Cal.inRange(c.mtime, mediaRange)) return false;
        if (!words.length) return true;
        const d = new Date(c.mtime || 0);
        const hay = nz([c.name, c.game, UI.dayLabel ? UI.dayLabel(c.mtime) : '', `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`].join(' '));
        return words.every(w => hay.includes(w));
      }).sort(CMP[mediaSort]);
    }
    function renderMedia() {
      const el = q('#stMedia');
      if (!el.querySelector('.st-mlist')) {
        el.innerHTML = `<div class="st-mh"><b>Médiá</b><button class="btn ghost small" id="stImport" title="Pridať video zo súboru">${IC.plus}<span>Zo súboru</span></button></div>
          <label class="st-sq">${I.search}<input id="stMq" placeholder="Hľadať názov, hru, dátum…" spellcheck="false" autocomplete="off" aria-label="Hľadať klip"><button class="st-qx" id="stMqx" aria-label="Vymazať" hidden>${I.x}</button></label>
          <div class="st-mf">
            <button class="st-chipb" id="stMDate" type="button">${I.cal}<span>Dátum</span></button>
            <button class="st-chipb" id="stMFolder" type="button" hidden>${I.folder}<span>Priečinok</span></button>
            <button class="st-chipb" id="stMGame" type="button"><span>Hra</span></button>
            <button class="st-chipb" id="stMSort" type="button"><span>${SORT[mediaSort]}</span></button>
          </div>
          <div class="st-mcount" id="stMCount"></div>
          <div class="st-mlist" id="stMList"></div>
          <div id="stMusicList"></div>`;
        const qi = q('#stMq'), qx = q('#stMqx');
        qi.oninput = () => { mediaQ = qi.value; qx.hidden = !qi.value; paintMedia(); };
        qi.onkeydown = e => { if (e.key === 'Escape' && qi.value) { e.stopPropagation(); qx.click(); } };
        qx.onclick = () => { qi.value = ''; mediaQ = ''; qx.hidden = true; paintMedia(); qi.focus(); };
        q('#stImport').onclick = async () => {
          const files = await api.action('pickFiles', { kind: 'video' }).catch(() => []);
          for (const f of files) await addFromPath({ path: f }, Math.max(0, ...itemsOn('v').map(end)));
        };
        const dBtn = q('#stMDate');
        dBtn.onclick = e => {
          if (!window.Cal) return;
          if (e.target.closest('.dx')) { mediaRange = null; paintMedia(); return; }
          Cal.open(dBtn, { range: mediaRange, counts: () => Cal.countsOf(lib()) }, r => { mediaRange = r; paintMedia(); });
        };
        q('#stMFolder').onclick = e => {
          const fs = [...new Set(lib().map(c => c.folder || ''))].filter(Boolean).sort((x, y) => x.localeCompare(y, 'sk', { numeric: true }));
          const n = f => lib().filter(c => (c.folder || '') === f).length;
          menu(e.currentTarget, [{ label: 'Všetky priečinky', v: null, checked: mediaFolder == null }, { sep: true }, { label: 'Hlavný priečinok', v: '', sub: String(n('')), checked: mediaFolder === '' }, ...fs.map(f => ({ label: f, v: f, sub: String(n(f)), checked: f === mediaFolder }))], it => { mediaFolder = it.v; paintMedia(); });
        };
        q('#stMGame').onclick = e => {
          const games = [...new Set(lib().map(c => c.game).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'sk'));
          menu(e.currentTarget, [{ label: 'Všetky hry', v: '', checked: !mediaGame }, ...(games.length ? [{ sep: true }] : []), ...games.map(g => ({ label: g, v: g, checked: g === mediaGame }))], it => { mediaGame = it.v; paintMedia(); });
        };
        q('#stMSort').onclick = e => menu(e.currentTarget, Object.entries(SORT).map(([v, l]) => ({ label: l, v, checked: v === mediaSort })), it => { mediaSort = it.v; paintMedia(); });
        const list = q('#stMList');
        list.addEventListener('click', e => {
          const b = e.target.closest('[data-add]');
          if (b) { e.stopPropagation(); const c = lib().find(x => x.path === b.dataset.add); if (c) { closePreview(); addFromPath(c, Math.max(0, ...itemsOn('v').map(end)), 'v', { fly: flyFrom(b.closest('.st-mi')) }); } return; }
          // klik na klip = rýchly náhľad (bez pridania na os)
          const m = e.target.closest('.st-mi'); if (!m) return;
          const c = lib().find(x => x.path === m.dataset.path); if (c) openPreview(c);
        });
        list.addEventListener('dblclick', e => { const m = e.target.closest('.st-mi'); if (!m) return; const c = lib().find(x => x.path === m.dataset.path); if (c) { closePreview(); addFromPath(c, t, 'v', { fly: flyFrom(m) }); } });
        list.addEventListener('dragstart', e => { const m = e.target.closest('.st-mi'); if (!m) return; e.dataTransfer.setData('text/x-lat-clip', m.dataset.path); e.dataTransfer.effectAllowed = 'copy'; });
      }
      paintMedia();
    }
    let mediaSig = '';
    function paintMedia() {
      const used = new Set(P.items.map(i => i.src));
      // prekresli len keď sa niečo zmenilo (inak by náhľady blikali pri každej úprave)
      const sig = [mediaQ, mediaSort, JSON.stringify(mediaRange), mediaGame, String(mediaFolder), [...used].sort().join('|'), lib().length, [...src.values()].filter(m => m.music).length].join('§');
      if (sig === mediaSig) return; mediaSig = sig;
      const all = lib().filter(c => !/\.mkv$/i.test(c.path)).length;
      const clips = mediaList();
      const dBtn = q('#stMDate');
      dBtn.classList.toggle('on', !!mediaRange);
      dBtn.innerHTML = `${I.cal}<span>${mediaRange && window.Cal ? esc(Cal.label(mediaRange)) : 'Dátum'}</span>${mediaRange ? `<i class="dx" title="Zrušiť">${I.x}</i>` : ''}`;
      const gB = q('#stMGame'); gB.classList.toggle('on', !!mediaGame); gB.querySelector('span').textContent = mediaGame || 'Hra';
      // priečinky: len keď si si v knižnici nejaké vytvoril
      const fB = q('#stMFolder'), hasF = lib().some(c => c.folder);
      fB.hidden = !hasF; fB.classList.toggle('on', mediaFolder != null);
      fB.querySelector('span').textContent = mediaFolder == null ? 'Priečinok' : mediaFolder || 'Hlavný';
      q('#stMSort span').textContent = SORT[mediaSort];
      q('#stMCount').textContent = clips.length === all ? `${all} ${all === 1 ? 'klip' : all < 5 ? 'klipy' : 'klipov'}` : `${clips.length} z ${all}`;
      q('#stMList').innerHTML = clips.slice(0, 300).map(c => `
          <div class="st-mi${used.has(c.path) ? ' used' : ''}${pv && pv.c.path === c.path ? ' pv' : ''}" draggable="true" data-path="${esc(c.path)}" title="${esc(c.name)}${c.game ? ' · ' + esc(c.game) : ''} · klik = náhľad, dvojklik alebo pretiahnutie = na časovú os">
            <div class="st-mt">${c.thumb ? `<img src="${esc(fileUrl(c.thumb))}" alt="" draggable="false" loading="lazy" decoding="async">` : ''}<span>${tShort(c.duration || 0)}</span></div>
            <div class="st-mn">${esc(c.name)}</div>
            <button class="st-madd" data-add="${esc(c.path)}" aria-label="Pridať na koniec" title="Pridať na koniec">${IC.plus}</button>
          </div>`).join('') || `<p class="st-note">${all ? 'Nič sa nenašlo. Skús iné slovo alebo zruš filter.' : 'Knižnica je prázdna.'}</p>`;
      const music = [...src.values()].filter(m => m.music);
      q('#stMusicList').innerHTML = music.length ? `<div class="st-mh sub"><b>Hudba v projekte</b></div>${music.map(m => `<div class="st-mu">${IC.music}<span>${esc(m.name)}</span></div>`).join('')}` : '';
    }
    const loadingIds = new Set(); // položky, ktorých zdroj sa ešte načítava (na osi s animáciou)
    /* náhľad z médií preletí na miesto, kde sa klip objavil na osi */
    function flyTo(from, id) {
      if (!from || calm()) return;
      const el = lanesEl.querySelector(`[data-id="${id}"]`); if (!el) return;
      const to = el.getBoundingClientRect(); if (!to.width) return;
      const g = document.createElement('div'); g.className = 'st-flyc';
      if (from.img) g.style.backgroundImage = `url("${from.img}")`;
      Object.assign(g.style, { left: from.r.left + 'px', top: from.r.top + 'px', width: from.r.width + 'px', height: from.r.height + 'px' });
      document.body.appendChild(g);
      const dx = to.left - from.r.left, dy = to.top - from.r.top, sx = Math.max(0.05, Math.min(to.width, 240) / from.r.width), sy = to.height / from.r.height;
      g.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: 0.35 }], { duration: 480, easing: 'cubic-bezier(.3,.9,.3,1)', fill: 'forwards' }).finished.then(() => g.remove(), () => g.remove());
    }
    const flyFrom = m => { const im = m && m.querySelector('.st-mt'); if (!im) return null; const i = im.querySelector('img'); return { r: im.getBoundingClientRect(), img: i ? i.src : '' }; };
    /* pridanie klipu: keď ešte nie je načítaný a poznáme jeho dĺžku (knižnica), objaví sa na osi hneď
       a zvukové stopy sa doplnia, keď sú hotové — appka nepôsobí zaseknuto */
    async function addFromPath(c, at, laneId, opt = {}) {
      const ex = src.get(c.path), pending = !ex || !!ex.loadP;
      const pr = loadSource(c);
      const fly = opt.fly; opt = { ...opt }; delete opt.fly; opt.fly = undefined;
      const place = sx0 => {
        const before0 = startsNow();
        const L = ((opt.out != null ? opt.out : sx0.duration || 0.1) - (opt.in || 0)) / (opt.speed || 1);
        // vrchná video vrstva: bez posúvania ostatných, na najbližšie voľné miesto na tej stope
        const v = laneId && laneId !== 'v' ? addClipAt(sx0, freeStart(laneId, Math.max(0, at), L), { ...opt, lane: laneId }) : insertClip(sx0, at, opt);
        setTimeout(() => glideFrom(before0), 0);
        sel = groupSel(v); tab = 'klip';
        return v;
      };
      if (!pending || !(Number(c.duration) > 0)) {
        let sx;
        try { sx = await pr; } catch (e) { toast('error', 'Klip sa nepodarilo otvoriť', e.message); return; }
        if (closed) return;
        const v = place(sx);
        commit(); renderAll();
        if (duration() * pps > scroll.clientWidth - 40) fitZoom(); // nový klip sa nezmestí → oddiaľ os
        if (fly) flyTo(fly, v.id); else flashItem(v.id);
        return v;
      }
      const stub = src.get(c.path);
      const v = place(stub);
      loadingIds.add(v.id);
      renderAll();
      if (duration() * pps > scroll.clientWidth - 40) fitZoom();
      if (fly) flyTo(fly, v.id); else flashItem(v.id);
      let sx;
      try { sx = await pr; }
      catch (e) {
        loadingIds.delete(v.id);
        P.items = P.items.filter(i => i.id !== v.id && i.g !== v.g); sel.delete(v.id);
        if (!closed) { renderAll(); toast('error', 'Klip sa nepodarilo otvoriť', e.message); }
        return;
      }
      loadingIds.delete(v.id);
      if (closed || !P.items.includes(v)) { if (!closed) renderTimeline(); return; } // medzitým späť / zmazané
      if (sx.duration && v.out > sx.duration) v.out = sx.duration; // dĺžka z knižnice býva zaokrúhlená
      for (const tr of usableTracks(sx)) {
        const l = audioLaneFor(tr.title, false, v.lane);
        P.items.push({ id: uid(), lane: l.id, kind: 'audio', src: sx.path, ti: tr.i, start: v.start, in: v.in, out: v.out, speed: v.speed || 1, g: v.g, vol: 1, fadeIn: !!v.fadeIn, fadeOut: !!v.fadeOut, ...(v.kf && v.kf.speed ? { kf: { speed: JSON.parse(JSON.stringify(v.kf.speed)) } } : {}) });
      }
      if (sel.has(v.id)) sel = groupSel(v);
      commit(); renderAll();
      return v;
    }

    /* ---------- rýchly náhľad klipu z médií ----------
       Prehrá klip v ráme náhľadu bez pridania na os. I/O vyberie len časť, Enter ju pridá na koniec, Esc zavrie.
       Zároveň sa v pozadí pripravia jeho zvukové stopy, takže pridanie potom ide hneď. */
    let pv = null;
    function openPreview(c) {
      if (pv && pv.c.path === c.path) { pvToggle(); return; }
      closePreview(true);
      if (playing) pause();
      const el = q('#stPv');
      el.innerHTML = `<div class="st-pvh"><span class="st-pvb">Náhľad</span><b title="${esc(c.name)}">${esc(c.name)}</b><span class="grow"></span><button class="st-ico" data-pv="x" title="Späť na časovú os (Esc)" aria-label="Zavrieť náhľad">${IC.x}</button></div>
        <div class="st-pvv"><video playsinline preload="auto"></video></div>
        <div class="st-pvbar"><div class="st-pvr"><i class="rg"></i><i class="fill"></i><i class="hd"></i></div></div>
        <div class="st-pvc">
          <button class="st-play sm" data-pv="play" aria-label="Prehrať (medzerník)">${I.play}</button>
          <span class="st-tc" data-pv="tc">00:00.00</span><span class="st-tc dim">/ ${tc(c.duration || 0)}</span>
          <span class="grow"></span>
          <button class="st-tool" data-pv="in" title="Začiatok časti (I)">${IC.ioIn}<span>In</span><kbd>I</kbd></button>
          <button class="st-tool" data-pv="out" title="Koniec časti (O)">${IC.ioOut}<span>Out</span><kbd>O</kbd></button>
          <button class="btn" data-pv="head" title="Vložiť na prehrávaciu hlavu časovej osi">Na hlavu</button>
          <button class="btn primary" data-pv="add" title="Pridať na koniec (Enter)">${IC.plus}<span data-pv="addl">Pridať na os</span></button>
        </div>`;
      el.hidden = false; el.classList.remove('out');
      const v = el.querySelector('video');
      v.src = fileUrl(c.path); v.volume = Math.min(1, UI.pvol());
      pv = { c, v, el, a: null, b: null, raf: 0 };
      v.addEventListener('loadedmetadata', () => { if (pv && pv.v === v) { pv.D = v.duration || c.duration || 0; pvPaint(); } }, { once: true });
      v.addEventListener('play', () => { if (pv && pv.v === v) { el.querySelector('[data-pv=play]').innerHTML = I.pause; pvLoop(); } });
      v.addEventListener('pause', () => { if (pv && pv.v === v) { el.querySelector('[data-pv=play]').innerHTML = I.play; cancelAnimationFrame(pv.raf); pvPaint(); } });
      v.addEventListener('ended', () => { if (pv && pv.v === v) pvPaint(); });
      v.play().catch(() => { });
      // zvukové stopy sa pripravia už teraz (pridanie na os je potom okamžité)
      if (!src.has(c.path) && !trkPre.has(c.path)) { const pr = trkLimit(() => api.action('extractTracks', { path: c.path, fast: true })); pr.catch(() => { }); trkPre.set(c.path, pr); }
      el.querySelector('[data-pv=x]').onclick = () => closePreview();
      el.querySelector('[data-pv=play]').onclick = pvToggle;
      el.querySelector('[data-pv=in]').onclick = () => pvMark('a');
      el.querySelector('[data-pv=out]').onclick = () => pvMark('b');
      el.querySelector('[data-pv=add]').onclick = () => pvAdd(false);
      el.querySelector('[data-pv=head]').onclick = () => pvAdd(true);
      el.querySelector('.st-pvv').onclick = pvToggle;
      const bar = el.querySelector('.st-pvr');
      bar.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        const r = bar.getBoundingClientRect();
        const go = ev => { if (!pv) return; const D = pv.D || c.duration || 0; UI.smoothSeek(v, clamp((ev.clientX - r.left) / r.width, 0, 1) * D); pvPaint(clamp((ev.clientX - r.left) / r.width, 0, 1) * D); };
        go(e); bar.setPointerCapture(e.pointerId);
        const up = () => { bar.removeEventListener('pointermove', go); bar.removeEventListener('pointerup', up); };
        bar.addEventListener('pointermove', go); bar.addEventListener('pointerup', up);
      });
      $$('.st-mi', q('#stMList')).forEach(n => n.classList.toggle('pv', n.dataset.path === c.path));
    }
    function pvToggle() { if (!pv) return; if (pv.v.paused) { if (pv.v.ended) pv.v.currentTime = pv.a || 0; pv.v.play().catch(() => { }); } else pv.v.pause(); }
    function pvLoop() {
      if (!pv) return;
      cancelAnimationFrame(pv.raf);
      const stepF = () => {
        if (!pv || pv.v.paused) return;
        // označená časť: prehrá sa dokola
        if (pv.b != null && pv.v.currentTime >= pv.b) pv.v.currentTime = pv.a || 0;
        pvPaint(); pv.raf = requestAnimationFrame(stepF);
      };
      pv.raf = requestAnimationFrame(stepF);
    }
    function pvPaint(at) {
      if (!pv) return;
      const D = pv.D || pv.c.duration || 0, cur = at != null ? at : pv.v.currentTime || 0, el = pv.el;
      const f = D ? clamp(cur / D, 0, 1) : 0;
      el.querySelector('.st-pvr .fill').style.transform = `scaleX(${f})`;
      el.querySelector('.st-pvr .hd').style.left = f * 100 + '%';
      const tcE = el.querySelector('[data-pv=tc]'), txt = tc(cur); if (tcE.textContent !== txt) tcE.textContent = txt;
      const rg = el.querySelector('.st-pvr .rg'), has = pv.a != null || pv.b != null;
      rg.hidden = !has;
      if (has && D) { const a = pv.a || 0, b = pv.b != null ? pv.b : D; rg.style.left = a / D * 100 + '%'; rg.style.width = Math.max(0, (b - a) / D * 100) + '%'; }
      el.querySelector('[data-pv=in]').classList.toggle('on', pv.a != null);
      el.querySelector('[data-pv=out]').classList.toggle('on', pv.b != null);
      el.querySelector('[data-pv=addl]').textContent = has ? `Pridať časť · ${tc((pv.b != null ? pv.b : D) - (pv.a || 0))}` : 'Pridať na os';
    }
    function pvMark(w) {
      if (!pv) return;
      const D = pv.D || pv.c.duration || 0, x = clamp(pv.v.currentTime || 0, 0, D);
      pv[w] = x;
      if (pv.a != null && pv.b != null && pv.b - pv.a < 0.1) pv[w === 'a' ? 'b' : 'a'] = null;
      pvPaint(); hint(`${w === 'a' ? 'In' : 'Out'} ${tc(x)} · Enter = pridať časť`);
    }
    function pvAdd(atHead) {
      if (!pv) return;
      const c = pv.c, D = pv.D || c.duration || 0, opt = {};
      if (pv.a != null || pv.b != null) { opt.in = pv.a || 0; opt.out = pv.b != null ? pv.b : D; }
      const mi = [...$$('.st-mi', q('#stMList'))].find(n => n.dataset.path === c.path);
      opt.fly = flyFrom(mi);
      closePreview();
      addFromPath(c, atHead ? t : Math.max(0, ...itemsOn('v').map(end)), 'v', opt);
    }
    function closePreview(instant) {
      if (!pv) return;
      const { v, el } = pv; cancelAnimationFrame(pv.raf); pv = null;
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { }
      $$('.st-mi.pv', root).forEach(n => n.classList.remove('pv'));
      if (instant) { el.hidden = true; el.innerHTML = ''; return; }
      el.classList.add('out');
      setTimeout(() => { if (!pv) { el.hidden = true; el.innerHTML = ''; el.classList.remove('out'); } }, 180);
    }

    /* ---------- náhľad ---------- */
    let fk = 1;
    function layoutFrame() {
      const view = q('#stView');
      const fsOn = document.fullscreenElement === stage, pad = fsOn ? 0 : 20; // okraj pre úchyty rámika
      const r = { w: view.clientWidth - pad, h: view.clientHeight - pad };
      if (r.w <= 0 || r.h <= 0) return;
      const A = W / H;
      let fw = r.w, fh = fw / A;
      if (fh > r.h) { fh = r.h; fw = fh * A; }
      frame.style.width = fw + 'px'; frame.style.height = fh + 'px';
      fk = fw / W;
      const zr = Math.min(3, vz); // pri priblížení ostrejší text
      txtCv.width = Math.round(fw * devicePixelRatio * zr); txtCv.height = Math.round(fh * devicePixelRatio * zr);
      applyView();
      placeVideo(activeVideo());
    }
    /* ---------- priblíženie náhľadu (len zobrazenie, export sa nemení) ---------- */
    let vz = 1, vpx = 0, vpy = 0;
    function applyView() {
      const view = q('#stView');
      if (Math.abs(vz - 1) < 0.02) { vz = 1; vpx = 0; vpy = 0; }
      else {
        // nepúšťaj obraz úplne preč z pohľadu
        const fw = frame.offsetWidth * vz, fh = frame.offsetHeight * vz, vw = view.clientWidth, vh = view.clientHeight;
        const ox = frame.offsetLeft, oy = frame.offsetTop;
        vpx = clamp(vpx, 60 - ox - fw, vw - 60 - ox);
        vpy = clamp(vpy, 60 - oy - fh, vh - 60 - oy);
      }
      frame.style.transform = vz === 1 ? '' : `translate(${vpx}px,${vpy}px) scale(${vz})`;
      frame.style.setProperty('--vz', vz);
      view.classList.toggle('z', vz !== 1);
      const b = q('#stVz'); b.hidden = vz === 1; b.textContent = Math.round(vz * 100) + ' %';
      const zv = q('#stZv'); if (zv) { zv.textContent = Math.round(vz * 100) + ' %'; zv.classList.toggle('on', vz !== 1); }
      drawTf();
    }
    function zoomView(nz, cx, cy) {
      nz = clamp(nz, 0.25, 8);
      const r = frame.getBoundingClientRect();
      const qx = (cx - r.left) / vz, qy = (cy - r.top) / vz;
      const nl = cx - qx * nz, nt = cy - qy * nz;
      vpx += nl - r.left; vpy += nt - r.top; vz = nz;
      const sharp = Math.min(3, vz) !== Math.min(3, Number(frame.dataset.zr || 1));
      frame.dataset.zr = vz;
      if (sharp) { layoutFrame(); txtDrawn = true; drawFrame(); } else applyView();
    }
    const activeVideo = (time = t) => videoItems().filter(it => time >= it.start - 1e-4 && time < end(it) - 1e-4).sort((x, y) => layerOf(y.lane) - layerOf(x.lane))[0] || null;

    /* ---------- prechody medzi klipmi ----------
       it.tin = { type, d } na klipe B = prechod z predošlého susedného klipu A. Okno je okolo strihu [strih − d/2, strih + d/2].
       ov = klipy sa prekryjú (A pokračuje za strihom, B začne skôr — zábery za/pred strihom, inak zamrznutá snímka). */
    const TRANS = {
      fade: { l: 'Prelínanie', ov: true, d: 0.6 },
      black: { l: 'Cez čiernu', ov: false, d: 0.8 },
      white: { l: 'Záblesk', ov: false, d: 0.35 },
      pushL: { l: 'Posun doľava', ov: true, d: 0.5 },
      pushR: { l: 'Posun doprava', ov: true, d: 0.5 },
      up: { l: 'Posun hore', ov: true, d: 0.5 },
      zoom: { l: 'Priblíženie', ov: true, d: 0.5 }
    };
    function prevAdj(B) { return itemsOn(B.lane).find(x => x !== B && Math.abs(end(x) - B.start) < 0.04) || null; }
    function transOf(B) {
      if (!B.tin || !TRANS[B.tin.type]) return null;
      const A = prevAdj(B); if (!A) return null;
      const d = clamp(B.tin.d || TRANS[B.tin.type].d, 0.1, Math.min(2, len(A) * 0.9, len(B) * 0.9));
      const cut = B.start;
      return { A, B, type: B.tin.type, ov: TRANS[B.tin.type].ov, d, cut, w0: cut - d / 2, w1: cut + d / 2 };
    }
    const smooth01 = p => { p = clamp(p, 0, 1); return p * p * (3 - 2 * p); };
    /* plán vykreslenia: pre každé video jeho skutočný rozsah (s predĺžením) a obálky prechodov.
       Rovnaký plán použije náhľad aj export, takže sedia. */
    function renderPlan() {
      // hlavná stopa dole, vrstvy nad ňou postupne navrch (poradie = poradie kreslenia v náhľade aj v exporte)
      const vs = videoItems().sort((x, y) => layerOf(x.lane) - layerOf(y.lane) || x.start - y.start), plan = new Map();
      for (const it of vs) plan.set(it.id, { it, rs: it.start, re: end(it), env: [] });
      for (const B of vs) {
        const tr = transOf(B); if (!tr) continue;
        const pa = plan.get(tr.A.id), pb = plan.get(B.id);
        if (tr.ov) { pa.re = Math.max(pa.re, tr.w1); pb.rs = Math.min(pb.rs, tr.w0); }
        pa.env.push({ role: 'A', ...tr }); pb.env.push({ role: 'B', ...tr });
      }
      return [...plan.values()];
    }
    /* stav vrstvy v čase t: priehľadnosť, posun, násobok priblíženia, farebné stmievanie */
    function layerState(p, time) {
      let a = 1, dx = 0, dy = 0, sm = 1, cf = null;
      for (const e of p.env) {
        const P2 = (time - e.w0) / e.d, E = smooth01(P2);
        if (e.ov) {
          if (time < e.w0 || time > e.w1) continue;
          if (e.type === 'fade') { if (e.role === 'B') a *= clamp(P2, 0, 1); }
          else if (e.type === 'pushL') dx += e.role === 'A' ? -E : 1 - E;
          else if (e.type === 'pushR') dx += e.role === 'A' ? E : -(1 - E);
          else if (e.type === 'up') dy += e.role === 'A' ? -E : 1 - E;
          else if (e.type === 'zoom') { if (e.role === 'A') sm *= 1 + 0.3 * E; else { a *= clamp(P2, 0, 1); sm *= 1.2 - 0.2 * E; } }
        } else {
          const c = e.type === 'white' ? '#fff' : '#000';
          if (e.role === 'A' && time >= e.w0 && time < e.cut) cf = { c, a: clamp((time - e.w0) / (e.cut - e.w0), 0, 1) };
          if (e.role === 'B' && time >= e.cut && time <= e.w1) cf = { c, a: 1 - clamp((time - e.cut) / (e.w1 - e.cut), 0, 1) };
        }
      }
      // obyčajné roztmievanie / stmievanie klipu (čierne)
      const it = p.it, D = len(it), Fi = fadeD(it, 'In'), Fo = fadeD(it, 'Out'), tt = time - it.start;
      // vrstva nad hlavným videom sa nestmieva do čiernej (stmavila by celý obraz), ale stráca sa do priehľadna
      const lay = layerOf(it.lane) > 0;
      if (it.fadeIn && tt >= 0 && tt < Fi) { if (lay) a *= clamp(tt / Fi, 0, 1); else cf = { c: '#000', a: Math.max(cf && cf.c === '#000' ? cf.a : 0, 1 - tt / Fi) }; }
      if (it.fadeOut && tt <= D && D - tt < Fo) { if (lay) a *= clamp((D - tt) / Fo, 0, 1); else cf = { c: '#000', a: Math.max(cf && cf.c === '#000' ? cf.a : 0, 1 - (D - tt) / Fo) }; }
      return { a, dx, dy, sm, cf };
    }
    /* prehrávač pre vrstvu: hlavný prehrávač zdroja, alebo druhý (keď sa pri prechode stretnú dve časti toho istého klipu) */
    const assigned = new Map(); // id položky → jej prehrávač (pri prehrávaní): predpripravený ďalší klip, plynulý prechod cez strih
    function playerFor(s, used, it) {
      if (!s.image && it) {
        const a = assigned.get(it.id);
        if (a && !a._dead && !used.has(a)) return a;
        // rozdelený klip pokračuje v zázname presne tam, kde predošlý kúsok skončil → hrá ďalej ten istý prehrávač, bez skoku
        const A = playing && prevAdj(it), b = A && A.src === it.src && Math.abs(A.out - it.in) < 0.04 && !ramped(A) && !ramped(it) && sp(A) === sp(it) ? assigned.get(A.id) : null;
        if (b && !b._dead && !used.has(b)) return b;
      }
      if (s.image) {
        // obrázok: jeden prvok na každé súčasné použitie (ten istý obrázok môže byť v obraze viackrát)
        let el = s.imgs.find(x => !used.has(x));
        if (!el && s.imgs.length && s.imgs.length < 8) { el = s.imgs[0].cloneNode(); el.style.visibility = 'hidden'; el._pk = ''; vids.appendChild(el); s.imgs.push(el); }
        return el || null;
      }
      const kept = new Set(playing ? assigned.values() : []); // nesiahaj na prehrávač, ktorý už čaká na inom klipe
      if (s.video && !used.has(s.video) && !(kept.has(s.video) && s.video2 && !used.has(s.video2) && !kept.has(s.video2))) return s.video;
      if (!s.video2) {
        const v = document.createElement('video'); v.preload = 'auto'; v.muted = true; v.playsInline = true;
        v.src = fileUrl((s.video && s.video._usingProxy && s.video._proxy) || s.path);
        v._orig = s.path; v._proxy = s.video && s.video._proxy; v._usingProxy = !!(s.video && s.video._usingProxy);
        vids.appendChild(v); s.video2 = v;
      }
      return used.has(s.video2) ? null : s.video2;
    }
    /* umiestnenie (Zmestiť/Vyplniť + výrez) a pohyb (keyframy + prechod) jedného prehrávača — rovnako ako export */
    function placeLayer(el, it, st, z) {
      const s = src.get(it.src); if (!s) return;
      const fw = W * fk, fh = H * fk, zz = clamp(it.zoom || 1, 1, 4);
      const sw0 = s.width || 1920, sh0 = s.height || 1080;
      const k = fitMode(it) === 'cover' ? Math.max(fw * zz / sw0, fh * zz / sh0) : Math.min(fw * zz / sw0, fh * zz / sh0);
      const sw = sw0 * k, sh = sh0 * k, cw = Math.min(sw, fw), ch = Math.min(sh, fh);
      const x = (fw - cw) / 2 - (sw - cw) * (it.cx ?? 0.5), y = (fh - ch) / 2 - (sh - ch) * (it.cy ?? 0.5);
      const T = clamp(t - it.start, 0, len(it));
      const sc = KF.at(it, 'scale', T) * st.sm, mx = KF.at(it, 'x', T) + st.dx, my = KF.at(it, 'y', T) + st.dy, r = KF.at(it, 'rot', T);
      // otočenie a priblíženie okolo stredu rámu, potom posun
      const tr = `translate(${mx * fw}px, ${my * fh}px) rotate(${r}deg) scale(${sc})`;
      const op = st.a * clamp01(it.opacity ?? 1), fl = adjCss(it);
      const key = `${sw.toFixed(1)}|${sh.toFixed(1)}|${x.toFixed(1)}|${y.toFixed(1)}|${tr}|${op.toFixed(3)}|${z}|${fl}`;
      if (el._pk === key) return; el._pk = key;
      Object.assign(el.style, { width: sw + 'px', height: sh + 'px', left: x + 'px', top: y + 'px', transformOrigin: `${fw / 2 - x}px ${fh / 2 - y}px`, transform: tr, opacity: String(op), zIndex: String(z), visibility: 'visible', filter: fl });
    }
    /* farby klipu: jas, kontrast, sýtosť (1 = bez zmeny). Náhľad cez CSS filter, export tými istými vzorcami (project-export.js). */
    const adjOf = it => ({ b: 1, c: 1, s: 1, ...(it.adj || {}) });
    const adjOn = it => { const a = adjOf(it); return Math.abs(a.b - 1) > 1e-3 || Math.abs(a.c - 1) > 1e-3 || Math.abs(a.s - 1) > 1e-3; };
    const adjCss = it => { if (!adjOn(it)) return ''; const a = adjOf(it); return `brightness(${a.b}) contrast(${a.c}) saturate(${a.s})`; };
    /* vrstvy v čase t a ich prehrávače; vráti farbu stmievania pre prekrytie */
    let layersNow = [];
    function composeVideo(force) {
      const used = new Set(), layers = [];
      let cf = null;
      renderPlan().forEach((p, i) => {
        if (t < p.rs - 1e-4 || t >= p.re - 1e-4) return;
        const s = src.get(p.it.src); if (!s) return;
        const el = playerFor(s, used, p.it); if (!el) return;
        used.add(el); if (playing) assigned.set(p.it.id, el);
        const st = layerState(p, t);
        if (st.cf && (!cf || st.cf.a > cf.a)) cf = st.cf;
        layers.push({ p, el, st, z: i + 1 });
      });
      layersNow = layers;
      for (const L of layers) {
        placeLayer(L.el, L.p.it, L.st, L.z);
        if (L.el.tagName === 'IMG') continue; // obrázok nemá čas ani prehrávanie
        const it = L.p.it, v = L.el, want = srcAtRender(it, t), rate = spAt(it, clamp(t - it.start, 0, len(it)));
        if (playing) {
          if (Math.abs(v.playbackRate - rate) > 0.01) v.playbackRate = rate;
          if (s0scrub(it)) scrubOff(src.get(it.src));
          if (v.paused) { v._want = null; if (Math.abs(v.currentTime - want) > 0.05) v.currentTime = want; v.play().catch(() => { }); }
          // obraz mešká: skoč o toľko ďalej, koľko skok trvá, a chvíľu nechaj hrať (inak by sa skákalo dookola a obraz by stál)
          else if (Math.abs(v.currentTime - want) > 0.25 && !v.seeking && performance.now() - (v._skEnd || 0) > 500) { v._want = null; v.currentTime = want + (v.currentTime < want ? Math.min(0.8, v._lat || 0) * rate : 0); }
        } else {
          if (!v.paused) v.pause();
          stillFrame(src.get(it.src), v, want, L, force);
        }
      }
      if (playing) preroll(used);
      for (const s of src.values()) for (const v of [s.video, s.video2, ...(s.imgs || [])]) {
        if (!v || used.has(v)) continue;
        if (v.pause && !v.paused) v.pause();
        if (v.style.visibility !== 'hidden') { v.style.visibility = 'hidden'; v._pk = ''; }
      }
      for (const s of src.values()) if (s.scrub && s.scrubOn && !layers.some(L => L.p.it.src === s.path)) scrubOff(s);
      const bl = q('#stBlack');
      const op = cf ? cf.a.toFixed(3) : '0', bg = cf ? cf.c : '#000';
      if (bl.style.opacity !== op) bl.style.opacity = op;
      if (cf && bl.style.background !== bg) bl.style.background = bg;
      drawTf();
    }
    function placeVideo() { composeVideo(false); }
    /* ---------- zastavený obraz: rýchla kópia pri ťahaní, plná kvalita hneď, ako sa ťahanie zastaví ----------
       Klipy majú kľúčovú snímku každé 2 s, takže skok v pôvodnom 1440p súbore znamená rozbaliť až 120 snímok. Pri ťahaní preto
       obraz ukazuje malá kópia (kľúčová snímka každých 0,25 s) a pôvodné video skočí raz, na miesto, kde sa ťahanie zastavilo. */
    const s0scrub = it => { const s = src.get(it.src); return !!(s && s.scrubOn); };
    function scrubOff(s) { if (!s || !s.scrubOn) return; s.scrubOn = false; clearTimeout(s.scrubT); s.scrubV = null; if (s.scrub) { s.scrub._live = false; s.scrub.style.visibility = 'hidden'; s.scrub._pk = ''; } }
    function stillFrame(s, v, want, L, force) {
      const cur = v._want != null ? v._want : v.currentTime;
      const c = s && s.scrub;
      // bez kópie (alebo keď ten istý klip práve hrá v dvoch vrstvách): skáče rovno pôvodné video
      if (!c || (s.scrubOn && s.scrubV !== v) || layersNow.filter(x => x.p.it.src === s.path).length > 1) {
        if (Math.abs(cur - want) > 1e-3 || (force && v._want == null)) UI.smoothSeek(v, want);
        return;
      }
      if (!s.scrubOn && Math.abs(cur - want) <= 1e-3 && !(force && v._want == null)) return;
      const again = s.scrubOn;
      s.scrubOn = true; s.scrubV = v;
      if (!again || Math.abs(s.scrubW - want) > 1e-3) {
        s.scrubW = want; UI.smoothSeek(c, want);
        clearTimeout(s.scrubT);
        s.scrubT = setTimeout(() => {
          if (closed || playing || !s.scrubOn) return;
          const w = s.scrubW, done = () => {
            v.removeEventListener('seeked', done);
            if (closed || playing || !s.scrubOn || s.scrubW !== w || v.seeking) return;
            // plná snímka je hotová: ukáž ju a kópiu schovaj až potom, nech medzi nimi neblikne
            const f = () => { if (s.scrubOn && s.scrubW === w && !playing) scrubOff(s); };
            v.style.visibility = 'visible'; requestAnimationFrame(() => requestAnimationFrame(f));
          };
          v.addEventListener('seeked', done);
          if (!v.seeking && Math.abs(v.currentTime - w) < 1e-3) done(); else UI.smoothSeek(v, w);
        }, 130);
      }
      // kópia sa ukáže až s prvou správnou snímkou (dovtedy ostáva pôvodný obraz)
      placeLayer(c, L.p.it, L.st, L.z); c._pk = ''; v._pk = '';
      c.style.visibility = c._live ? 'visible' : 'hidden'; v.style.visibility = c._live ? 'hidden' : 'visible';
    }
    /* kópia sa vyrobí potichu na pozadí, až keď je projekt otvorený; bez nej editor funguje ako doteraz */
    async function makeScrub(s) {
      if (s.image || s.music || s.scrubAsk || !s.video || !P.items.some(i => i.src === s.path && i.kind === 'video')) return;
      s.scrubAsk = true;
      let px = null; try { px = s.video._proxy || await api.action('proxy', { path: s.path }); } catch (e) { s.scrubAsk = false; return; }
      if (!px || closed || !src.has(s.path)) return;
      const c = document.createElement('video'); c.preload = 'auto'; c.muted = true; c.playsInline = true; c.style.visibility = 'hidden'; c._orig = s.path; c.src = fileUrl(px);
      c.addEventListener('loadeddata', () => { if (!closed) { c._ok = true; s.scrub = c; } }, { once: true });
      c.addEventListener('seeked', () => { if (s.scrubOn && s.scrub === c && !c._live && !playing) { c._live = true; c.style.visibility = 'visible'; if (s.scrubV) s.scrubV.style.visibility = 'hidden'; } });
      vids.appendChild(c); s.scrubEl = c;
    }
    let scrubAskT = 0;
    function askScrub() { clearTimeout(scrubAskT); scrubAskT = setTimeout(async () => { for (const s of [...src.values()]) { if (closed) return; await makeScrub(s); } }, 1500); }
    /* ďalší klip na osi sa pripraví vopred (skočí na svoj začiatok, kým ho nevidno), takže na strihu obraz nečaká */
    function preroll(used) {
      for (const p of renderPlan()) {
        if (p.rs <= t || p.rs > t + 1.6) continue;
        const it = p.it, s = src.get(it.src); if (!s || s.image) continue;
        const A = prevAdj(it);
        if (A && A.src === it.src && Math.abs(A.out - it.in) < 0.04 && !ramped(A) && !ramped(it) && sp(A) === sp(it)) continue; // pokračuje bez skoku
        let v = assigned.get(it.id);
        if (v && v._dead) v = null;
        if (!v) { v = playerFor(s, used, null); if (!v || used.has(v)) continue; assigned.set(it.id, v); v._pre = null; }
        if (used.has(v)) continue;
        const w = srcAtRender(it, p.rs);
        if (v._pre !== it.id) { v._pre = it.id; if (!v.paused) v.pause(); if (Math.abs(v.currentTime - w) > 0.02) { v._want = null; v.currentTime = w; } }
        used.add(v); if (v.style.visibility !== 'hidden') { v.style.visibility = 'hidden'; v._pk = ''; }
      }
    }
    /* rámik úprav: čo sa upravuje (vybraný klip alebo text, ak je v tomto čase v obraze) */
    function tfTarget() {
      const it = inspIt && P.items.includes(inspIt) ? inspIt : null;
      if (!it || (it.kind !== 'video' && it.kind !== 'text')) return null;
      if (t < it.start - 1e-4 || t >= (it.kind === 'text' ? it.end : end(it)) - 1e-4) return null;
      return it;
    }
    /* poloha rámika v px rámu: stred, šírka, výška, otočenie (rovnaké výpočty ako vykreslenie) */
    function tfBox(it) {
      const fw = W * fk, fh = H * fk, T = clamp(t - it.start, 0, it.kind === 'text' ? it.end - it.start : len(it));
      const sc = KF.at(it, 'scale', T), r = KF.at(it, 'rot', T);
      if (it.kind === 'text') {
        const M = textMetrics(it, H), look = textLook(it);
        const bw = (look.box ? M.w + M.padX * 2 : M.w) + 16, bh = (look.box ? M.h + M.padY * 2 : M.h) + 12;
        return { cx: KF.at(it, 'x', T) * fw, cy: KF.at(it, 'y', T) * fh, w: bw * sc * fk, h: bh * sc * fk, r };
      }
      const s = src.get(it.src); if (!s) return null;
      const zz = clamp(it.zoom || 1, 1, 4), sw0 = s.width || 1920, sh0 = s.height || 1080;
      const k = fitMode(it) === 'cover' ? Math.max(fw * zz / sw0, fh * zz / sh0) : Math.min(fw * zz / sw0, fh * zz / sh0);
      const sw = sw0 * k, sh = sh0 * k, cw = Math.min(sw, fw), ch = Math.min(sh, fh);
      const x = (fw - cw) / 2 - (sw - cw) * (it.cx ?? 0.5), y = (fh - ch) / 2 - (sh - ch) * (it.cy ?? 0.5);
      // stred zdroja → priblíženie a otočenie okolo stredu rámu → posun
      const ex = x + sw / 2 - fw / 2, ey = y + sh / 2 - fh / 2, a = r * Math.PI / 180;
      const rx = (ex * Math.cos(a) - ey * Math.sin(a)) * sc, ry = (ex * Math.sin(a) + ey * Math.cos(a)) * sc;
      return { cx: fw / 2 + rx + KF.at(it, 'x', T) * fw, cy: fh / 2 + ry + KF.at(it, 'y', T) * fh, w: sw * sc, h: sh * sc, r };
    }
    function drawTf() {
      const o = q('#stTfo'); if (!o) return;
      const it = tfOn && !playing ? tfTarget() : null, b = it && tfBox(it);
      if (!b) { if (!o.hidden) o.hidden = true; return; }
      o.hidden = false;
      const bx = q('#stTfb');
      Object.assign(bx.style, { left: b.cx - b.w / 2 + 'px', top: b.cy - b.h / 2 + 'px', width: b.w + 'px', height: b.h + 'px', transform: `rotate(${b.r}deg)` });
      bx.classList.toggle('text', it.kind === 'text');
    }
    function applyMotion() { composeVideo(false); }
    let txtDrawn = false;
    function drawFrame() {
      const anyText = P.items.some(it => it.kind === 'text' && t >= it.start && t < it.end);
      drawTf();
      if (!anyText && !txtDrawn) return; // nič na kreslenie → plátno netreba čistiť každú snímku
      txtDrawn = anyText;
      const g = txtCv.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, txtCv.width, txtCv.height);
      const k = txtCv.width / W;
      g.setTransform(k, 0, 0, k, 0, 0);
      for (const it of textItems()) {
        if (t < it.start || t >= it.end || !String(it.text || '').trim()) continue;
        // pri úpravách (zastavené prehrávanie) je vybraný text vždy celý viditeľný, animácia beží len pri prehrávaní
        const a = !playing && sel.has(it.id) ? { op: 1, sc: 1, dy: 0 } : animAt(it, t, H);
        const T = t - it.start, ks = KF.at(it, 'scale', T), kr = KF.at(it, 'rot', T);
        const cx = KF.at(it, 'x', T) * W, cy = KF.at(it, 'y', T) * H + a.dy;
        g.save(); g.globalAlpha = a.op; g.translate(cx, cy); g.rotate(kr * Math.PI / 180); g.scale(a.sc * ks, a.sc * ks);
        const M = drawText(g, it, 0, 0, H);
        if (sel.has(it.id) && !playing && !tfOn) {
          const bw = (textLook(it).box ? M.w + M.padX * 2 : M.w) + 16, bh = (textLook(it).box ? M.h + M.padY * 2 : M.h) + 12;
          g.strokeStyle = '#ff9f0a'; g.lineWidth = 2 / k / ks; g.setLineDash([6 / k / ks, 4 / k / ks]); g.strokeRect(-bw / 2, -bh / 2, bw, bh);
        }
        g.restore();
      }
    }

    /* prehrávanie: hodiny editora riadia video aj všetky zvukové prvky */
    function audible(l) {
      if (!l) return false;
      const solo = P.lanes.some(x => x.kind === 'audio' && x.solo);
      return !l.mute && (!solo || l.solo);
    }
    /* prehrávač zvuku pre položku: hlavný prvok stopy, alebo ďalší, keď tú istú stopu toho istého klipu práve hrá iná položka
       (ten istý klip na hlavnej stope aj na vrstve, prekrývajúce sa kópie) — predtým hral v náhľade len jeden z nich */
    const itemAudio = new Map(); // id položky → jej prvok (aby si položky prvky každú snímku nevymieňali)
    const allAudio = s => [...s.audio.values(), ...[...(s.audioX || new Map()).values()].flat()];
    function audioFor(it, s, claimed) {
      let a = itemAudio.get(it.id);
      if (a && !a._dead && !claimed.has(a)) return a;
      const main = s.audio.get(it.ti); if (!main) return null;
      const extra = s.audioX.get(it.ti) || [];
      a = [main, ...extra].find(x => !claimed.has(x));
      if (!a && extra.length < 3) { a = new Audio(main.src); a.preload = 'auto'; s.audioX.set(it.ti, [...extra, a]); }
      if (a) itemAudio.set(it.id, a);
      return a || null;
    }
    function syncMedia(force) {
      if (closed) return;
      composeVideo(force);
      // zvuk: každý prvok (klip × stopa) hrá, keď je jeho položka pod hlavou
      const want = new Map(), claimed = new Set();
      for (const it of P.items) {
        if (it.kind !== 'audio' || t < it.start || t >= end(it)) continue;
        const l = lane(it.lane); if (!audible(l)) continue;
        const s = src.get(it.src); if (!s) continue;
        const a = audioFor(it, s, claimed); if (!a) continue;
        claimed.add(a);
        const D = len(it), Fi = fadeD(it, 'In'), Fo = fadeD(it, 'Out'), tt = t - it.start;
        let fade = 1;
        if (it.fadeIn && tt < Fi) fade *= tt / Fi;
        if (it.fadeOut && D - tt < Fo) fade *= (D - tt) / Fo;
        const pos = srcPos(it, tt), lvA = s.levels[s.tracks.findIndex(x => x.i === it.ti)], li = Math.floor(pos * 20);
        // hlasné miesto (teraz aj o chvíľu) → dá sa na ňom overiť Web Audio
        const loud = !!lvA && lvA[li] > 30 && lvA[li + 8] > 30 && lvA[li + 16] > 30;
        want.set(a, { pos, loud, rate: spAt(it, tt), vol: clamp((l.vol ?? 1) * KF.at(it, 'vol', tt) * fade, 0, 4) });
      }
      for (const s of src.values()) for (const a of allAudio(s)) {
        const w = want.get(a);
        if (w && playing) {
          const vv = w.vol * UI.pvol(), wg = waGain(a);
          if (wg) { if (a.volume !== 1) a.volume = 1; wg.gain.value = vv; } else a.volume = Math.min(1, vv);
          if (w.loud && wa().ok == null) waProbe(a.src, w.pos);
          if (a.playbackRate !== w.rate) a.playbackRate = w.rate;
          if (Math.abs(a.playbackRate - w.rate) > 0.01) a.playbackRate = w.rate;
          if (a.paused) { a.currentTime = w.pos; a.play().catch(() => { }); }
          else if (Math.abs(a.currentTime - w.pos) > 0.12) a.currentTime = w.pos;
        } else if (!a.paused) a.pause();
      }
    }
    function tick() {
      if (closed) return;
      raf = requestAnimationFrame(tick);
      t = t0 + (performance.now() - clock0) / 1000;
      const D = duration();
      // slučka In/Out: na konci úseku späť na jeho začiatok
      const lr = looping && ioRange();
      if (lr && t >= lr.b) { t = lr.a; assigned.clear(); t0 = t; clock0 = performance.now(); syncMedia(true); }
      else if (t >= D) { t = D; pause(); }
      syncMedia(false); drawFrame(); updHead(true);
    }
    let looping = false;
    /* prehrá označený úsek dokola (Shift+medzerník alebo tlačidlo v čipe In/Out) */
    function playLoop() {
      const r = ioRange();
      if (!r) { hint('Najprv si označ úsek (I a O)'); return; }
      if (playing && looping) { pause(); return; }
      if (playing) pause();
      looping = true; q('#stIOloop').classList.add('on');
      if (t < r.a - 1e-3 || t >= r.b - 0.03) t = r.a;
      play();
    }
    /* krátka ukážka (prechod, efekt): po čase zastaví, ale len to prehrávanie, ktoré sama spustila */
    let playNo = 0;
    function playFor(ms) { play(); const n = playNo; setTimeout(() => { if (playing && playNo === n) pause(); }, ms); }
    function play() {
      if (closed || playing || !P.items.length) return;
      if (pv) closePreview();
      if (t >= duration() - 0.03) t = 0;
      assigned.clear(); for (const L of layersNow) if (L.el.tagName === 'VIDEO') assigned.set(L.p.it.id, L.el);
      playing = true; playNo++; t0 = t; clock0 = performance.now();
      q('#stPlay').innerHTML = I.pause; root.classList.add('playing');
      syncMedia(true); tick();
    }
    function pause() {
      if (!playing) return;
      playing = false; cancelAnimationFrame(raf);
      looping = false; q('#stIOloop').classList.remove('on');
      q('#stPlay').innerHTML = I.play; root.classList.remove('playing');
      syncMedia(true); drawFrame(); persist();
      if (sel.size || trSel) renderInsp(); // hodnoty v inšpektore podľa miesta, kde sa zastavilo
    }
    function seek(x, keepPlaying = true) {
      t = clamp(x, 0, Math.max(0, duration())); assigned.clear();
      // hlava odišla z vybraného keyframu → výber keyframu zruš (posuvníky potom upravujú hodnotu na hlave)
      if (kfSel) { const ki = P.items.find(i => i.id === kfSel.id); if (!ki || Math.abs(ki.start + kfSel.t - t) > 0.02) kfSel = null; }
      if (playing && keepPlaying) { t0 = t; clock0 = performance.now(); }
      syncMedia(true); drawFrame(); updHead(false);
      if (!playing) inspSoon();
    }
    /* po posune hlavy ukáž v inšpektore hodnoty a keyframy z nového miesta (predtým ostali staré, kým sa na niečo nekliklo).
       Počas ťahania v inšpektore sa neprekresľuje, aby sa ťahaný prvok nestratil. */
    let inspT = 0, inspHold = false;
    function inspSoon() { clearTimeout(inspT); inspT = setTimeout(() => { if (!closed && !playing && !inspHold && inspIt && P.items.includes(inspIt)) renderInsp(); }, 90); }
    q('#stInsp').addEventListener('pointerdown', () => { inspHold = true; addEventListener('pointerup', () => setTimeout(() => { inspHold = false; const a = document.activeElement; if (a && (a.nodeName === 'BUTTON' || /^(range|checkbox)$/.test(a.type)) && q('#stInsp').contains(a)) a.blur(); }, 0), { once: true }); }, true);
    function updHead(follow) {
      const x = t * pps;
      headEl.style.transform = `translate3d(${x}px,0,0)`;
      // len hodnota textu (nový textový uzol by každú snímku prepočítal štýly a rozloženie celého editora)
      const txt = tc(t), tn = timeEl.firstChild; if (tn.data !== txt) tn.data = txt;
      updKeyCtl();
      if (ge) geHead();
      if (fsFill && document.fullscreenElement === stage) { const dd = duration(); fsFill.style.width = (dd ? Math.min(100, t / dd * 100) : 0) + '%'; }
      if (follow) {
        if (x > sx + viewW - 40 && !viewAnim) glideSX(x - 80);
      }
    }

    /* ---------- časová os ---------- */
    function fitZoom(smooth) {
      const D = Math.max(10, duration() * 1.08);
      viewW = scroll.clientWidth;
      const vw = Math.max(200, viewW - 20), p1 = clamp(vw / D, 2, 400);
      q('#stZoom').value = String(Math.round(Math.log(p1 / 2) / Math.log(200) * 100)); fillRange(q('#stZoom'));
      // plynule (skratka Z): pevný bod sa vyberie tak, aby os skončila na začiatku
      if (smooth && !calm() && Math.abs(p1 - pps) > 0.01) { const at = sx / (pps - p1); zoomTo(p1, at, at * p1); return; }
      stopView(); pps = p1; renderTimeline();
      if (smooth) setSX(0, true);
    }
    function setZoom(v, anchorX) {
      const ax = anchorX ?? viewW / 2;
      zoomTo(clamp(2 * Math.pow(200, v / 100), 2, 400), (sx + ax) / pps, ax);
    }
    /* ---------- pohyb pohľadu na os (priblíženie, posun): cieľ sa len zmení a pohľad k nemu plynulo dobehne ----------
       Polohy na osi sú v CSS násobky premennej --pps, takže priblíženie nič neprerába: zmení sa jedno číslo a prekreslia plátna. */
    let viewW = 0, viewAnim = null;
    function stopView() { if (viewAnim) { cancelAnimationFrame(viewAnim.raf); viewAnim = null; } }
    function animView(o) {
      const raf0 = viewAnim && viewAnim.raf; let last = viewAnim ? viewAnim.last : performance.now();
      if (raf0) cancelAnimationFrame(raf0);
      viewAnim = { ...o, last, raf: 0 };
      const step = now => {
        const a = viewAnim; if (!a || closed) return;
        const k = 1 - Math.exp(-Math.min(50, Math.max(1, now - a.last)) / a.tau); a.last = now;
        let fin;
        if (a.pps != null) {
          const l = Math.log(a.pps / pps); fin = Math.abs(l) < 0.002;
          pps = fin ? a.pps : pps * Math.exp(l * k);
          applyPps(); setSX(a.at * pps - a.ax, true, true);
        } else {
          const d = clamp(a.sx, 0, maxSX()) - sx; fin = Math.abs(d) < 0.5;
          setSX(fin ? sx + d : sx + d * k, true, true);
        }
        if (fin) viewAnim = null; else a.raf = requestAnimationFrame(step);
      };
      viewAnim.raf = requestAnimationFrame(step);
    }
    function zoomTo(p, at, ax) {
      if (calm()) { stopView(); pps = p; applyPps(); setSX(at * pps - ax, true); return; }
      animView({ pps: p, at, ax, tau: 55 });
    }
    function glideSX(x) { if (calm()) { setSX(x, true); return; } animView({ sx: x, tau: 70 }); }
    /* zmena mierky: šírka obsahu, premenná pre polohy, hlava a pravítko */
    function applyPps() {
      canvas.style.setProperty('--pps', pps + 'px');
      contentW = Math.ceil(Math.max(duration() + 30, viewW / pps) * pps);
      canvas.style.width = contentW + 'px';
      headEl.style.transform = `translate3d(${t * pps}px,0,0)`;
    }
    const pxAt = s => `calc(var(--pps) * ${+s.toFixed(5)})`;
    // vnútri položky v percentách jej dĺžky: pri priblížení sa tak prepočítajú len položky, nie ich obsah
    const pcAt = (T, it) => `${+(T / (len(it) || 1) * 100).toFixed(4)}%`, pcLen = (d, it) => `max(6px, ${pcAt(d, it)})`;
    const pxLen = (s, min) => `max(${min}px, calc(var(--pps) * ${+s.toFixed(5)}))`;
    /* ---------- In / Out: úsek na export ----------
       P.io = { a, b } (čas osi); každý koniec môže chýbať (a → 0, b → koniec osi). Je v histórii aj v projekte. */
    let ioShown = false;
    function ioRange() {
      const io = P.io; if (!io || (io.a == null && io.b == null)) return null;
      const D = duration(), a = clamp(io.a ?? 0, 0, D), b = clamp(io.b ?? D, 0, D);
      return b - a >= 0.1 ? { a, b, full: a < 0.01 && b > D - 0.01 } : null;
    }
    function setIO(which, time) {
      const io = { a: null, b: null, ...(P.io || {}) };
      const D = duration(); time = clamp(time, 0, D);
      io[which] = time;
      // In za Out (alebo naopak): druhý koniec zahoď, nech sa dá úsek „preklikať“ odznova
      if (io.a != null && io.b != null && io.b - io.a < 0.1) io[which === 'a' ? 'b' : 'a'] = null;
      P.io = io; commit(); renderIO();
      hint(`${which === 'a' ? 'In' : 'Out'} ${tc(time)}`);
    }
    function clearIO() { if (!P.io) return; P.io = null; commit(); renderIO(); hint('In/Out zrušené'); }
    /* ---------- uložené úseky: P.ranges = [{ id, a, b }] — z dlhého záznamu viac videí naraz ---------- */
    const rgWord = n => n === 1 ? 'úsek' : n < 5 ? 'úseky' : 'úsekov';
    function rangesFor() {
      const D = duration();
      return (P.ranges || []).map(r => ({ ...r, a: clamp(r.a, 0, D), b: clamp(r.b, 0, D) })).filter(r => r.b - r.a >= 0.1).sort((x, y) => x.a - y.a);
    }
    const rgNo = id => rangesFor().findIndex(r => r.id === id) + 1;
    function addRange() {
      const r = ioRange();
      if (!r) { hint('Najprv si označ úsek (I a O)'); return; }
      P.ranges = P.ranges || [];
      const ed = P.io.rid && P.ranges.find(x => x.id === P.io.rid);
      let id;
      if (ed) { ed.a = r.a; ed.b = r.b; id = ed.id; }
      else { id = uid(); P.ranges.push({ id, a: r.a, b: r.b }); }
      P.io = null; // ďalší úsek sa značí odznova
      commit(); renderIO();
      hint(ed ? `Úsek ${rgNo(id)} upravený` : `Úsek ${rgNo(id)} uložený · spolu ${P.ranges.length}, exportuješ ich naraz`);
    }
    function loadRange(id) {
      const r = (P.ranges || []).find(x => x.id === id); if (!r) return;
      P.io = { a: r.a, b: r.b, rid: r.id }; commit(); renderIO(); seek(r.a);
      hint(`Úsek ${rgNo(id)} · uprav In/Out a ulož (P)`);
    }
    function deleteRange(id) {
      P.ranges = (P.ranges || []).filter(x => x.id !== id);
      if (P.io && P.io.rid === id) delete P.io.rid;
      commit(); renderIO(); hint('Úsek odstránený');
    }
    const ptAnchor = e => ({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }), contains: () => false, classList: { contains: () => false, add() { }, remove() { } } });
    function rangeMenu(anchor) {
      const rs = rangesFor(); if (!rs.length) return;
      menu(anchor, [{ head: `Uložené úseky (${rs.length})` }, ...rs.map((r, i) => ({ label: `${i + 1} · ${tShort(r.a)}–${tShort(r.b)} · ${tc(r.b - r.a)}`, v: 'load:' + r.id, checked: !!(P.io && P.io.rid === r.id) })),
        { sep: true }, { label: 'Exportovať všetky…', v: 'exp' }, { label: 'Odstrániť všetky úseky', v: 'clear' }], pick => {
        if (pick.v.startsWith('load:')) loadRange(pick.v.slice(5));
        else if (pick.v === 'exp') exportDialog();
        else if (pick.v === 'clear') { P.ranges = []; if (P.io) delete P.io.rid; commit(); renderIO(); hint('Úseky odstránené'); }
      });
    }
    function renderRanges() {
      $$('.st-rg', ruler).forEach(x => x.remove());
      const rs = rangesFor(), chip = q('#stRgchip');
      chip.hidden = !rs.length;
      chip.textContent = `${rs.length} ${rgWord(rs.length)}`;
      q('#stIOadd').title = P.io && P.io.rid ? `Uložiť zmeny úseku ${rgNo(P.io.rid)} (P)` : 'Uložiť úsek do zoznamu (P) · všetky sa dajú vyexportovať naraz';
      rs.forEach((r, i) => {
        const el = document.createElement('div');
        el.className = 'st-rg' + (P.io && P.io.rid === r.id ? ' ed' : '');
        el.style.left = pxAt(r.a); el.style.width = pxLen(r.b - r.a, 4);
        el.innerHTML = `<b>${i + 1}</b>`;
        el.title = `Úsek ${i + 1} · ${tShort(r.a)}–${tShort(r.b)} · klik = upraviť, pravý klik = menu`;
        el.addEventListener('pointerdown', e => { e.stopPropagation(); });
        el.addEventListener('click', e => { e.stopPropagation(); loadRange(r.id); });
        el.addEventListener('contextmenu', e => {
          e.preventDefault(); e.stopPropagation();
          menu(ptAnchor(e), [{ label: 'Upraviť (načítať do In/Out)', v: 'load' }, { label: 'Prehrať dokola', v: 'loop' }, { sep: true }, { label: 'Odstrániť úsek', v: 'del' }], pick => {
            if (pick.v === 'load') loadRange(r.id);
            else if (pick.v === 'loop') { loadRange(r.id); playLoop(); }
            else if (pick.v === 'del') deleteRange(r.id);
          });
        });
        ruler.appendChild(el);
      });
    }
    function renderIO() {
      renderRanges();
      const io = P.io, has = !!(io && (io.a != null || io.b != null));
      q('#stIOchip').hidden = !has; q('.st-tlbar').classList.toggle('io', has); q('#stIOdim').hidden = !has;
      const old = ruler.querySelector('.st-io'); if (old) old.remove();
      const fresh = has && !ioShown; ioShown = has;
      placeIO();
      if (!has) return;
      const band = document.createElement('div');
      band.className = 'st-io' + (fresh ? ' new' : '');
      // oba úchyty vždy (aj keď je nastavený len In: Out je na konci osi a dá sa potiahnuť)
      band.innerHTML = `<i class="st-ioh in${io.a == null ? ' auto' : ''}" data-io="a" title="In · ťahaj pre posun"></i><i class="st-ioh out${io.b == null ? ' auto' : ''}" data-io="b" title="Out · ťahaj pre posun"></i>`;
      ruler.appendChild(band);
      placeIO();
      $$('.st-ioh', band).forEach(h => h.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.stopPropagation(); e.preventDefault();
        const w = h.dataset.io, before = JSON.stringify(P.io);
        h.setPointerCapture(e.pointerId);
        // prichytávanie: prehrávacia hlava, začiatky a konce klipov, začiatok a koniec osi
        const pts = [t, 0, duration(), ...P.items.flatMap(i => [i.start, end(i)])];
        const move = ev => {
          let x = clamp(timeAt(ev.clientX), 0, duration());
          if (snapOn && !ev.altKey) { const sn = snapTo(x, pts, false); if (sn.hit != null) { x = sn.t; showSnap(x); } else showSnap(null); }
          const o = P.io; if (!o) return;
          if (w === 'a') o.a = Math.max(0, Math.min(x, (o.b ?? duration()) - 0.1)); else o.b = Math.max(x, (o.a ?? 0) + 0.1);
          placeIO(); // len polohy — pás sa nesmie prerobiť, inak úchyt stratí ťahanie
        };
        const up = () => {
          h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
          showSnap(null);
          if (JSON.stringify(P.io) !== before) { commit(); renderIO(); }
        };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      }));
    }
    /* polohy pásu, stmavenia a text v čipe podľa P.io (volá sa aj počas ťahania) */
    function placeIO() {
      const io = P.io, D = duration();
      q('#stIn').classList.toggle('on', !!(io && io.a != null));
      q('#stOut').classList.toggle('on', !!(io && io.b != null));
      if (!io || (io.a == null && io.b == null)) return;
      const a = clamp(io.a ?? 0, 0, D), b = Math.max(a, clamp(io.b ?? D, 0, D));
      q('#stIOlen').textContent = `${tShort(a)} – ${tShort(b)} · ${tc(b - a)}`;
      const dim = q('#stIOdim');
      dim.firstElementChild.style.width = pxAt(a);
      dim.lastElementChild.style.left = pxAt(b);
      const band = ruler.querySelector('.st-io');
      if (band) { band.style.left = pxAt(a); band.style.width = pxAt(Math.max(0, b - a)); }
    }
    function rulerStep() { const want = 90 / pps; return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s >= want) || 600; }
    function renderTimeline() {
      marksMemo.clear();
      if (!viewW) viewW = scroll.clientWidth;
      applyPps();
      setSX(sx, false, true);
      renderIO();
      const RW = rows();
      const msBtns = (k, id, mute, solo, nm) => `<button class="st-ms${mute ? ' on' : ''}" data-${k}mute="${esc(id)}" title="Stlmiť" aria-label="Stlmiť ${esc(nm)}">M</button><button class="st-ms solo${solo ? ' on' : ''}" data-${k}solo="${esc(id)}" title="Počúvať len toto" aria-label="Sólo ${esc(nm)}">S</button>`;
      Morph(heads, `<div class="st-hr"></div>` + RW.map(r => {
        if (r.grp) {
          const allMute = r.lanes.every(x => x.mute), anySolo = r.lanes.some(x => x.solo), on = r.lanes.some(audible);
          return `<div class="st-lh grp${on ? '' : ' off'}${r.open ? ' open' : ''}" style="height:${LANE_H.audio}px" data-grp="${esc(r.grp)}" title="${esc(r.lanes.map(x => x.name + (x.mute ? ' (stlmené)' : '')).join(', '))}">
            <button type="button" class="st-gx" data-gopen="${esc(r.grp)}" aria-label="${r.open ? 'Zbaliť' : 'Rozbaliť'} stopy" aria-expanded="${r.open}">${IC.chev}</button>
            <span title="${esc(r.grp === 'v' ? 'Zvuk hlavného videa' : 'Zvuk z ' + ((lane(r.grp) || {}).name || 'vrstvy'))}">${esc(grpName(r.grp))}</span><small>${r.lanes.some(x => x.mute) && !allMute ? r.lanes.filter(x => !x.mute).length + '/' : ''}${r.lanes.length}</small>${msBtns('g', r.grp, allMute, anySolo, grpName(r.grp))}</div>`;
        }
        const l = r.lane, h = LANE_H[l.kind];
        if (r.sub) return `<div class="st-lh sub${audible(l) ? '' : ' off'}" style="height:${h}px" data-lane="${esc(l.id)}"><i style="background:${l.c}"></i><span title="${esc(l.name)}">${esc(l.name)}</span>${msBtns('', l.id, l.mute, l.solo, l.name)}</div>`;
        if (l.kind !== 'audio') return `<div class="st-lh" style="height:${h}px" data-lane="${esc(l.id)}"${l.kind === 'video' && l.id !== 'v' ? ' title="Vrstva nad hlavným videom · pravý klik = premenovať, odstrániť"' : ''}><i style="background:${l.kind === 'video' ? 'var(--blue)' : 'var(--lilac)'}"></i><span>${esc(l.name)}</span>${l.kind === 'video' && l.id !== 'v' ? `<em>${layerOf(l.id) + 1}</em>` : ''}</div>`;
        return `<div class="st-lh${audible(l) ? '' : ' off'}" style="height:${h}px" data-lane="${esc(l.id)}">
          <i style="background:${l.c}"></i><span title="${esc(l.name)}">${esc(l.name)}</span>
          <button class="st-ms${l.mute ? ' on' : ''}" data-mute="${esc(l.id)}" title="Stlmiť stopu" aria-label="Stlmiť ${esc(l.name)}">M</button>
          <button class="st-ms solo${l.solo ? ' on' : ''}" data-solo="${esc(l.id)}" title="Počúvať len túto stopu" aria-label="Sólo ${esc(l.name)}">S</button>
        </div>`;
      }).join('') + `<button type="button" class="st-addlane" id="stAddLane" title="Pridať video vrstvu alebo zvukovú stopu">${IC.trAdd}<span>Stopa</span></button>`);
      q('#stAddLane').onclick = e => menu(e.currentTarget, [{ label: 'Video stopa (vrstva navrch)', v: 'video' }, { label: 'Textová stopa (viac textov naraz)', v: 'text' }, { label: 'Zvuková stopa', v: 'audio' }], pick => addLane(pick.v));
      // položky sú ľahké DOM prvky (výber, ťahanie, popis); obsah (náhľady, priebeh zvuku) kreslí plátno stopy
      Morph(lanesEl, RW.map(r => r.grp
        ? `<div class="st-lane audio grp${r.lanes.some(audible) ? '' : ' off'}" style="height:${LANE_H.audio}px" data-grp="${esc(r.grp)}"><canvas class="st-lc" data-keep></canvas>${blocks(r.grp).map(blockHtml).join('')}</div>`
        : `<div class="st-lane ${r.lane.kind}${r.sub ? ' sub' : ''}${r.lane.kind === 'audio' && !audible(r.lane) ? ' off' : ''}" style="height:${LANE_H[r.lane.kind]}px" data-lane="${esc(r.lane.id)}"><canvas class="st-lc" data-keep></canvas>${itemsOn(r.lane.id).map(itemHtml).join('')}${r.lane.kind === 'video' ? transMarks(r.lane.id) : ''}</div>`).join(''));
      $$('[data-gopen]', heads).forEach(b => b.onclick = () => toggleGroup(b.dataset.gopen));
      $$('.st-lh.grp', heads).forEach(h => h.ondblclick = e => { if (!e.target.closest('button')) toggleGroup(h.dataset.grp); });
      const grpLanes = g => P.lanes.filter(x => x.grp === g);
      $$('[data-gmute]', heads).forEach(b => b.onclick = () => { const ls = grpLanes(b.dataset.gmute), m = !ls.every(x => x.mute); for (const x of ls) x.mute = m; commit(); renderTimeline(); renderInsp(); syncMedia(true); });
      $$('[data-gsolo]', heads).forEach(b => b.onclick = () => { const ls = grpLanes(b.dataset.gsolo), v = !ls.some(x => x.solo); for (const x of ls) x.solo = v; commit(); renderTimeline(); renderInsp(); syncMedia(true); });
      $$('.st-lh[data-lane]', heads).forEach(h => h.oncontextmenu = e => {
        e.preventDefault();
        const l = lane(h.dataset.lane); if (!l) return;
        const its = [], fixed = l.id === 'v' || l.id === 't';
        if (!fixed) its.push({ label: 'Premenovať', v: 'ren' });
        if (l.kind === 'video') its.push({ label: 'Pridať video stopu nad', v: 'addv' });
        else if (l.kind === 'text') its.push({ label: 'Pridať textovú stopu', v: 'addt' });
        else its.push({ label: 'Pridať zvukovú stopu', v: 'adda' });
        if (!fixed) its.push({ sep: true }, { label: itemsOn(l.id).length ? 'Odstrániť stopu (najprv ju vyprázdni)' : 'Odstrániť stopu', v: 'del', disabled: !!itemsOn(l.id).length });
        menu(ptAnchor(e), its, pick => { if (pick.v === 'ren') renameLane(l.id); else if (pick.v === 'addv') addLane('video'); else if (pick.v === 'addt') addLane('text'); else if (pick.v === 'adda') addLane('audio'); else if (pick.v === 'del') removeLane(l.id); });
      });
      $$('.st-lh[data-lane] span', heads).forEach(sp0 => sp0.ondblclick = () => { const id = sp0.parentElement.dataset.lane; if (id !== 'v' && id !== 't') renameLane(id); });
      $$('[data-mute]', heads).forEach(b => b.onclick = () => { const l = lane(b.dataset.mute); l.mute = !l.mute; commit(); renderTimeline(); renderInsp(); syncMedia(true); });
      $$('[data-solo]', heads).forEach(b => b.onclick = () => { const l = lane(b.dataset.solo); l.solo = !l.solo; commit(); renderTimeline(); renderInsp(); syncMedia(true); });
      updHead(false);
      q('#stDur').textContent = tc(duration());
      drawLanes();
    }
    /* značky na strihoch medzi susednými klipmi: klik = prechod */
    function transMarks(laneId) {
      return itemsOn(laneId).filter(B => prevAdj(B)).map(B => {
        const tr = transOf(B), on = !!tr, w = on ? tr.d : 0;
        // úchyty na okrajoch pásu prechodu: ťahaním sa prechod predĺži alebo skráti (vždy súmerne okolo strihu)
        const hx = pxLen(w / 2, 12), x0 = pxAt(B.start);
        const grips = on ? `<i class="st-trh l" data-key="${B.id}l" data-tb="${B.id}" style="left:calc(${x0} - ${hx})" title="Ťahaj: dĺžka prechodu"></i><i class="st-trh r" data-key="${B.id}r" data-tb="${B.id}" style="left:calc(${x0} + ${hx})" title="Ťahaj: dĺžka prechodu"></i>` : '';
        return `<div class="st-trw${on ? ' on' : ''}${trSel === B.id ? ' sel' : ''}" data-tw="${B.id}" style="left:${x0};width:${pxAt(w)}"></div>${grips}<button type="button" class="st-tr${on ? ' on' : ''}${trSel === B.id ? ' sel' : ''}" data-key="${B.id}b" data-tb="${B.id}" style="left:${x0}" title="${on ? 'Prechod: ' + TRANS[tr.type].l : 'Pridať prechod'}" aria-label="Prechod">${on ? IC.trOn : IC.trAdd}</button>`;
      }).join('');
    }
    /* blok zbalenej zvukovej skupiny: vyzerá ako jedna položka, nesie všetky stopy klipu */
    function blockHtml(b) {
      const it = b.items[0], x = pxAt(b.start), w = pxLen(b.end - b.start, 3);
      const off = it.src && offline.has(it.src), on = b.items.some(i => sel.has(i.id));
      const fades = `${it.fadeIn ? `<i class="fi" style="width:${pcLen(fadeD(it, 'In'), it)}"></i>` : ''}${it.fadeOut ? `<i class="fo" style="width:${pcLen(fadeD(it, 'Out'), it)}"></i>` : ''}`;
      const names = b.items.map(i => (lane(i.lane) || {}).name).filter(Boolean).join(', ');
      return `<div class="st-item audio blk${on ? ' sel' : ''}${off ? ' offline' : ''}" data-id="${it.id}" data-blk="${b.items.map(i => i.id).join(',')}" style="left:${x};width:${w}" title="${esc(names)} · Alt + klik = len zvuk, dvojklik na hlavičku = rozbaliť">${fades}<span class="st-il">${off ? 'Chýba' : ''}</span><b class="st-e l"></b><b class="st-e r"></b></div>`;
    }
    function itemHtml(it) {
      const x = pxAt(it.start), w = pxLen(len(it), 3);
      const s = src.get(it.src), l = lane(it.lane);
      let label = '';
      const off = it.src && offline.has(it.src);
      if (it.kind === 'video') label = (off ? 'Chýba: ' : '') + srcName(it.src) + (ramped(it) ? ' · speed ramp' : sp(it) !== 1 ? ` · ${String(sp(it)).replace('.', ',')}×` : '');
      else if (it.kind === 'audio') label = off ? 'Chýba' : l && l.music ? srcName(it.src) || 'Hudba' : '';
      else label = String(it.text || '').replace(/\n/g, ' ') || 'Text';
      const fades = `${it.fadeIn ? `<i class="fi" style="width:${pcLen(fadeD(it, 'In'), it)}"></i>` : ''}${it.fadeOut ? `<i class="fo" style="width:${pcLen(fadeD(it, 'Out'), it)}"></i>` : ''}`;
      const kfs = kTimes(it).map(T => `<i class="st-kfd${kfSel && kfSel.id === it.id && Math.abs(kfSel.t - T) < 1 / 120 ? ' on' : ''}" data-kt="${T}" style="left:${pcAt(T, it)}" title="Keyframe ${tc(it.start + T)} · ťahaj pre posun, klik = skok"></i>`).join('');
      const ld = loadingIds.has(it.id);
      if (ld) label = srcName(it.src);
      const mks = markTimes(it).map(T => `<i class="st-mk" style="left:${pcAt(T, it)}" title="Značka z nahrávania · ↑ ↓ skáče po značkách a strihoch"></i>`).join('');
      return `<div class="st-item ${it.kind}${sel.has(it.id) ? ' sel' : ''}${kfs ? ' haskf' : ''}${off ? ' offline' : ''}${ld ? ' loading' : ''}" data-id="${it.id}" style="left:${x};width:${w}"${off ? ` title="Súbor sa nedá otvoriť: ${esc(it.src)}"` : ''}>${fades}<span class="st-il">${esc(label)}</span>${mks}${kfs}<b class="st-e l"></b><b class="st-e r"></b></div>`;
    }
    /* kreslenie obsahu stôp: len viditeľná časť (šírka okna), takže zoom ani dĺžka nič nestoja */
    let drawQ = 0;
    function requestDraw() { if (!drawQ && !closed) drawQ = requestAnimationFrame(() => { drawQ = 0; drawLanes(); }); }
    /* pravítko: len popisky okolo viditeľnej časti (hodinový záznam pri veľkom priblížení by ich mal tisíce) */
    let rulerSig = '';
    function drawRuler() {
      const step = rulerStep(), page = Math.max(1, Math.ceil(viewW / pps / step)), p0 = Math.floor(sx / pps / step / page);
      const a = Math.max(0, (p0 - 1) * page), b = Math.min(Math.floor(contentW / pps / step), (p0 + 3) * page);
      const sig = `${step}|${a}|${b}`; if (sig === rulerSig) return; rulerSig = sig;
      const lbl = x => step < 1 ? `${Math.floor(x / 60)}:${(x % 60).toFixed(1).padStart(4, '0')}` : tShort(x);
      let r = ''; for (let i = a; i <= b; i++) r += `<span data-key="${i * step}" style="left:${pxAt(i * step)}">${lbl(i * step)}</span>`;
      Morph(ticks, r);
    }
    const themeC = {};
    let themeKey = '';
    function readTheme() {
      const k = document.documentElement.dataset.scheme || '';
      if (k === themeKey && themeC['--ink']) return; themeKey = k;
      const cs = getComputedStyle(root);
      for (const k of ['--blue', '--lilac', '--ink', '--well']) themeC[k] = cs.getPropertyValue(k).trim();
    }
    function mixHex(a, b, f) { // a*f + b*(1-f), hex #rrggbb
      const p = h => { h = (h || '#000').replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) || 0); };
      const A = p(a), B = p(b); return `rgb(${A.map((v, i) => Math.round(v * f + B[i] * (1 - f))).join(',')})`;
    }
    /* plynulé presuny: pred zmenou si zapamätaj polohy, po nej položky 260 ms doplávajú (plátno aj DOM) */
    let glide = null;
    const startsNow = () => new Map(P.items.map(i => [i.id, i.start]));
    function glideFrom(before) {
      const from = new Map();
      for (const it of P.items) { const b = before.get(it.id); if (b != null && Math.abs(b - it.start) > 1e-3) from.set(it.id, b); }
      if (!from.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      glide = { from, t0: performance.now(), D: 280 };
      const step = () => {
        if (!glide || closed) return;
        const p = Math.min(1, (performance.now() - glide.t0) / glide.D);
        for (const [id, b] of glide.from) { const it = P.items.find(i => i.id === id); if (it) nodesOf(id).forEach(n => { if (!n.dataset.blk) n.style.left = pxAt(dispStart(it)); }); }
        drawLanes();
        if (p < 1) requestAnimationFrame(step); else { glide = null; drawLanes(); }
      };
      requestAnimationFrame(step);
    }
    const easeG = p => 1 - Math.pow(1 - p, 3);
    function dispStart(it) {
      if (!glide || !glide.from.has(it.id)) return it.start;
      const p = Math.min(1, (performance.now() - glide.t0) / glide.D);
      const b = glide.from.get(it.id); return b + (it.start - b) * easeG(p);
    }
    function drawLanes() {
      if (closed) return;
      readTheme();
      drawRuler();
      const x0 = sx, vw = Math.max(1, viewW - 16), dpr = devicePixelRatio || 1;
      const t0v = x0 / pps, t1v = (x0 + vw) / pps;
      for (const laneEl of lanesEl.children) {
        if (laneEl.dataset.grp) { drawGroup(laneEl, x0, vw, dpr, t0v, t1v); continue; }
        const l = lane(laneEl.dataset.lane); if (!l) continue;
        const cv = laneEl.querySelector('.st-lc'); if (!cv) continue;
        const h = LANE_H[l.kind];
        if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(vw * dpr); cv.height = Math.round(h * dpr); cv.style.width = vw + 'px'; cv.style.height = h + 'px'; }
        cv.style.transform = `translate3d(${x0}px,0,0)`;
        const g = cv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, vw, h);
        const base = l.kind === 'video' ? themeC['--blue'] : l.kind === 'text' ? themeC['--lilac'] : l.c;
        const body = mixHex(base, themeC['--ink'], l.kind === 'audio' ? 0.22 : 0.32);
        for (const it of itemsOn(l.id)) {
          const ds = dispStart(it), e = ds + len(it); if (e < t0v || ds > t1v) continue;
          const X = ds * pps - x0, Wd = Math.max(3, len(it) * pps), y = 2, H2 = h - 4;
          g.save();
          g.beginPath(); g.roundRect(X + 1, y, Math.max(1, Wd - 2), H2, 6); g.clip();
          g.fillStyle = body; g.fillRect(X, y, Wd, H2);
          const vx0 = Math.max(X, 0), vx1 = Math.min(X + Wd, vw);
          const s = src.get(it.src);
          if (it.kind === 'video' && s && s.thumbs.length && s.thumbW) {
            const tw = s.thumbW * H2 / 54;
            const k0 = Math.max(0, Math.floor((vx0 - X) / tw)), k1 = Math.ceil((vx1 - X) / tw);
            g.globalAlpha = 0.9;
            for (let k = k0; k < k1; k++) {
              const tt = srcPos(it, k * tw / pps);
              const fi = clamp(Math.floor(tt / (s.duration || 1) * (s.thumbN || s.thumbs.length)), 0, s.thumbs.length - 1);
              const im = s.thumbs[fi] || s.thumbs.find(Boolean);
              if (im) g.drawImage(im, X + k * tw, y, tw, H2);
            }
          } else if (it.kind === 'audio' && s) {
            const lv = s.levels[s.tracks.findIndex(x => x.i === it.ti)];
            g.fillStyle = base; g.globalAlpha = 0.6;
            if (!lv) g.fillRect(vx0, y + H2 / 2 - 1, vx1 - vx0, 2);
            else {
              const per = Math.max(1, Math.ceil(3 / pps * 20 * (ramped(it) ? 4 : sp(it))));
              for (let px = Math.floor(vx0 - X); px < vx1 - X; px += 3) {
                const i = Math.floor(srcPos(it, px / pps) * 20);
                let pk = 0; for (let j = i; j < i + per; j++) pk = Math.max(pk, lv[j] || 0);
                // decibelová mierka (-42 dB … 0 dB) ako v strihových programoch, tiché stopy nezaniknú
                const db = 20 * Math.log10(Math.max(pk / 255, 1e-4)), bh = Math.max(1, clamp((db + 42) / 42, 0, 1) * (H2 - 6));
                g.fillRect(X + px, y + (H2 - bh) / 2, 2, bh);
              }
            }
          }
          g.restore();
        }
      }
    }
    /* priebeh zvuku jednej položky do plátna (decibelová mierka) */
    function drawWave(g, it, s, X, y, H2, vx0, vx1, alpha) {
      const lv = s.levels[s.tracks.findIndex(x => x.i === it.ti)];
      g.globalAlpha = alpha;
      if (!lv) { g.fillRect(vx0, y + H2 / 2 - 1, vx1 - vx0, 2); return; }
      const per = Math.max(1, Math.ceil(3 / pps * 20 * (ramped(it) ? 4 : sp(it))));
      for (let px = Math.floor(vx0 - X); px < vx1 - X; px += 3) {
        const i = Math.floor(srcPos(it, px / pps) * 20);
        let pk = 0; for (let j = i; j < i + per; j++) pk = Math.max(pk, lv[j] || 0);
        const db = 20 * Math.log10(Math.max(pk / 255, 1e-4)), bh = Math.max(1, clamp((db + 42) / 42, 0, 1) * (H2 - 6));
        g.fillRect(X + px, y + (H2 - bh) / 2, 2, bh);
      }
    }
    /* zbalená skupina: každý klip ako jeden blok, priebehy všetkých jeho stôp cez seba (každá vo farbe svojej stopy) */
    function drawGroup(laneEl, x0, vw, dpr, t0v, t1v) {
      const cv = laneEl.querySelector('.st-lc'); if (!cv) return;
      const h = LANE_H.audio;
      if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(vw * dpr); cv.height = Math.round(h * dpr); cv.style.width = vw + 'px'; cv.style.height = h + 'px'; }
      cv.style.transform = `translate3d(${x0}px,0,0)`;
      const g = cv.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, vw, h);
      const body = mixHex('#8e8e93', themeC['--ink'], 0.2), y = 2, H2 = h - 4;
      for (const b of blocks(laneEl.dataset.grp)) {
        if (b.end < t0v || b.start > t1v) continue;
        const X = b.start * pps - x0, Wd = Math.max(3, (b.end - b.start) * pps);
        g.save(); g.beginPath(); g.roundRect(X + 1, y, Math.max(1, Wd - 2), H2, 6); g.clip();
        g.fillStyle = body; g.fillRect(X, y, Wd, H2);
        const vx0 = Math.max(X, 0), vx1 = Math.min(X + Wd, vw);
        for (const it of b.items) {
          const l = lane(it.lane), s = src.get(it.src); if (!l || !s) continue;
          const Xi = dispStart(it) * pps - x0;
          g.fillStyle = l.c; drawWave(g, it, s, Xi, y, H2, Math.max(vx0, Xi), Math.min(vx1, Xi + len(it) * pps), audible(l) ? 0.55 : 0.15);
        }
        g.restore();
      }
    }
    /* polohy uzlov položiek počas ťahania: samotné položky aj bloky zbaleného zvuku (rozsah všetkých ich stôp) */
    function placeNodes(moving) {
      const ids = new Set([...moving].map(m => m.id));
      for (const n of lanesEl.querySelectorAll('.st-item[data-id]')) {
        if (n.dataset.blk) {
          const its = n.dataset.blk.split(',').map(id => P.items.find(i => i.id === id)).filter(Boolean);
          if (!its.some(i => ids.has(i.id))) continue;
          const a = Math.min(...its.map(i => i.start)), b = Math.max(...its.map(end));
          n.style.left = pxAt(a); n.style.width = pxLen(b - a, 3);
        } else if (ids.has(n.dataset.id)) {
          const m = P.items.find(i => i.id === n.dataset.id); if (!m) continue;
          n.style.left = pxAt(m.start); n.style.width = pxLen(len(m), 3);
          // pri oreze sa mení dĺžka, obsah má ostať na svojom mieste
          for (const c of n.querySelectorAll('.st-kfd')) c.style.left = pcAt(Number(c.dataset.kt), m);
          const fi = n.querySelector('.fi'), fo = n.querySelector('.fo'); if (fi) fi.style.width = pcLen(fadeD(m, 'In'), m); if (fo) fo.style.width = pcLen(fadeD(m, 'Out'), m);
        }
      }
    }
    const nodesOf = id => lanesEl.querySelectorAll(`[data-id="${id}"]`);
    function flashItem(id) { const el = lanesEl.querySelector(`[data-id="${id}"]`); if (el) { el.classList.add('land'); setTimeout(() => el.classList.remove('land'), 600); } }

    /* ---------- ťahanie položiek (presun, orez) ---------- */
    const timeAt = clientX => (clientX - canvas.getBoundingClientRect().left) / pps;
    function snapPoints(exclude) {
      const pts = [0, t];
      for (const it of P.items) if (!exclude.has(it.id)) pts.push(it.start, end(it));
      return pts;
    }
    function snapTo(time, pts, alt) {
      if (!snapOn || alt) return { t: time, hit: null };
      const th = 8 / pps;
      let best = null;
      for (const p of pts) { const d = Math.abs(p - time); if (d < th && (!best || d < best.d)) best = { d, p }; }
      return best ? { t: best.p, hit: best.p } : { t: time, hit: null };
    }
    function showSnap(x) { const l = q('#stSnapLine'); if (x == null) { l.hidden = true; return; } l.hidden = false; l.style.transform = `translateX(${x * pps}px)`; }

    lanesEl.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      if (pv) closePreview();
      const trh = e.target.closest('.st-trh');
      if (trh) { e.preventDefault(); dragTrans(trh.dataset.tb, e); return; }
      const trb = e.target.closest('.st-tr');
      if (trb) { e.preventDefault(); selectTrans(trb.dataset.tb); return; }
      const el = e.target.closest('.st-item');
      if (!el) { marquee(e); return; } // prázdne miesto: klik = zruš výber a skoč na čas, ťahanie = výber obdĺžnikom
      const it = P.items.find(i => i.id === el.dataset.id); if (!it) return;
      e.preventDefault();
      // kosoštvorec keyframu: klik = skok na neho, ťahanie = posun v čase
      const kd = e.target.closest('.st-kfd');
      if (kd) {
        trSel = null;
        const T0 = Number(kd.dataset.kt);
        sel = new Set([it.id]); kfSel = { id: it.id, t: T0 }; showKeyTopic(it, T0);
        renderTimelineSel(); seek(it.start + T0, false);
        $$('.st-kfd', lanesEl).forEach(x => x.classList.toggle('on', x === kd));
        const x0 = e.clientX; let cur = T0, moved = false;
        const others = KF.times(it).filter(x => Math.abs(x - T0) > 1 / 120);
        const move = ev => {
          let nt = clamp(T0 + (ev.clientX - x0) / pps, 0, len(it));
          if (Math.abs(ev.clientX - x0) < 3 && !moved) return;
          moved = true;
          const sn = snapTo(it.start + nt, [t, ...snapPoints(new Set([it.id]))], ev.altKey); nt = clamp(sn.t - it.start, 0, len(it));
          if (others.some(x => Math.abs(x - nt) < 1 / 60)) return; // nespájaj s iným keyframom
          KF.moveTime(it, cur, nt); cur = nt; kfSel.t = nt; kd.dataset.kt = nt; kd.style.left = pcAt(nt, it);
          seek(it.start + nt, false);
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (moved) { commit(); renderTimeline(); } renderInsp(); };
        addEventListener('pointermove', move); addEventListener('pointerup', up);
        return;
      }
      kfSel = null; if (trSel) { trSel = null; $$('.st-tr.sel, .st-trw.sel', lanesEl).forEach(x => x.classList.remove('sel')); }
      const wasSel = sel.has(it.id);
      // zbalený zvuk klipu (blok = všetky stopy klipu naraz)
      const blkIds = el.dataset.blk ? el.dataset.blk.split(',') : null;
      const pickIds = blkIds && e.altKey ? new Set(blkIds) : groupSel(it, e.altKey);
      if (e.shiftKey || e.ctrlKey) { const on = sel.has(it.id); for (const id of pickIds) on ? sel.delete(id) : sel.add(id); }
      else if (!sel.has(it.id)) sel = pickIds;
      if (!e.shiftKey && !e.ctrlKey) tab = tabFor(it);
      const edge = e.target.classList.contains('st-e') ? (e.target.classList.contains('l') ? 'l' : 'r') : null;
      // čo sa hýbe: vybrané položky + ich skupiny (Alt = len táto položka bez prepojeného zvuku)
      let moving = new Set();
      const base = edge ? [it] : P.items.filter(i => sel.has(i.id));
      for (const b of base) for (const m of (e.altKey ? [b] : group(b))) moving.add(m);
      const sameB = m => Math.abs(m.start - it.start) < 1e-3 && Math.abs(end(m) - end(it)) < 1e-3;
      if (edge && !e.altKey) moving = new Set(group(it).filter(sameB));
      else if (edge && blkIds) moving = new Set(P.items.filter(m => blkIds.includes(m.id) && sameB(m)));
      const orig = new Map([...moving].map(m => [m.id, { start: m.start, in: m.in, out: m.out, end: m.end, kf: m.kf ? JSON.stringify(m.kf) : null }]));
      const x0 = e.clientX, pts = snapPoints(new Set([...moving].map(m => m.id)));
      let changed = false;
      renderTimelineSel();
      // hranice: susedia na tej istej stope, ktorí sa nehýbu
      const bounds = m => {
        const others = itemsOn(m.lane).filter(o => !moving.has(o));
        const o = orig.get(m.id), oEnd = o.start + len({ ...m, ...o });
        let lo = 0, hi = Infinity;
        for (const x of others) { if (end(x) <= o.start + 1e-3) lo = Math.max(lo, end(x)); if (x.start >= oEnd - 1e-3) hi = Math.min(hi, x.start); }
        return { lo, hi, oEnd };
      };
      const bmap = new Map([...moving].map(m => [m.id, bounds(m)]));
      // video sa dá presunúť pred alebo za iný klip: pustíš ho cez neho a ostatné sa odsunú (vloženie)
      // magnetické vkladanie len na hlavnej video stope; vrchné vrstvy sú voľné ako zvuk a text
      const reorder = !edge && [...moving].some(m => m.kind === 'video' && m.lane === 'v');
      const vMove = [...moving].find(m => m.kind === 'video' && m.lane === 'v') || [...moving].find(m => m.kind === 'video');
      // presun na inú stopu rovnakého druhu (ťahaním hore/dole): presúva sa položka, na ktorú sa kliklo (+ vybrané z tej istej stopy)
      const origLane = it.lane, vertMovers = edge || blkIds ? [] : [...moving].filter(m => m.lane === origLane && m.kind === it.kind);
      const origLanes = new Map([...moving].map(m => [m.id, m.lane]));
      let tgt = null;
      const laneAtY = y => { for (const el of lanesEl.children) { const r = el.getBoundingClientRect(); if (y >= r.top - 2 && y < r.bottom + 2) return lane(el.dataset.lane); } return null; };
      let insertAt = null;
      if (reorder) for (const m of moving) nodesOf(m.id).forEach(n => n.classList.add('dragging'));
      const move = ev => {
        const dt = (ev.clientX - x0) / pps;
        if (!changed && Math.abs(ev.clientX - x0) < 3) return;
        changed = true;
        if (vertMovers.length) {
          const ln = laneAtY(ev.clientY), nt = ln && ln.kind === it.kind && ln.id !== origLane ? ln.id : null;
          if (nt !== tgt) {
            tgt = nt;
            for (const m of vertMovers) m.lane = tgt || origLane;
            renderTimeline();
            for (const m of moving) nodesOf(m.id).forEach(n => n.classList.add('dragging'));
            if (tgt) { const le = lanesEl.querySelector(`.st-lane[data-lane="${CSS.escape(tgt)}"]`); if (le) le.classList.add('tgt'); }
          }
        }
        if (!edge) {
          let d = dt;
          // prichytenie: začiatok alebo koniec položky, na ktorú sa kliklo
          const o = orig.get(it.id), L = len(it);
          const s1 = snapTo(o.start + d, pts, ev.altKey), s2 = snapTo(o.start + d + L, pts, ev.altKey);
          if (s1.hit != null && (s2.hit == null || Math.abs(s1.t - (o.start + d)) <= Math.abs(s2.t - (o.start + d + L)))) { d = s1.t - o.start; showSnap(s1.t); }
          else if (s2.hit != null) { d = s2.t - L - o.start; showSnap(s2.t); } else showSnap(null);
          if (tgt) {
            // na inej stope: voľný posun, miesto sa doladí po pustení
            d = Math.max(d, -Math.min(...[...moving].map(m => orig.get(m.id).start)));
            for (const m of moving) { const om = orig.get(m.id); m.start = om.start + d; if (m.kind === 'text') m.end = om.end + d; }
            q('#stDrop').hidden = true;
          } else if (reorder) {
            d = Math.max(d, -Math.min(...[...moving].map(m => orig.get(m.id).start)));
            for (const m of moving) { const om = orig.get(m.id); m.start = om.start + d; if (m.kind === 'text') m.end = om.end + d; }
            // kam sa vloží: klip pod stredom ťahaného videa → pred neho (ľavá polovica) alebo za neho
            const c = vMove.start + len(vMove) / 2;
            const others = itemsOn('v').filter(o => !moving.has(o));
            const hitV = others.find(o => c >= o.start && c < end(o)) || others.find(o => o.start < end(vMove) && end(o) > vMove.start);
            insertAt = hitV ? (c < hitV.start + len(hitV) / 2 ? hitV.start : end(hitV)) : null;
            const dr = q('#stDrop');
            if (insertAt != null) { dr.hidden = false; dr.style.transform = `translateX(${insertAt * pps}px)`; showSnap(null); } else dr.hidden = true;
          } else {
            let dLo = -Infinity, dHi = Infinity;
            for (const m of moving) { const b = bmap.get(m.id), om = orig.get(m.id); dLo = Math.max(dLo, b.lo - om.start); dHi = Math.min(dHi, b.hi - b.oEnd); }
            d = clamp(d, dLo, dHi);
            for (const m of moving) { const om = orig.get(m.id); m.start = om.start + d; if (m.kind === 'text') m.end = om.end + d; }
          }
        } else {
          const ordered = [...moving].sort((x, y) => (x.kind === 'video' ? 0 : 1) - (y.kind === 'video' ? 0 : 1));
          for (const m of ordered) {
            const om = orig.get(m.id), b = bmap.get(m.id), s = src.get(m.src), r = sp(m);
            // zvuk prepojený s videom so speed rampom: prevezme orez videa (rovnaká krivka)
            const rv = rampSrc(m);
            if (m.kind === 'audio' && rv !== m && moving.has(rv) && ramped(m)) { m.in = rv.in; m.out = rv.out; m.start = rv.start; continue; }
            const isRamp = m.kind !== 'text' && ramped(m);
            const tmpOf = outO => ({ ...m, start: om.start, in: om.in, out: outO != null ? outO : om.out, kf: om.kf ? JSON.parse(om.kf) : m.kf });
            if (edge === 'l') {
              let ns = snapTo(om.start + dt, pts, ev.altKey); showSnap(ns.hit);
              let st = ns.t;
              const tmp = isRamp ? tmpOf() : null;
              const minStart = m.kind === 'text' ? b.lo : Math.max(b.lo, om.start - om.in / (isRamp ? spAt(tmp, 0) : r));
              st = clamp(st, minStart, (m.kind === 'text' ? om.end : b.oEnd) - 0.1);
              if (m.kind === 'text') m.start = st;
              else if (isRamp) { const d = st - om.start; m.in = d >= 0 ? srcPos(tmp, d) : Math.max(0, om.in + d * spAt(tmp, 0)); m.start = st; }
              else { m.in = om.in + (st - om.start) * r; m.start = st; }
              // keyframy ostanú na svojom mieste na osi
              if (om.kf) { m.kf = JSON.parse(om.kf); KF.shift(m, om.start - st); }
            } else {
              const oEnd = b.oEnd;
              let ne = snapTo(oEnd + dt, pts, ev.altKey); showSnap(ne.hit);
              let en = ne.t;
              const full = isRamp ? tmpOf(s ? s.duration : om.out) : null;
              const maxEnd = m.kind === 'text' ? b.hi : Math.min(b.hi, om.start + (isRamp ? len(full) : ((s ? s.duration : om.out) - om.in) / r));
              en = clamp(en, om.start + 0.1, maxEnd);
              if (m.kind === 'text') m.end = en;
              else if (isRamp) m.out = srcPos(full, en - om.start);
              else m.out = om.in + (en - om.start) * r;
            }
          }
        }
        // rýchle prekreslenie: len pozície prvkov (položka môže byť na osi dvakrát: v rozbalenej stope aj v zbalenom bloku)
        placeNodes(moving);
        requestDraw();
        if (!playing) { syncMedia(true); drawFrame(); }
      };
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        showSnap(null); q('#stDrop').hidden = true;
        $$('.st-item.dragging', lanesEl).forEach(n => n.classList.remove('dragging'));
        // klik (bez ťahania) na položku vo viacnásobnom výbere → vyber len ju
        if (!changed && !e.shiftKey && !e.ctrlKey && wasSel && [...sel].some(id => !pickIds.has(id))) { sel = pickIds; renderTimelineSel(); }
        if (changed && tgt) {
          const before = startsNow();
          let ok = true;
          if (it.kind === 'video') for (const vm of vertMovers) for (const a of group(vm)) {
            const al = a.kind === 'audio' && lane(a.lane);
            if (al && al.grp === origLane) a.lane = audioLaneFor(al.name, false, tgt).id;
          }
          if (tgt === 'v') {
            // na hlavnú stopu: vloží sa medzi klipy (ostatné sa odsunú), ako pri bežnom presune
            const vm = vertMovers.find(m => m.kind === 'video'), c = vm ? vm.start + len(vm) / 2 : 0;
            const others = itemsOn('v').filter(o => !moving.has(o));
            const hitV = vm && (others.find(o => c >= o.start && c < end(o)) || others.find(o => o.start < end(vm) && end(o) > vm.start));
            if (hitV) insertMoving(moving, orig, c < hitV.start + len(hitV) / 2 ? hitV.start : end(hitV)); else resolveOverlaps(moving);
          } else ok = placeFree(moving);
          if (!ok) {
            for (const m of moving) { const om = orig.get(m.id); m.start = om.start; if (m.kind === 'text') m.end = om.end; }
            for (const m of moving) m.lane = origLanes.get(m.id);
            hint('Na tej stope tam nie je miesto');
          } else { const ln = lane(tgt); hint(`Presunuté na ${ln ? ln.name : 'stopu'}`); }
          commit(); renderTimeline(); glideFrom(before); syncMedia(true); drawFrame(); renderInsp();
          return;
        }
        if (changed && reorder) {
          const before = new Map(P.items.map(i => [i.id, moving.has(i) ? i.start : i.start]));
          if (insertAt != null) insertMoving(moving, orig, insertAt);
          else resolveOverlaps(moving);
          commit(); renderTimeline(); glideFrom(before); syncMedia(true); drawFrame();
        } else if (changed) { commit(); renderTimeline(); syncMedia(true); drawFrame(); }
        renderInsp();
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    /* vloženie presúvaných položiek na čas `at`: pôvodné miesto sa zavrie (ak je prázdne), na novom sa urobí miesto */
    function insertMoving(moving, orig, at) {
      const ms = [...moving];
      for (const m of ms) { const o = orig.get(m.id); const L0 = len(m); m.start = o.start; if (m.kind === 'text') m.end = o.start + L0; }
      const s0 = Math.min(...ms.map(m => m.start)), e0 = Math.max(...ms.map(end)), L = e0 - s0;
      const rest = P.items.filter(i => !moving.has(i));
      const shiftT = (i, d) => { i.start += d; if (i.kind === 'text') i.end += d; };
      // zavri pôvodnú medzeru, keď v nej nič iné nie je
      if (!rest.some(i => i.start < e0 - 1e-3 && end(i) > s0 + 1e-3)) {
        for (const i of rest) if (i.start >= e0 - 1e-3) shiftT(i, -L);
        if (at >= e0 - 1e-3) at -= L;
      }
      // urob miesto: všetko od `at` ďalej sa posunie o dĺžku vkladaných položiek
      for (const i of rest) if (i.start >= at - 1e-3) shiftT(i, L);
      for (const m of ms) shiftT(m, at - s0);
    }
    /* po presune na voľnú stopu: keď sa niečo prekrýva, posuň celú skupinu na najbližšie miesto, kde sa nič neprekrýva */
    function placeFree(moving) {
      const ms = [...moving];
      const clash = () => ms.some(m => itemsOn(m.lane).some(o => !moving.has(o) && o.start < end(m) - 1e-3 && end(o) > m.start + 1e-3));
      if (!clash()) return true;
      const shift = d => { for (const m of ms) { m.start += d; if (m.kind === 'text') m.end += d; } };
      const cands = new Set();
      for (const m of ms) for (const o of itemsOn(m.lane)) if (!moving.has(o)) { cands.add(end(o) - m.start); cands.add(o.start - end(m)); }
      const minS = Math.min(...ms.map(m => m.start));
      for (const d of [...cands].sort((x, y) => Math.abs(x) - Math.abs(y))) {
        if (minS + d < -1e-6) continue;
        shift(d); if (!clash()) return true; shift(-d);
      }
      return false;
    }
    /* video pustené bez vloženia, no prekrýva sa na iných stopách (napr. zvuk) → posuň nasledujúce */
    function resolveOverlaps(moving) {
      const ms = [...moving];
      for (const m of ms) {
        const clash = itemsOn(m.lane).filter(o => !moving.has(o) && o.start < end(m) - 1e-3 && end(o) > m.start + 1e-3);
        if (!clash.length) continue;
        const push = end(m) - Math.min(...clash.map(o => o.start));
        for (const o of P.items) if (!moving.has(o) && o.start >= Math.min(...clash.map(c => c.start)) - 1e-3) { o.start += push; if (o.kind === 'text') o.end += push; }
      }
    }
    /* výber obdĺžnikom: ťahaním z prázdneho miesta na osi sa vyberie všetko, čoho sa obdĺžnik dotkne (Shift pridá k výberu).
       Bez ťahania je to obyčajný klik: zruší výber a hlava skočí na to miesto. Po čase sa ťahá za pravítko alebo hlavu. */
    function marquee(e) {
      const x0 = e.clientX, y0 = e.clientY, base = e.shiftKey ? new Set(sel) : new Set();
      let box = null;
      const move = ev => {
        if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        if (!box) { box = document.createElement('div'); box.className = 'st-marq'; root.appendChild(box); trSel = null; kfSel = null; }
        const l = Math.min(x0, ev.clientX), tp = Math.min(y0, ev.clientY), w = Math.abs(ev.clientX - x0), hh = Math.abs(ev.clientY - y0);
        Object.assign(box.style, { left: l + 'px', top: tp + 'px', width: w + 'px', height: hh + 'px' });
        const ns = new Set(base);
        for (const n of lanesEl.querySelectorAll('.st-item')) {
          const r = n.getBoundingClientRect();
          if (r.right < l || r.left > l + w || r.bottom < tp || r.top > tp + hh) continue;
          for (const id of (n.dataset.blk ? n.dataset.blk.split(',') : [n.dataset.id])) { const it = P.items.find(i => i.id === id); if (it) for (const m of group(it)) ns.add(m.id); }
        }
        sel = ns; renderTimelineSel();
      };
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        if (!box) { if (!e.shiftKey) clearSel(); seek(clamp(timeAt(e.clientX), 0, duration())); return; }
        box.remove();
        const first = P.items.find(i => sel.has(i.id) && i.kind === 'video') || P.items.find(i => sel.has(i.id));
        if (first) tab = tabFor(first);
        renderTimeline(); renderInsp();
        const n = P.items.filter(i => sel.has(i.id) && (i.kind !== 'audio' || !P.items.some(v => v.kind === 'video' && v.g === i.g && sel.has(v.id)))).length;
        if (n) hint(`Vybrané: ${n} ${n === 1 ? 'položka' : n < 5 ? 'položky' : 'položiek'}`);
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    }
    function renderTimelineSel() { $$('.st-item', lanesEl).forEach(n => n.classList.toggle('sel', sel.has(n.dataset.id))); drawFrame(); }
    function scrub(e) {
      const go = ev => seek(clamp(timeAt(ev.clientX), 0, duration()));
      go(e);
      const move = ev => go(ev);
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    }
    ruler.addEventListener('pointerdown', e => { if (e.button === 0) { if (pv) closePreview(); scrub(e); } });
    /* zrušenie výberu: klik do prázdnej časti časovej osi (pod stopami) alebo vedľa náhľadu, aj Esc */
    function clearSel() {
      if (!sel.size && !trSel && !kfSel) return;
      sel.clear(); trSel = null; kfSel = null;
      renderTimeline(); renderInsp(); drawFrame();
    }
    scroll.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.target.isConnected || e.target.closest('.st-lane, .st-ruler, .st-head, .st-io, .st-rg')) return;
      if (!e.shiftKey) clearSel();
    });
    q('#stHeads').addEventListener('pointerdown', e => { if (e.button === 0 && !e.target.closest('button, .st-lh')) clearSel(); });
    stage.addEventListener('pointerdown', e => {
      if (e.button !== 0 || document.fullscreenElement === stage || e.target.closest('#stFrame, .st-trans, .st-fprog, .st-vz')) return;
      clearSel();
    });
    q('#stHead').addEventListener('pointerdown', e => { if (e.button === 0) scrub(e); });

    // pretiahnutie klipu z médií na os
    lanesEl.addEventListener('dragover', e => {
      if (![...e.dataTransfer.types].includes('text/x-lat-clip')) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      const d = q('#stDrop'); d.hidden = false; d.style.transform = `translateX(${Math.max(0, timeAt(e.clientX)) * pps}px)`;
    });
    lanesEl.addEventListener('dragleave', e => { if (!lanesEl.contains(e.relatedTarget)) q('#stDrop').hidden = true; });
    lanesEl.addEventListener('drop', e => {
      const p = e.dataTransfer.getData('text/x-lat-clip'); q('#stDrop').hidden = true;
      if (!p) return; e.preventDefault();
      const c = lib().find(x => x.path === p) || { path: p };
      let at = Math.max(0, timeAt(e.clientX));
      const sn = snapTo(at, snapPoints(new Set()), e.altKey); at = sn.t;
      const le = e.target.closest('.st-lane'), ln = le && lane(le.dataset.lane);
      addFromPath(c, at, ln && ln.kind === 'video' ? ln.id : 'v');
    });
    // klip pretiahnutý rovno na náhľad → na koniec
    stage.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('text/x-lat-clip')) { e.preventDefault(); frame.classList.add('drop'); } });
    stage.addEventListener('dragleave', () => frame.classList.remove('drop'));
    stage.addEventListener('drop', e => { frame.classList.remove('drop'); const p = e.dataTransfer.getData('text/x-lat-clip'); if (!p) return; e.preventDefault(); const c = lib().find(x => x.path === p) || { path: p }; addFromPath(c, Math.max(0, ...itemsOn('v').map(end))); });

    scroll.addEventListener('wheel', e => {
      if (e.ctrlKey) { e.preventDefault(); const z = Number(q('#stZoom').value) - (Math.abs(e.deltaY) >= 40 ? Math.sign(e.deltaY) * 6 : e.deltaY * 0.25); q('#stZoom').value = String(clamp(z, 0, 100)); fillRange(q('#stZoom')); setZoom(clamp(z, 0, 100), e.clientX - scroll.getBoundingClientRect().left); return; }
      // koliesko = hore/dole medzi stopami; Alt (alebo Shift, alebo bočný posun touchpadu) = do strán v čase
      const side = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!e.altKey && !e.shiftKey && !side) return; // zvislý posun nechá prehliadač (plynulý)
      const d = side ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      const dx = d * (e.deltaMode === 1 ? 30 : 1);
      // zárez kolieska = plynulý posun (ďalšie zárezy sa pripočítajú k cieľu), touchpad = priamo pod prstami
      if (Math.abs(dx) >= 60) glideSX(clamp((viewAnim && viewAnim.sx != null ? viewAnim.sx : sx) + dx, 0, maxSX())); else setSX(sx + dx, true);
    }, { passive: false });
    scroll.addEventListener('scroll', () => { heads.scrollTop = scroll.scrollTop; });
    /* vlastný posun osi do strán: jedno miesto, ktoré posunie obsah, plátna stôp aj posuvník naraz (žiadne zaostávanie) */
    let sx = 0, contentW = 0, barW = 0;
    const maxSX = () => Math.max(0, contentW - viewW + 20);
    function setSX(v, drawNow, keepAnim) {
      if (!keepAnim) stopView();
      const vw = viewW;
      sx = clamp(v, 0, maxSX());
      canvas.style.transform = `translate3d(${-sx}px,0,0)`;
      const bar = q('#stHbar'), th = bar.firstElementChild;
      const frac = contentW > 0 ? Math.min(1, vw / contentW) : 1;
      bar.classList.toggle('hide', frac >= 0.999);
      const bw = barW || (barW = bar.clientWidth);
      th.style.width = Math.max(30, frac * bw) + 'px';
      th.style.transform = `translate3d(${contentW > vw ? sx / (contentW - vw + 20) * (bw - Math.max(30, frac * bw)) : 0}px,0,0)`;
      if (drawNow) drawLanes(); else requestDraw();
    }
    q('#stHbar').addEventListener('pointerdown', e => {
      const bar = e.currentTarget, th = bar.firstElementChild, r = bar.getBoundingClientRect();
      const tw = th.getBoundingClientRect().width, range = r.width - tw, maxSx = Math.max(1, maxSX());
      let grab = e.target === th ? e.clientX - th.getBoundingClientRect().left : tw / 2;
      const go = ev => setSX(clamp((ev.clientX - r.left - grab) / Math.max(1, range), 0, 1) * maxSx, true);
      go(e); bar.setPointerCapture(e.pointerId); th.classList.add('on');
      const up = () => { bar.removeEventListener('pointermove', go); bar.removeEventListener('pointerup', up); th.classList.remove('on'); };
      bar.addEventListener('pointermove', go); bar.addEventListener('pointerup', up);
    });
    q('#stZoom').oninput = e => setZoom(Number(e.target.value));
    fillRange(q('#stZoom'));

    /* ---------- úpravy ---------- */
    function splitAt(time) {
      let targets = P.items.filter(i => sel.has(i.id) && time > i.start + 0.05 && time < end(i) - 0.05);
      // vybrané položky nie sú pod hlavou → rozdeľ to, čo pod ňou je
      if (!targets.length) targets = P.items.filter(i => i.kind !== 'text' && time > i.start + 0.05 && time < end(i) - 0.05);
      else { const gs = new Set(); for (const x of targets) for (const m of group(x)) gs.add(m); targets = [...gs]; }
      targets = targets.filter(i => time > i.start + 0.05 && time < end(i) - 0.05);
      if (!targets.length) { hint('Na prehrávacej hlave nie je čo rozdeliť'); return; }
      const newG = new Map(), added = [];
      for (const it of targets) {
        const b = { ...clone(it), id: uid() }; // hlboká kópia: polovice nesmú zdieľať keyframy, pohyb ani farby
        if (KF.anyKf(it)) { const [Lk, Rk] = KF.split(it, time - it.start); it.kf = Lk; b.kf = Rk; }
        delete b.tin; // pravá časť nededí prechod (bol by medzi polovicami)
        if (it.kind === 'text') { b.start = time; it.end = time; }
        else { const cut = srcPos(it, time - it.start); it.out = cut; b.in = cut; b.start = time; it.fadeOut = false; b.fadeIn = false; }
        if (it.g) { if (!newG.has(it.g)) newG.set(it.g, uid()); b.g = newG.get(it.g); }
        P.items.push(b); added.push(b);
      }
      sel = new Set(added.filter(x => x.kind !== 'audio' || !added.some(y => y.g === x.g && y.kind === 'video')).map(x => x.id));
      commit(); renderTimeline(); renderInsp();
    }
    function deleteSel(ripple) {
      if (!sel.size) return;
      const before0 = startsNow();
      const del = new Set();
      for (const it of P.items.filter(i => sel.has(i.id))) for (const m of (it.kind === 'video' ? group(it) : [it])) del.add(m);
      const span = [...del].reduce((a, m) => ({ s: Math.min(a.s, m.start), e: Math.max(a.e, end(m)) }), { s: Infinity, e: -Infinity });
      P.items = P.items.filter(i => !del.has(i));
      if (ripple && isFinite(span.s)) {
        // zavri medzeru: posuň všetko za vymazaným o jeho dĺžku, ak tam nič iné nie je
        const gap = span.e - span.s;
        const blocked = P.items.some(i => i.start < span.e - 1e-3 && end(i) > span.s + 1e-3);
        if (!blocked) { for (const i of P.items) if (i.start >= span.e - 1e-3) { i.start -= gap; if (i.kind === 'text') i.end -= gap; } shiftMarks(span.e, -gap); }
        else hint('Odstránené · medzera ostala, na inej stope v tom čase niečo je');
      }
      sel.clear();
      dropUnusedLanes();
      commit(); renderAll(); glideFrom(before0);
    }
    /* stopy klipov bez položiek zmiznú; stopy, ktoré si pridal sám (+ Stopa), ostávajú aj prázdne */
    function dropUnusedLanes() { P.lanes = P.lanes.filter(l => l.kind !== 'audio' || l.custom || P.items.some(i => i.lane === l.id)); }
    function addText(style, y) {
      style = typeof style === 'string' && STYLES[style] ? style : 'gamer';
      const it = { id: uid(), lane: 't', kind: 'text', start: t, end: t + 3, text: 'Tvoj text', style, color: STYLES[style].color, size: 0.08, x: 0.5, y: y != null ? y : (P.fmt === '9:16' ? 0.62 : 0.8), animIn: 'pop', animOut: 'fade' };
      // texty sa na jednej stope neprekrývajú: vezmi prvú textovú stopu, kde je v tom čase voľno (zdola), inak posuň za text na hlavnej
      const busy = id => itemsOn(id).find(o => o.start < it.end && o.end > it.start);
      const free = tLanes().reverse().find(l => !busy(l.id));
      if (free) it.lane = free.id;
      else { const clash = busy('t'); it.start = clash.end; it.end = it.start + 3; const c2 = busy('t'); if (c2) { it.start = Math.max(0, ...itemsOn('t').map(o => o.end)); it.end = it.start + 3; } }
      P.items.push(it); sel = new Set([it.id]); tab = 'text'; topics.text = 'text';
      commit(); renderTimeline(); renderInsp(); txtDrawn = true; drawFrame(); flashItem(it.id);
      setTimeout(() => { const ta = q('#stTxtIn'); if (ta) { ta.focus(); ta.select(); } }, 60);
    }
    async function addMusic() {
      const files = await api.action('pickFiles', { kind: 'audio' }).catch(e => { toast('error', 'Výber súboru zlyhal', e.message); return []; });
      for (const f of files) {
        let s; try { s = await loadSource({ path: f }, true); } catch (e) { toast('error', 'Hudbu sa nepodarilo otvoriť', e.message); continue; }
        const l = audioLaneFor('Hudba', true);
        const occupied = itemsOn(l.id);
        let at = t; const hit = occupied.find(o => at >= o.start && at < end(o)); if (hit) at = end(hit);
        const nextS = Math.min(...occupied.filter(o => o.start >= at).map(o => o.start), Infinity);
        const D = Math.min(s.duration || 30, nextS - at, Math.max(5, duration() - at) || s.duration || 30);
        const it = { id: uid(), lane: l.id, kind: 'audio', src: s.path, ti: s.tracks[0] ? s.tracks[0].i : 0, start: at, in: 0, out: Math.max(0.5, D), speed: 1, vol: 1, fadeIn: true, fadeOut: true };
        P.items.push(it); sel = new Set([it.id]); tab = 'zvuk';
      }
      if (files.length) { commit(); renderAll(); }
    }
    /* obrázok zo súboru: 5 s na prehrávacej hlave, na vrstve nad videom (keď žiadna voľná nie je, pridá sa) */
    async function addImage() {
      const files = await api.action('pickFiles', { kind: 'image' }).catch(e => { toast('error', 'Výber súboru zlyhal', e.message); return []; });
      let last = null;
      for (const f of files || []) {
        if (!isImg(f)) { toast('warn', 'Tento formát obrázka nejde', 'Podporované sú PNG, JPG, WebP a BMP.'); continue; }
        let s; try { s = await loadSource({ path: f }); } catch (e) { toast('error', 'Obrázok sa nepodarilo otvoriť', e.message); continue; }
        if (closed) return;
        const L = 5, at = Math.max(0, t);
        let ln = vLanes().filter(l => l.id !== 'v').reverse().find(l => Math.abs(freeStart(l.id, at, L) - at) < 1e-3);
        if (!ln) { ln = { id: 'v' + uid(), kind: 'video', name: `Video ${vLanes().length + 1}`, custom: true }; P.lanes.splice(Math.max(0, P.lanes.findIndex(x => x.kind === 'video')), 0, ln); }
        last = { id: uid(), lane: ln.id, kind: 'video', src: s.path, start: at, in: IMG_IN, out: IMG_IN + L, speed: 1, g: uid(), zoom: 1, cx: 0.5, cy: 0.5, fit: 'fit', fadeIn: false, fadeOut: false, tf: { scale: 0.5 } };
        P.items.push(last);
      }
      if (!last) return;
      sel = new Set([last.id]); tab = 'klip';
      commit(); renderAll(); flashItem(last.id);
      hint(tfOn ? 'Obrázok pridaný · ťahaj ho v náhľade, rohy menia veľkosť' : 'Obrázok pridaný · stlač V a uprav ho priamo v náhľade');
    }
    function setSpeed(it, r) {
      if (it.kf && it.kf.speed) delete it.kf.speed; // konštantná rýchlosť = bez speed rampu
      for (const m of group(it)) {
        const oldEnd = end(m), oldR = sp(m); m.speed = r;
        if (m.kf) KF.scaleTimes(m, oldR / r);
        // ak by sa predĺžený úsek prekryl s ďalším, posuň nasledujúce položky (všetky stopy)
        const grow = end(m) - oldEnd;
        if (grow > 0 && m.kind === 'video') {
          const next = itemsOn(m.lane).find(o => o !== m && o.start >= oldEnd - 1e-3);
          if (next && next.start < end(m)) for (const o of P.items) if (o.start >= oldEnd - 1e-3 && !group(it).includes(o)) { o.start += grow; if (o.kind === 'text') o.end += grow; }
        }
      }
    }
    let hintT = 0;
    function hint(msg) { const h = q('#stHint'); h.textContent = msg; h.classList.add('on'); clearTimeout(hintT); hintT = setTimeout(() => h.classList.remove('on'), 2200); }

    /* duplikát položky (aj s prepojeným zvukom) hneď za ňou; čo je za ňou, sa odsunie */
    function duplicateSel() {
      const base = P.items.filter(i => sel.has(i.id)); if (!base.length) return;
      const before0 = startsNow();
      const set = new Set(); for (const b of base) for (const m of (b.kind === 'video' ? group(b) : [b])) set.add(m);
      const items = [...set];
      const s0 = Math.min(...items.map(i => i.start)), e0 = Math.max(...items.map(end)), L = e0 - s0;
      const lanesHit = new Set(items.map(i => i.lane));
      const clash = P.items.some(o => !set.has(o) && lanesHit.has(o.lane) && o.start < e0 + L - 1e-3 && end(o) > e0 + 1e-3);
      if (clash) { for (const o of P.items) if (o.start >= e0 - 1e-3) { o.start += L; if (o.kind === 'text') o.end += L; } shiftMarks(e0, L); }
      const gmap = new Map(), added = [];
      for (const it of items) {
        const c = { ...clone(it), id: uid(), start: it.start + L }; delete c.tin; // hlboká kópia (inak by zmena pohybu na kópii menila aj originál)
        if (it.kind === 'text') c.end = it.end + L;
        if (it.g) { if (!gmap.has(it.g)) gmap.set(it.g, uid()); c.g = gmap.get(it.g); }
        P.items.push(c); added.push(c);
      }
      sel = new Set(added.filter(x => x.kind !== 'audio' || !added.some(y => y.g === x.g && y.kind === 'video')).map(x => x.id));
      commit(); renderTimeline(); glideFrom(before0); renderInsp();
      for (const a of added) flashItem(a.id);
    }
    /* ---------- schránka: Ctrl+C / Ctrl+X / Ctrl+V ----------
       Kopíruje vybrané položky (video aj s jeho zvukom). Vloží sa na prehrávaciu hlavu: na hlavnej video stope ako vloženie
       klipu (čo je za hlavou, sa odsunie), na ostatných stopách na najbližšie voľné miesto. */
    function copySel(cut, ripple) {
      const base = P.items.filter(i => sel.has(i.id));
      if (!base.length) { hint('Najprv niečo vyber'); return; }
      const set = new Set(); for (const b of base) for (const m of (b.kind === 'video' ? group(b) : [b])) set.add(m);
      const items = [...set];
      clipboard = {
        items: clone(items).map(i => { delete i.tin; return i; }), s0: Math.min(...items.map(i => i.start)),
        lanes: clone(P.lanes.filter(l => items.some(i => i.lane === l.id))),
        sources: [...new Set(items.filter(i => i.src).map(i => i.src))].map(pth => ({ path: pth, name: srcName(pth), music: !!(src.get(pth) || known.get(pth) || {}).music }))
      };
      const n = items.filter(i => i.kind !== 'audio' || !items.some(v => v.kind === 'video' && v.g === i.g)).length;
      if (cut) deleteSel(!!ripple);
      hint(`${cut ? 'Vystrihnuté' : 'Skopírované'}: ${n} ${n === 1 ? 'položka' : n < 5 ? 'položky' : 'položiek'} · Ctrl+V vloží na hlavu`);
    }
    function paste(at = t) {
      if (!clipboard || !clipboard.items.length) { hint('Schránka je prázdna (Ctrl+C skopíruje vybrané)'); return; }
      const before0 = startsNow(), lmap = new Map(), gmap = new Map(), added = [];
      // stopy: tá istá, ak ešte existuje; inak zodpovedajúca (zvuk klipu podľa názvu, hudba, vlastná stopa nanovo)
      for (const l of clipboard.lanes) {
        if (lane(l.id)) { lmap.set(l.id, l.id); continue; }
        if (l.kind === 'video') lmap.set(l.id, 'v');
        else if (l.kind === 'text') lmap.set(l.id, 't');
        else if (l.music) lmap.set(l.id, audioLaneFor('Hudba', true).id);
        else if (l.grp) lmap.set(l.id, audioLaneFor(l.name, false, lane(l.grp) ? l.grp : 'v').id);
        else { const nl = { ...l }; const mi = P.lanes.findIndex(x => x.music); if (mi < 0) P.lanes.push(nl); else P.lanes.splice(mi, 0, nl); lmap.set(l.id, nl.id); }
      }
      const d0 = Math.max(0, at) - clipboard.s0;
      for (const o of clipboard.items) {
        const c = clone(o); c.id = uid(); c.lane = lmap.get(o.lane) || o.lane;
        if (o.g) { if (!gmap.has(o.g)) gmap.set(o.g, uid()); c.g = gmap.get(o.g); }
        c.start += d0; if (c.kind === 'text') c.end += d0;
        P.items.push(c); added.push(c);
      }
      const moving = new Set(added), shiftAll = (list, d) => { for (const m of list) { m.start += d; if (m.kind === 'text') m.end += d; } };
      const clashNow = () => added.some(c => itemsOn(c.lane).some(o => !moving.has(o) && o.start < end(c) - 1e-3 && end(o) > c.start + 1e-3));
      const mainV = added.filter(c => c.lane === 'v'); let mk = null;
      if (mainV.length) {
        const others = itemsOn('v').filter(o => !moving.has(o)), first = Math.min(...mainV.map(c => c.start));
        const hit = others.find(o => first > o.start + 1e-3 && first < end(o) - 1e-3);
        if (hit) shiftAll(added, end(hit) - first); // hlava vnútri klipu → vlož za neho
        if (clashNow()) { const s1 = Math.min(...added.map(c => c.start)), L = Math.max(...added.map(end)) - s1; shiftAll(P.items.filter(o => !moving.has(o) && o.start >= s1 - 1e-3), L); mk = [s1, L]; }
      }
      if (clashNow() && !placeFree(moving)) {
        P.items = P.items.filter(i => !moving.has(i)); dropUnusedLanes();
        for (const [id, st0] of before0) { const it = P.items.find(i => i.id === id); if (it && it.start !== st0) { const d = st0 - it.start; it.start = st0; if (it.kind === 'text') it.end += d; } }
        hint('Na tej stope tu nie je miesto'); renderTimeline(); return;
      }
      // zdroje z iného projektu sa načítajú popri tom (položky sú na osi hneď)
      for (const m of clipboard.sources) if (!src.has(m.path)) { known.set(m.path, { ...(known.get(m.path) || {}), ...m }); loadSource(m, m.music).then(() => { if (!closed) renderAll(); }, () => { if (!closed) renderTimeline(); }); }
      if (mk) shiftMarks(...mk);
      sel = new Set(added.filter(x => x.kind !== 'audio' || !added.some(y => y.g === x.g && y.kind === 'video')).map(x => x.id));
      tab = tabFor(added.find(x => sel.has(x.id)) || added[0]);
      commit(); renderAll(); glideFrom(before0);
      for (const a of added) flashItem(a.id);
      const n = sel.size; hint(`Vložené: ${n} ${n === 1 ? 'položka' : n < 5 ? 'položky' : 'položiek'}`);
    }
    /* posun všetkého od času `from` doľava o d (zavretie medzery). Buď sa posunú všetky stopy, alebo nič,
       aby sa zvuk nerozišiel s videom; false = na niektorej stope by sa položky prekryli. */
    /* In/Out a uložené úseky patria k záberu: keď sa os za nimi posunie, posunú sa tiež (d < 0 = zavretá medzera pred `from`) */
    function shiftMarks(from, d) {
      const f = x => x == null ? x : x >= from - 1e-3 ? x + d : d < 0 && x > from + d ? from + d : x;
      for (const r of [P.io, ...(P.ranges || [])]) if (r) { r.a = f(r.a); r.b = f(r.b); }
      P.ranges = (P.ranges || []).filter(r => r.b - r.a >= 0.1); // celý úsek bol v odstránenej časti
      if (P.io && P.io.a != null && P.io.b != null && P.io.b - P.io.a < 0.1) P.io = null;
    }
    function rippleLeft(from, d, skip = new Set()) {
      if (!(d > 1e-3)) return true;
      const go = P.items.filter(i => !skip.has(i) && i.start >= from - 1e-3), goSet = new Set(go);
      for (const m of go) {
        const lim = Math.max(0, ...itemsOn(m.lane).filter(o => !goSet.has(o) && o.start < m.start).map(end));
        if (m.start - d < lim - 1e-3) return false;
      }
      for (const m of go) { m.start -= d; if (m.kind === 'text') m.end -= d; }
      shiftMarks(from, -d);
      return true;
    }
    /* strih po hlavu so zavretím medzery (Q = odreže začiatok klipu po hlavu, W = koniec od hlavy):
       najrýchlejší spôsob, ako z dlhého záznamu vyhádzať hluché miesta */
    function rippleTrim(edge) {
      const under = i => t > i.start + 0.05 && t < end(i) - 0.05;
      const pick = P.items.filter(i => sel.has(i.id) && under(i));
      const ref = pick.find(i => i.kind === 'video') || pick[0] || itemsOn('v').find(under) || P.items.filter(i => i.kind === 'video').find(under) || null;
      if (!ref) { hint('Na prehrávacej hlave nie je klip, ktorý by sa dal orezať'); return; }
      const same = m => edge === 'l' ? Math.abs(m.start - ref.start) < 1e-3 : Math.abs(end(m) - end(ref)) < 1e-3;
      const items = group(ref).filter(m => under(m) && same(m)), set = new Set(items);
      const before0 = startsNow(), d = t - ref.start, oldEnd = end(ref);
      // miesto strihu v zdroji pre každú položku (pred zmenou: zvuk so speed rampom ráta podľa videa)
      const cuts = new Map(items.map(m => [m, m.kind === 'text' ? null : srcPos(m, t - m.start)]));
      let closedGap = true;
      if (edge === 'l') {
        // začiatok preč: obsah od hlavy sa prisunie na pôvodný začiatok klipu, všetko za ním ide s ním
        for (const m of items) { if (m.kind === 'text') m.end -= d; else m.in = cuts.get(m); if (m.kf) KF.shift(m, -d); }
        closedGap = rippleLeft(t, d, set);
        if (!closedGap) for (const m of items) { m.start += d; if (m.kind === 'text') m.end += d; }
      } else {
        for (const m of items) { if (m.kind === 'text') m.end = t; else m.out = cuts.get(m); }
        closedGap = rippleLeft(oldEnd, oldEnd - t, set);
      }
      commit(); renderAll(); glideFrom(before0);
      if (edge === 'l' && closedGap) seek(ref.start);
      hint(`${edge === 'l' ? 'Začiatok' : 'Koniec'} orezaný po hlavu${closedGap ? '' : ' · medzera ostala (na inej stope by sa klipy prekryli)'}`);
    }
    /* medzera na stope v danom čase: { a, b } alebo null */
    function gapAt(laneId, time) {
      const its = itemsOn(laneId), nx = its.filter(o => o.start >= time - 1e-3).map(o => o.start);
      if (!nx.length || its.some(o => o.start < time - 1e-3 && end(o) > time + 1e-3)) return null;
      const a = Math.max(0, ...its.filter(o => end(o) <= time + 1e-3).map(end)), b = Math.min(...nx);
      return b - a > 0.02 ? { a, b } : null;
    }
    function closeGap(g) {
      const before0 = startsNow();
      if (!rippleLeft(g.b, g.b - g.a)) { hint('Medzera sa nedá zavrieť, na inej stope by sa klipy prekryli'); return; }
      commit(); renderAll(); glideFrom(before0); hint('Medzera zavretá');
    }
    /* ---------- značky z nahrávania (skratka Značka počas hrania) a skoky po strihoch ---------- */
    const marksMemo = new Map();
    const marksOf = pth => { if (!marksMemo.has(pth)) { const c = lib().find(x => x.path === pth); marksMemo.set(pth, (c && Array.isArray(c.marks) && c.marks) || []); } return marksMemo.get(pth); };
    /* čas od začiatku položky, v ktorom hrá miesto k zo zdroja (obrátene k srcPos); null = mimo položky */
    function itemTimeOfSrc(it, k) {
      if (k < it.in + 1e-3 || k > it.out - 1e-3) return null;
      if (!ramped(it)) return (k - it.in) / sp(it);
      let lo = 0, hi = len(it);
      for (let i = 0; i < 32; i++) { const m = (lo + hi) / 2; if (srcPos(it, m) < k) lo = m; else hi = m; }
      return (lo + hi) / 2;
    }
    const markTimes = it => it.kind === 'video' && it.src ? marksOf(it.src).map(k => itemTimeOfSrc(it, k)).filter(x => x != null) : [];
    /* miesta, kam skáče ↑ / ↓: začiatky a konce položiek, značky, In a Out */
    function editPoints() {
      const set = new Set([0]);
      for (const it of P.items) { set.add(Math.round(it.start * 1000)); set.add(Math.round(end(it) * 1000)); for (const m of markTimes(it)) set.add(Math.round((it.start + m) * 1000)); }
      const io = ioRange(); if (io) { set.add(Math.round(io.a * 1000)); set.add(Math.round(io.b * 1000)); }
      return [...set].map(x => x / 1000).sort((a, b) => a - b);
    }
    function jumpEdit(dir) {
      const pts = editPoints(), x = dir < 0 ? pts.filter(v => v < t - 0.02).pop() : pts.find(v => v > t + 0.02);
      if (x != null) { seek(x); const hx = t * pps; if (hx < sx + 20 || hx > sx + viewW - 40) glideSX(hx - viewW / 2); }
    }

    /* zvuk, ktorý patrí k videu (rovnaký klip, rovnaký čas), ale bol odpojený */
    /* zvuk, ktorý patrí k videu (ten istý klip, prekrýva sa alebo je blízko), ale je odpojený — nemusí byť zarovnaný */
    const orphanAudio = v => P.items.filter(a => a.kind === 'audio' && a.src === v.src && a.g !== v.g && group(a).length === 1 && a.start < end(v) + 3 && end(a) > v.start - 3);
    function relink(v) { if (!v.g) v.g = uid(); for (const a of orphanAudio(v)) a.g = v.g; }
    /* k akému videu pripojiť samostatný zvuk: najviac prekrývajúce sa video, prednostne z toho istého klipu */
    function videoFor(a) {
      const vs = videoItems();
      const ov = v => Math.max(0, Math.min(end(v), end(a)) - Math.max(v.start, a.start));
      const score = v => ov(v) + (v.src === a.src ? 1000 : 0) - Math.abs(v.start - a.start) * 0.01;
      return vs.sort((x, y) => score(y) - score(x))[0] || null;
    }
    function linkItems(items) {
      const v = items.find(i => i.kind === 'video'); if (!v) return false;
      if (!v.g) v.g = uid();
      for (const i of items) if (i.kind === 'audio') i.g = v.g;
      return true;
    }
    lanesEl.addEventListener('contextmenu', e => {
      const el = e.target.closest('.st-item');
      if (!el) {
        // prázdne miesto na stope: vloženie zo schránky a zavretie medzery
        const le = e.target.closest('.st-lane[data-lane]'); if (!le) return;
        e.preventDefault();
        const time = Math.max(0, timeAt(e.clientX)), g = gapAt(le.dataset.lane, time);
        menu(ptAnchor(e), [{ label: 'Vložiť sem', v: 'paste', sub: 'Ctrl+V', disabled: !clipboard }, { label: g ? `Zavrieť medzeru (${tc(g.b - g.a)})` : 'Zavrieť medzeru', v: 'gap', disabled: !g }], pick => { if (pick.v === 'paste') paste(time); else if (pick.v === 'gap' && g) closeGap(g); });
        return;
      }
      e.preventDefault();
      if (el.dataset.blk) {
        const ids = el.dataset.blk.split(','), its = P.items.filter(i => ids.includes(i.id)); if (!its.length) return;
        const first = its[0], g = (lane(first.lane) || {}).grp, linked = group(first).some(x => x.kind === 'video');
        if (!sel.has(first.id)) { sel = groupSel(first); renderTimelineSel(); renderInsp(); }
        menu(ptAnchor(e), [
          { label: 'Rozbaliť stopy', v: 'open' },
          { label: first.fadeIn ? 'Bez zosilnenia na začiatku' : 'Zosilnenie na začiatku', v: 'fi' },
          { label: first.fadeOut ? 'Bez stíšenia na konci' : 'Stíšenie na konci', v: 'fo' },
          { sep: true },
          linked ? { label: 'Odpojiť zvuk od videa', v: 'unlink' } : { label: 'Pripojiť k videu', v: 'link' },
          { label: 'Odstrániť zvuk', v: 'del' }
        ], pick => {
          if (pick.v === 'open') { if (g) toggleGroup(g); return; }
          if (pick.v === 'fi' || pick.v === 'fo') { const k = pick.v === 'fi' ? 'fadeIn' : 'fadeOut', nv = !first[k]; for (const i of its) i[k] = nv; }
          else if (pick.v === 'unlink') { const ng = uid(); for (const i of its) i.g = ng; }
          else if (pick.v === 'link') { const vv = videoFor(first); if (vv) { if (!vv.g) vv.g = uid(); for (const i of its) i.g = vv.g; } }
          else if (pick.v === 'del') { P.items = P.items.filter(i => !ids.includes(i.id)); sel.clear(); dropUnusedLanes(); }
          commit(); renderTimeline(); renderInsp(); syncMedia(true);
        });
        return;
      }
      const it = P.items.find(i => i.id === el.dataset.id); if (!it) return;
      const kd = e.target.closest('.st-kfd');
      if (kd) {
        const T = Number(kd.dataset.kt);
        sel = new Set([it.id]); kfSel = { id: it.id, t: T };
        renderTimelineSel(); $$('.st-kfd', lanesEl).forEach(x => x.classList.toggle('on', x === kd)); seek(it.start + T, false); renderInsp();
        const k0 = Object.values(it.kf || {}).map(tr => tr.find(x => Math.abs(x.t - T) < 1 / 120)).find(Boolean) || {};
        const last = KF.times(it).every(x => x <= T + 1 / 120);
        const at = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }), contains: () => false, classList: { contains: () => false, add() { }, remove() { } } };
        menu(at, [{ label: 'Odstrániť keyframe', v: 'del', sub: 'Delete' }, ...(last ? [] : [{ sep: true }, { head: 'Krivka do ďalšieho' }, ...Object.entries(KF.EASES).map(([key, x]) => ({ label: x.l, v: 'ease:' + key, checked: (k0.ease || 'linear') === key }))])], pick => {
          if (pick.v === 'del') deleteKeyAt(it, T);
          else if (pick.v.startsWith('ease:')) { KF.setEase(it, T, pick.v.slice(5)); commit(); renderInsp(); syncMedia(true); drawFrame(); }
        });
        return;
      }
      if (!sel.has(it.id)) { sel = groupSel(it); renderTimelineSel(); renderInsp(); }
      const under = t > it.start + 0.05 && t < end(it) - 0.05;
      const l = lane(it.lane);
      // rýchle menu: len to, čo sa robí často a hneď. Rýchlosť, stmievanie a ostatné nastavenia sú v inšpektore vpravo.
      const items = [];
      const pickedNow = P.items.filter(i => sel.has(i.id));
      if (pickedNow.length > 1 && pickedNow.some(i => i.kind === 'video') && pickedNow.some(i => i.kind === 'audio') && new Set(pickedNow.map(i => i.g)).size > 1) items.push({ label: 'Prepojiť vybrané', v: 'linkSel' }, { sep: true });
      if (it.kind === 'text') items.push({ label: 'Upraviť text', v: 'edit' });
      items.push({ label: 'Rozdeliť na hlave', v: 'split', sub: 'S', disabled: !under }, { label: 'Orezať začiatok po hlavu', v: 'trimL', sub: 'Q', disabled: !under }, { label: 'Orezať koniec od hlavy', v: 'trimR', sub: 'W', disabled: !under });
      items.push({ sep: true }, { label: 'Kopírovať', v: 'copy', sub: 'Ctrl+C' }, { label: 'Duplikovať', v: 'dup', sub: 'Ctrl+D' });
      if (it.kind === 'video' && group(it).length > 1) items.push({ label: 'Odpojiť zvuk', v: 'unlink' });
      else if (it.kind === 'video' && orphanAudio(it).length) items.push({ label: 'Pripojiť zvuk späť', v: 'link' });
      if (it.kind === 'audio' && group(it).length > 1) items.push({ label: 'Odpojiť od videa', v: 'unlinkA' });
      if (it.kind === 'audio' && group(it).length === 1 && !lane(it.lane).music && videoFor(it)) items.push({ label: 'Pripojiť k videu', v: 'linkA' });
      items.push({ sep: true }, { label: 'Odstrániť', v: 'del', sub: 'Del' }, { label: 'Odstrániť a zavrieť medzeru', v: 'ripple', sub: 'Shift+Del' });
      const at = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }), contains: () => false, classList: { contains: () => false, add() { }, remove() { } } };
      menu(at, items, pick => {
        const v = pick.v;
        if (v === 'edit') { tab = 'text'; topics.text = 'text'; renderInsp(); setTimeout(() => { const ta = q('#stTxtIn'); if (ta) { ta.focus(); ta.select(); } }, 30); }
        else if (v === 'split') splitAt(t);
        else if (v === 'dup') duplicateSel();
        else if (v === 'copy') copySel(false);
        else if (v === 'cut') copySel(true);
        else if (v === 'trimL') rippleTrim('l');
        else if (v === 'trimR') rippleTrim('r');
        else if (v === 'unlink' || v === 'unlinkA') { const gid = it.g; for (const m of P.items.filter(x => x.g === gid)) m.g = uid(); commit(); renderInsp(); hint('Zvuk je odpojený, môžeš ho strihať a posúvať zvlášť'); }
        else if (v === 'link') { relink(it); commit(); renderInsp(); hint('Zvuk je zase spojený s videom'); }
        else if (v === 'linkA') { const vv = videoFor(it); if (vv) { if (!vv.g) vv.g = uid(); it.g = vv.g; commit(); renderInsp(); hint('Zvuk je spojený s videom „' + ((src.get(vv.src) || {}).name || 'klip') + '“'); } }
        else if (v === 'linkSel') { if (linkItems(P.items.filter(i => sel.has(i.id)))) { commit(); renderInsp(); hint('Prepojené, hýbu sa spolu'); } }
        else if (v.startsWith('spd:')) { setSpeed(it, Number(v.slice(4))); commit(); renderAll(); }
        else if (v === 'fadeIn' || v === 'fadeOut') { const nv = !it[v]; for (const m of (it.kind === 'video' ? group(it) : [it])) m[v] = nv; commit(); renderTimeline(); renderInsp(); drawFrame(); }
        else if (v === 'mute') { l.mute = !l.mute; commit(); renderTimeline(); renderInsp(); syncMedia(true); }
        else if (v === 'del') deleteSel(false);
        else if (v === 'ripple') deleteSel(true);
      });
    });

    function deleteKeyAt(it, T) {
      for (const p of KF.propsOf(it)) KF.removeKey(it, p.k, T);
      if (kfSel && kfSel.id === it.id) kfSel = null;
      commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
      hint('Keyframe odstránený');
    }
    function selectTrans(bid) {
      const B = P.items.find(i => i.id === bid); if (!B) return;
      trSel = bid; sel = new Set(); kfSel = null;
      renderTimeline(); renderInsp();
      const tr = transOf(B); seek(tr ? tr.w0 - 0.3 : B.start - 0.5, false);
    }
    /* dĺžka prechodu ťahaním za okraj jeho pásu na časovej osi (po 0,05 s, s Alt plynulo) */
    function dragTrans(bid, e) {
      const B = P.items.find(i => i.id === bid), A = B && prevAdj(B); if (!B || !A || !B.tin) return;
      if (playing) pause();
      const maxD = Math.min(2, len(A) * 0.9, len(B) * 0.9), x0 = e.clientX;
      trSel = bid; sel = new Set(); kfSel = null; renderTimeline(); renderInsp();
      let moved = false;
      const paint = () => {
        const tr = transOf(B); if (!tr) return;
        const hx = pxLen(tr.d / 2, 12);
        for (const n of lanesEl.querySelectorAll(`.st-trw[data-tw="${bid}"]`)) n.style.width = pxAt(tr.d);
        for (const n of lanesEl.querySelectorAll(`.st-trh[data-tb="${bid}"]`)) n.style.left = `calc(${pxAt(B.start)} ${n.classList.contains('l') ? '-' : '+'} ${hx})`;
        const r = q('#stTd'); if (r) { r.value = tr.d; fillRange(r); const v = r.closest('.st-f').querySelector('.st-tc'); if (v) v.textContent = tr.d.toFixed(2).replace('.', ',') + ' s'; }
      };
      const move = ev => {
        if (!moved && Math.abs(ev.clientX - x0) < 3) return;
        moved = true;
        let d = Math.abs(timeAt(ev.clientX) - B.start) * 2;
        if (!ev.altKey) d = Math.round(d * 20) / 20;
        B.tin.d = clamp(d, 0.1, maxD);
        paint(); hint(`Prechod ${B.tin.d.toFixed(2).replace('.', ',')} s`);
        if (!playing) { syncMedia(true); drawFrame(); }
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (moved) commit(); renderTimeline(); renderInsp(); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    }
    function setTrans(B, type, d) {
      if (!type) { delete B.tin; }
      else B.tin = { type, d: d || (B.tin && B.tin.type ? B.tin.d : TRANS[type].d) || TRANS[type].d };
      commit(); renderTimeline(); renderInsp(); syncMedia(true); drawFrame();
    }
    /* prechod na strih najbližší k hlave (alebo na začiatok vybraného klipu) */
    function cutNear() {
      const pk = P.items.find(i => sel.has(i.id) && i.kind === 'video');
      if (pk && prevAdj(pk)) return pk;
      const cands = videoItems().filter(B => prevAdj(B));
      return cands.sort((x, y) => Math.abs(x.start - t) - Math.abs(y.start - t))[0] || null;
    }
    function previewTrans(B) {
      const tr = transOf(B); if (!tr) return;
      if (playing) pause();
      seek(Math.max(0, tr.w0 - 0.6)); playFor((tr.d + 1.2) * 1000);
    }
    function transPanel() {
      const B = P.items.find(i => i.id === trSel); if (!B) return '<p class="st-note">Prechod nie je k dispozícii.</p>';
      const tr = transOf(B), cur = tr ? tr.type : null;
      const d = tr ? tr.d : 0.5, maxD = Math.min(2, len(B) * 0.9, prevAdj(B) ? len(prevAdj(B)) * 0.9 : 2);
      return `<div class="st-ih"><b>Prechod</b><span>${tc(B.start)}</span></div>
        <div class="st-trg">${Object.entries(TRANS).map(([k, x]) => `<button type="button" class="st-trc${cur === k ? ' on' : ''}" data-tt="${k}"><i class="st-trp tp-${k}"><b></b><em></em></i><span>${x.l}</span></button>`).join('')}</div>
        ${tr ? `${card(slide('Dĺžka', d, d.toFixed(2).replace('.', ',') + ' s', 'id="stTd"', { min: 0.1, max: maxD.toFixed(2), step: 0.05 }))}
        <div class="st-row2"><button type="button" class="btn" data-ta="play">${I.play}<span>Prehrať</span></button><button type="button" class="btn danger" data-ta="del">Odstrániť</button></div>
        ${TRANS[cur].ov ? `<p class="st-note sm">Pri prelínaní a posunoch klipy pokračujú za strihom. Keď za strihom nie je záber, podrží sa posledná snímka.</p>` : ''}`
        : `<p class="st-note">Vyber druh prechodu. Pri prejdení myšou ukážka ukáže, ako vyzerá.</p>`}`;
    }
    function bindTrans(el) {
      const B = P.items.find(i => i.id === trSel); if (!B) return;
      $$('[data-tt]', el).forEach(b => b.onclick = () => { setTrans(B, b.dataset.tt); previewTrans(B); });
      const r = el.querySelector('#stTd');
      if (r) {
        r.oninput = () => { B.tin.d = Number(r.value); const v = r.parentElement.querySelector('.st-tc'); if (v) v.textContent = Number(r.value).toFixed(2).replace('.', ',') + ' s'; requestDraw(); if (!playing) syncMedia(true); };
        r.onchange = () => { commit(); renderTimeline(); };
      }
      const pl = el.querySelector('[data-ta=play]'); if (pl) pl.onclick = () => previewTrans(B);
      const dl = el.querySelector('[data-ta=del]'); if (dl) dl.onclick = () => { setTrans(B, null); hint('Prechod odstránený'); };
    }
    /* ---------- speed ramp: predvoľby ---------- */
    const RAMPS = [
      { id: 'none', l: 'Rovnaká' },
      { id: 'slowHead', l: 'Spomalenie na hlave' },
      { id: 'hero', l: 'Hrdina' },
      { id: 'montage', l: 'Montáž' },
      { id: 'up', l: 'Zrýchlenie' },
      { id: 'down', l: 'Spomalenie' }
    ];
    function rampId(v) { return v.rampPreset && ramped(v) ? v.rampPreset : 'none'; }
    /* zmena dĺžky klipu (rýchlosť): nasledujúce položky, ktoré naň nadväzovali alebo by sa prekryli, sa posunú */
    function afterLenChange(it, oldEnd) {
      const nd = end(it), delta = nd - oldEnd; if (Math.abs(delta) < 1e-3) return;
      const grp = new Set(group(it));
      const adj = P.items.some(o => !grp.has(o) && o.kind === 'video' && Math.abs(o.start - oldEnd) < 0.04);
      if (delta > 0 || adj) { for (const o of P.items) if (!grp.has(o) && o.start >= oldEnd - 0.04) { o.start += delta; if (o.kind === 'text') o.end += delta; } shiftMarks(oldEnd, delta); }
    }
    function applyRamp(v, id) {
      const oldEnd = end(v), before0 = startsNow();
      if (v.kf && v.kf.speed) delete v.kf.speed;
      const s0 = sp(v), L = len(v), T = clamp(t - v.start, 0, L);
      const put = pts => { for (const [tt, val, e] of pts) KF.setKey(v, 'speed', clamp(tt, 0, L), clamp(val, 0.1, 4), e || 'inout'); };
      if (id === 'slowHead') put([[T - 0.35, s0], [T, s0 * 0.25, 'hold'], [T + 0.9, s0 * 0.25], [T + 1.25, s0]].filter(x => x[0] >= 0 && x[0] <= L));
      if (id === 'hero') put([[0, s0], [L * 0.35, s0], [L * 0.45, s0 * 0.3, 'hold'], [L * 0.6, s0 * 0.3], [L * 0.7, s0]]);
      if (id === 'montage') put([[0, s0 * 2], [L * 0.38, s0 * 2], [L * 0.46, s0 * 0.4], [L * 0.58, s0 * 0.4], [L * 0.66, s0 * 2]]);
      if (id === 'up') put([[0, s0 * 0.5], [L, s0 * 2]]);
      if (id === 'down') put([[0, s0 * 2], [L, s0 * 0.5]]);
      v.rampPreset = id === 'none' ? null : id;
      afterLenChange(v, oldEnd);
      commit(); renderTimeline(); glideFrom(before0); renderInsp(); syncMedia(true); drawFrame();
      if (id !== 'none') { hint(`${RAMPS.find(r => r.id === id).l}: rýchlosť ako keyframy, doladíš ich pod Viac možností`); seek(Math.max(v.start, id === 'slowHead' ? v.start + T - 0.6 : v.start)); playFor(Math.min(4000, (id === 'slowHead' ? 3 : len(v)) * 1000)); }
    }
    /* ---------- panel vpravo: témy ----------
       Naraz je vidno jednu tému (Obraz, Rýchlosť, Farby, Pohyb, Zvuk). Navrchu je to, čo treba najčastejšie,
       jemné nastavenia sú pod „Viac možností“. Zvolená téma aj rozbalenie sa pamätajú. */
    let topics = { video: 'obraz', text: 'text', audio: 'vol' }, moreOpen = {}, kfEach = false;
    try { const o = JSON.parse(localStorage.getItem('studio.insp') || '{}'); topics = { ...topics, ...o.topics }; moreOpen = o.more || {}; kfEach = !!o.kfEach; } catch (e) { }
    const saveInsp = () => { try { localStorage.setItem('studio.insp', JSON.stringify({ topics, more: moreOpen, kfEach })); } catch (e) { } };
    const card = (body, title = '', extra = '') => `<div class="st-card">${title || extra ? `<div class="st-cardh"><b>${title}</b>${extra}</div>` : ''}${body}</div>`;
    const more = (k, body, title = 'Viac možností') => `<div class="st-sec st-more${moreOpen[k] ? '' : ' closed'}" data-key="more-${k}">
        <button type="button" class="st-sect" data-more="${k}" aria-expanded="${!!moreOpen[k]}">${IC.chev}<span>${title}</span></button>
        <div class="st-secb"><div class="st-seci">${body}</div></div></div>`;
    /* posuvník v jednom riadku: názov · posuvník · hodnota (klik na hodnotu = napísať presné číslo) */
    const slide = (label, val, txt, attrs, { min = 0, max = 100, step = 1, mul = 1, tail = '', cls = '', dot = '' } = {}) => {
      const name = esc(String(label).replace(/<[^>]+>/g, ''));
      return `<div class="st-f st-sl${cls ? ' ' + cls : ''}"><span class="lbl" title="${name}">${dot ? `<i style="background:${dot}"></i>` : ''}<span>${label}</span></span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" ${attrs} data-mul="${mul}" aria-label="${name}"><button type="button" class="st-tc" data-num title="Klikni a napíš presnú hodnotu">${txt}</button>${tail}</div>`;
    };
    function bindMore(el) {
      $$('[data-more]', el).forEach(b => b.onclick = () => {
        const k = b.dataset.more, s = b.closest('.st-more'), open = s.classList.contains('closed');
        s.classList.toggle('closed', !open); b.setAttribute('aria-expanded', String(open));
        moreOpen[k] = open; saveInsp();
        if (open) setTimeout(() => { if (s.isConnected) s.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }, 200);
      });
      // presná hodnota: pole sa otvorí na mieste čísla, Enter potvrdí, Esc zruší
      $$('[data-num]', el).forEach(b => b.onclick = () => {
        const r = b.parentElement.querySelector('input[type=range]'); if (!r) return;
        const inp = document.createElement('input'), mul = Number(r.dataset.mul) || 1; let done = false;
        inp.type = 'text'; inp.inputMode = 'decimal'; inp.className = 'st-tc st-num'; inp.value = String(+(Number(r.value) * mul).toFixed(2)).replace('.', ',');
        const fin = ok => {
          if (done) return; done = true;
          const x = parseFloat(inp.value.replace(',', '.')); inp.replaceWith(b);
          if (!ok || !Number.isFinite(x)) return;
          r.value = String(x / mul); r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true }));
        };
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); fin(true); } if (e.key === 'Escape') fin(false); });
        inp.addEventListener('blur', () => fin(true));
        b.replaceWith(inp); inp.focus(); inp.select();
      });
    }

    /* ---------- keyframy v inšpektore ---------- */
    /* keyframe na prehrávacej hlave: je tam → zmaž; nie je → pridaj (prvý zapne animáciu všetkých vlastností skupiny) */
    function showKeyTopic(it, T) {
      if (it.kind === 'audio') { topics.audio = 'vol'; return; }
      const only = KF.keyAt(it, 'speed', T) && !MOTION_KEYS[it.kind].some(k => KF.keyAt(it, k, T));
      if (it.kind === 'video') tab = 'klip';
      topics[it.kind] = only ? 'rychlost' : 'pohyb'; if (only) moreOpen.rychlost = true;
    }
    function toggleKeys(it, keys) {
      const Tn = itT(it), oe = end(it);
      const here = keys.filter(k => KF.keyAt(it, k, Tn));
      if (here.length) { for (const k of here) KF.removeKey(it, k, Tn); kfSel = null; hint('Keyframe odstránený'); }
      else {
        const anim = keys.filter(k => KF.animated(it, k)), first = !anim.length;
        for (const k of (first ? keys : anim)) KF.setKey(it, k, Tn, KF.at(it, k, Tn));
        kfSel = { id: it.id, t: Tn }; showKeyTopic(it, Tn);
        hint(first ? 'Animácia zapnutá · posuň hlavu inam a zmeň obraz, keyframe pribudne sám' : 'Keyframe pridaný');
      }
      if (keys.includes('speed')) afterLenChange(it, oe);
      commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
    }
    /* tlačidlo Keyframe pri prehrávaní (A): stále na tom istom mieste, pre položku, ktorú ukazuje inšpektor.
       Ukazuje, čo sa stane: Animovať → Pridať keyframe → Odstrániť keyframe; „zmena = keyframe“, keď sa nahráva pohyb. */
    const MOTION_KEYS = { video: ['scale', 'x', 'y', 'rot'], text: ['x', 'y', 'scale', 'rot'], audio: ['vol'] };
    let kctlSig = '';
    function updKeyCtl() {
      const box = q('#stKctl'); if (!box) return;
      const it = inspIt && P.items.includes(inspIt) ? inspIt : null, keys = it && MOTION_KEYS[it.kind];
      if (!keys) { if (!box.hidden) { box.hidden = true; kctlSig = ''; } return; }
      const T = itT(it), inside = t >= it.start - 1e-4 && t <= end(it) + 1e-4;
      const anim = keys.some(k => KF.animated(it, k)), on = inside && keys.some(k => KF.keyAt(it, k, T));
      const times = kTimes(it), prev = times.some(x => x < T - 1 / 120), next = times.some(x => x > T + 1 / 120);
      const sig = [it.id, anim, on, inside, prev, next].join('|');
      if (sig === kctlSig && !box.hidden) return;
      kctlSig = sig; box.hidden = false;
      const b = q('#stKey');
      b.classList.toggle('on', on); b.classList.toggle('anim', anim && !on); b.disabled = !inside;
      b.innerHTML = `${on ? IC.kf : IC.kfo}<span>${!inside ? 'Mimo klipu' : on ? 'Keyframe' : anim ? 'Pridať' : 'Animovať'}</span>`;
      b.title = !inside ? 'Prehrávacia hlava je mimo vybranej položky' : on ? 'Na hlave je keyframe · klik ho odstráni (A)' : anim ? 'Pridať keyframe na hlavu (A) · zmena polohy, veľkosti či otočenia ho pridá aj sama' : 'Animovať od tohto miesta (A): zapamätá hodnoty, potom posuň hlavu inam a zmeň obraz';
      q('#stKp').disabled = !prev; q('#stKn').disabled = !next;
      box.classList.toggle('st-krec', anim && !on && inside);
    }
    function jumpKey(dir) {
      const it = inspIt && P.items.includes(inspIt) ? inspIt : null; if (!it || !MOTION_KEYS[it.kind]) return;
      const T = itT(it), times = kTimes(it);
      const x = dir < 0 ? times.filter(v => v < T - 1 / 120).pop() : times.find(v => v > T + 1 / 120);
      if (x == null) { hint(dir < 0 ? 'Pred hlavou už nie je keyframe' : 'Za hlavou už nie je keyframe'); return; }
      kfSel = { id: it.id, t: x }; seek(it.start + x, false); renderTimeline(); renderInsp();
    }
    q('#stKey').onclick = () => { const it = inspIt; if (it && MOTION_KEYS[it.kind]) { if (playing) pause(); toggleKeys(it, MOTION_KEYS[it.kind]); } };
    q('#stKp').onclick = () => jumpKey(-1);
    q('#stKn').onclick = () => jumpKey(1);
    const itT = it => clamp(t - it.start, 0, len(it));
    /* časy keyframov, ktoré sú v položke (mimo nej môžu byť susedné keyframy z rozdelenia — tie sa neukazujú) */
    const kTimes = it => { const L = len(it); return KF.times(it).filter(x => x >= -1e-4 && x <= L + 1e-4); };
    // čas keyframu, s ktorým sa pracuje: vybraný na osi, inak ten pod prehrávacou hlavou
    function curKeyT(it) {
      if (kfSel && kfSel.id === it.id) return kfSel.t;
      const T = itT(it); const k = kTimes(it).find(x => Math.abs(x - T) < 1 / 60); return k != null ? k : null;
    }
    /* riadky vlastností; kosoštvorce pri každej hodnote sú len pre toho, kto si ich zapne (kfEach) */
    function propRows(it, keys) {
      const T = itT(it);
      return KF.propsOf(it).filter(p => keys.includes(p.k)).map(p => {
        const v = KF.at(it, p.k, T), on = !!KF.keyAt(it, p.k, T), anim = KF.animated(it, p.k);
        const tail = kfEach ? `<button type="button" class="st-kb${on ? ' on' : ''}" data-kb="${p.k}" title="${on ? 'Odstrániť keyframe' : anim ? 'Pridať keyframe na prehrávaciu hlavu' : 'Animovať: pridá prvý keyframe na prehrávaciu hlavu'}" aria-label="Keyframe ${p.l}">${on ? IC.kf : IC.kfo}</button>` : '';
        return slide(p.l, v, p.fmt(v), `data-kp="${p.k}"`, { min: p.min, max: p.max, step: p.step, mul: p.k === 'rot' || p.k === 'speed' ? 1 : 100, tail, cls: anim ? 'anim' : '' });
      }).join('');
    }
    /* pás keyframov: celá dĺžka položky, kosoštvorce, prehrávacia hlava; klik = skok, ťahanie kosoštvorca = posun */
    function kfStrip(it, keys) {
      const L = len(it) || 1, T = itT(it), kt = curKeyT(it);
      const times = [...new Set(keys.flatMap(k => (it.kf && it.kf[k] || []).map(x => Math.round(x.t * 1000))))].map(x => x / 1000).filter(x => x >= -1e-4 && x <= L + 1e-4).sort((a, b) => a - b);
      const prev = times.filter(x => x < T - 1 / 120).pop(), next = times.find(x => x > T + 1 / 120);
      return `<div class="st-kst">
          <button type="button" class="st-ico sm" data-kn="prev" ${prev == null ? 'disabled' : ''} title="Predošlý keyframe" aria-label="Predošlý keyframe">${IC.kprev}</button>
          <div class="st-kstr" data-strip>${times.map(x => `<i class="st-ksd${kt != null && Math.abs(kt - x) < 1 / 120 ? ' on' : ''}" data-st="${x}" style="left:${x / L * 100}%"></i>`).join('')}<b class="st-ksh" style="left:${T / L * 100}%"></b></div>
          <button type="button" class="st-ico sm" data-kn="next" ${next == null ? 'disabled' : ''} title="Ďalší keyframe" aria-label="Ďalší keyframe">${IC.knext}</button>
        </div>`;
    }
    /* úsek, ktorého priebeh sa nastavuje: od vybraného keyframu (alebo keyframu pod hlavou), inak úsek, v ktorom hlava práve je */
    function segKeyT(it, keys) {
      const times = [...new Set(keys.flatMap(k => (it.kf && it.kf[k] || []).map(x => Math.round(x.t * 1000))))].map(x => x / 1000).sort((a, b) => a - b);
      if (times.length < 2) return null;
      const kt = curKeyT(it), T = itT(it);
      let i = kt == null ? -1 : times.findIndex(x => Math.abs(x - kt) < 1 / 120);
      if (i < 0) i = times.filter(x => x <= T + 1e-4).length - 1;
      i = clamp(i, 0, times.length - 2);
      return times[i];
    }
    function easeRow(it, keys) {
      const st = segKeyT(it, keys); if (st == null) return '';
      const k0 = keys.map(k => (it.kf && it.kf[k] || []).find(x => Math.abs(x.t - st) < 1 / 120)).find(Boolean) || {};
      return `<div class="st-f st-ease"><span class="lbl">Priebeh pohybu v tomto úseku</span>
        <div class="st-cchips" data-et="${st}">${Object.entries(KF.EASES).map(([key, e]) => `<button type="button" class="st-cchip${(k0.ease || 'linear') === key ? ' on' : ''}" data-ease="${key}">${e.l}</button>`).join('')}${k0.ease === 'custom' ? '<button type="button" class="st-cchip on" disabled title="Tvar si upravil v grafe">Vlastný</button>' : ''}</div></div>`;
    }
    /* karta Animácia: bez keyframov jedno tlačidlo a jedna veta, s keyframami pás, priebeh a krivka.
       Pridávanie a mazanie keyframu na hlave je len na jednom mieste: tlačidlo pri prehrávaní (A). */
    function animCard(it, keys, tip) {
      const anim = keys.some(k => KF.animated(it, k)), ks = keys.join(',');
      if (!anim) return card(`<button type="button" class="btn st-wide" data-kall="${ks}">${IC.kfo}<span>Animovať od tohto miesta</span></button>
          <p class="st-note sm">${tip || 'Potom posuň hlavu inam a zmeň hodnotu alebo obraz. Pohyb medzi tým vznikne sám.'}</p>`);
      return card(`${kfStrip(it, keys)}${easeRow(it, keys)}
          <div class="st-row2"><button type="button" class="btn" data-graph="${ks}" title="Krivka pohybu v čase: jemné doladenie (G)">${IC.graph}<span>Krivka</span></button><button type="button" class="btn" data-kclear="${ks}" title="Odstráni všetky keyframy, hodnoty ostanú ako teraz">${IC.x}<span>Bez animácie</span></button></div>
          <p class="st-note sm">Zmeň hodnotu na inom mieste a keyframe pribudne sám.</p>`, 'Animácia', `<span class="st-tc dim">${kfCount(it, keys)}</span>`);
    }
    const kfEachRow = () => `<label class="toggle"><input type="checkbox" data-kfeach${kfEach ? ' checked' : ''}><span>Keyframe pri každej hodnote zvlášť</span></label>`;
    const kfCount = (it, keys) => { const L = len(it); const n = new Set(keys.flatMap(k => (it.kf && it.kf[k] || []).filter(x => x.t >= -1e-4 && x.t <= L + 1e-4).map(x => Math.round(x.t * 1000)))).size; return n ? `${n} ${n === 1 ? 'keyframe' : n < 5 ? 'keyframy' : 'keyframov'}` : 'bez animácie'; };
    /* väzby animácie; it = položka, ktorú inšpektor práve ukazuje (nikdy iná zo skupiny) */
    function bindMotion(el, it) {
      const T = () => itT(it);
      $$('[data-kp]', el).forEach(r => {
        const k = r.dataset.kp, p = KF.propsOf(it).find(x => x.k === k); if (!p) return;
        r.oninput = () => {
          if (k === 'speed' && r._oldEnd == null) r._oldEnd = end(it);
          const v = Number(r.value); KF.set(it, k, T(), v);
          const val = r.parentElement.querySelector('[data-num]'); if (val) val.textContent = p.fmt(v);
          if (!playing) { syncMedia(false); txtDrawn = true; drawFrame(); }
        };
        r.onchange = () => { if (k === 'speed' && r._oldEnd != null) { afterLenChange(it, r._oldEnd); r._oldEnd = null; it.rampPreset = null; } commit(); renderTimeline(); renderInsp(); };
        r.ondblclick = () => { KF.set(it, k, T(), p.def != null && !(it.kind === 'text' && (k === 'x' || k === 'y')) ? p.def : KF.at(it, k, T())); commit(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame(); };
      });
      $$('[data-kb]', el).forEach(b => b.onclick = () => {
        const k = b.dataset.kb, Tn = T();
        const oe = end(it);
        if (KF.keyAt(it, k, Tn)) KF.removeKey(it, k, Tn); else { KF.setKey(it, k, Tn, KF.at(it, k, Tn)); kfSel = { id: it.id, t: Tn }; }
        if (k === 'speed') afterLenChange(it, oe);
        commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
        const nb = q(`#stInsp [data-kb="${k}"]`); if (nb && nb.classList.contains('on')) nb.classList.add('pop');
      });
      $$('[data-kn]', el).forEach(b => b.onclick = () => {
        const strip = b.parentElement.querySelector('[data-strip]');
        const times = strip ? [...strip.querySelectorAll('[data-st]')].map(x => Number(x.dataset.st)) : KF.times(it), Tn = T();
        if (b.dataset.kn === 'prev') { const x = times.filter(v => v < Tn - 1 / 120).pop(); if (x != null) { kfSel = { id: it.id, t: x }; seek(it.start + x, false); } }
        if (b.dataset.kn === 'next') { const x = times.find(v => v > Tn + 1 / 120); if (x != null) { kfSel = { id: it.id, t: x }; seek(it.start + x, false); } }
        renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
      });
      $$('[data-graph]', el).forEach(b => b.onclick = e => { e.stopPropagation(); const ks = b.dataset.graph.split(','); openGraph(it, ks.find(x => KF.animated(it, x)) || ks[0]); });
      $$('[data-kclear]', el).forEach(b => b.onclick = e => {
        e.stopPropagation();
        const Tn = T(), oe = end(it);
        for (const k of b.dataset.kclear.split(',')) { if (!KF.animated(it, k)) continue; const v = KF.at(it, k, Tn); delete it.kf[k]; KF.setStatic(it, k, v); }
        if (b.dataset.kclear.includes('speed')) { it.rampPreset = null; afterLenChange(it, oe); }
        kfSel = null; commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame(); hint('Animácia zrušená');
      });
      // pás keyframov
      $$('[data-strip]', el).forEach(strip => strip.onpointerdown = e => {
        if (e.button !== 0) return;
        const r = strip.getBoundingClientRect(), L = len(it) || 1;
        const at = x => clamp((x - r.left) / r.width, 0, 1) * L;
        const d = e.target.closest('[data-st]');
        if (!d) { seek(it.start + at(e.clientX), false); kfSel = null; renderInsp(); return; }
        e.preventDefault();
        const T0 = Number(d.dataset.st); let cur = T0, moved = false;
        kfSel = { id: it.id, t: T0 }; seek(it.start + T0, false);
        strip.setPointerCapture(e.pointerId);
        const others = KF.times(it).filter(x => Math.abs(x - T0) > 1 / 120);
        const move = ev => {
          if (!moved && Math.abs(ev.clientX - e.clientX) < 3) return;
          moved = true;
          const nt = at(ev.clientX); if (others.some(x => Math.abs(x - nt) < 1 / 60)) return;
          KF.moveTime(it, cur, nt); cur = nt; kfSel.t = nt; d.style.left = nt / L * 100 + '%'; d.dataset.st = nt;
          seek(it.start + nt, false);
        };
        const up = () => { strip.removeEventListener('pointermove', move); strip.removeEventListener('pointerup', up); if (moved) commit(); renderTimeline(); renderInsp(); };
        strip.addEventListener('pointermove', move); strip.addEventListener('pointerup', up);
      });
      // jedno tlačidlo: zapne animáciu (prvý keyframe všetkých vlastností sekcie) / pridá keyframe animovaným / odstráni ten na hlave
      $$('[data-kall]', el).forEach(b => b.onclick = () => toggleKeys(it, b.dataset.kall.split(',')));
      $$('[data-ease]', el).forEach(b => b.onclick = () => { const st = Number(b.parentElement.dataset.et); if (!Number.isFinite(st)) return; KF.setEase(it, st, b.dataset.ease); commit(); renderInsp(); syncMedia(true); drawFrame(); geSync(); });
      const ke = el.querySelector('[data-kfeach]'); if (ke) ke.onchange = () => { kfEach = ke.checked; saveInsp(); renderInsp(); };
    }
    /* počas ťahania v náhľade aktualizuj hodnoty bez prekreslenia (položka, ktorú inšpektor ukazuje) */
    function liveMotion() {
      const it = inspIt && P.items.includes(inspIt) ? inspIt : null; if (!it) return;
      const el = q('#stInsp'), T = itT(it);
      for (const p of KF.propsOf(it)) {
        const v = KF.at(it, p.k, T), r = el.querySelector(`[data-kp="${p.k}"]`), val = r && r.parentElement.querySelector('[data-num]');
        if (r) { r.value = v; fillRange(r); }
        if (val) val.textContent = p.fmt(v);
      }
      const sh = el.querySelector('.st-ksh'); if (sh) sh.style.left = T / (len(it) || 1) * 100 + '%';
    }

    /* ---------- graf (ako Graph Editor v After Effects) ----------
       Hodnota jednej vlastnosti v čase. Kosoštvorce (keyframy) sa ťahajú v čase aj hodnote, úchyty menia
       krivku úseku, dvojklik pridá keyframe, ťahaním v prázdnom mieste sa vyberie viac keyframov naraz. */
    const GE_COL = { scale: '#ff9f0a', x: '#ff6961', y: '#30d158', rot: '#64d2ff', speed: '#bf5af2', vol: '#ffd60a' };
    const geEl = () => q('#stGe');
    const geLen = it => ge && ge.drag ? ge.drag.L : Math.max(0.05, len(it));
    const geTrack = () => (ge.it.kf && ge.it.kf[ge.k]) || [];
    const geProp = () => KF.propsOf(ge.it).find(p => p.k === ge.k);
    function openGraph(it, k) {
      if (!it || !KF.propsOf(it).length) return;
      const props = KF.propsOf(it).map(p => p.k);
      const pick = props.includes(k) ? k : props.find(x => KF.animated(it, x)) || props[0];
      const el = geEl(), was = ge && !el.hidden;
      ge = { it, k: pick, sel: new Set(), vr: null };
      const kt = curKeyT(it);
      if (kt != null) { const kk = geTrack().find(x => Math.abs(x.t - kt) < 1 / 120); if (kk) ge.sel.add(kk); }
      el.classList.remove('out'); el.hidden = false;
      if (!was) { el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); }
      geRender(true);
    }
    function closeGraph() {
      if (!ge) return;
      ge = null;
      const el = geEl(); el.classList.add('out');
      setTimeout(() => { if (!ge) { el.hidden = true; el.classList.remove('out', 'in'); el.innerHTML = ''; } }, 200);
    }
    /* po zmene projektu (späť, iný výber) sa graf napojí na aktuálnu položku alebo zavrie */
    function geSync() {
      if (!ge || ge.drag) return;
      if (!P.items.includes(ge.it)) { const n = P.items.find(i => i.id === ge.it.id); if (!n) { closeGraph(); return; } ge.it = n; ge.sel.clear(); }
      geRender(false);
    }
    /* pekné delenie osi */
    function niceTicks(lo, hi, n) {
      const span = hi - lo; if (!(span > 0)) return [lo];
      const raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
      const st = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p, out = [];
      for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-6; v += st) out.push(+v.toFixed(10));
      return out;
    }
    const segBz = k => KF.curveOf(k).slice();
    function setSeg(k, bz) {
      const hit = Object.entries(KF.EASES).find(([, e]) => e.bz && e.bz.every((v, j) => Math.abs(v - bz[j]) < 2e-3));
      if (hit) { k.ease = hit[0]; delete k.bz; } else { k.ease = 'custom'; k.bz = bz.map(v => +v.toFixed(3)); }
    }
    /* body úseku a → b ako Bézierova krivka v grafe (čas, hodnota) */
    const segPts = (a, b) => { const bz = segBz(a), dt = b.t - a.t, dv = b.v - a.v; return [[a.t + bz[0] * dt, a.v + bz[1] * dv], [a.t + bz[2] * dt, a.v + bz[3] * dv]]; };
    function geGeom(refit) {
      const svg = geEl().querySelector('.st-gsvg'), W0 = svg.clientWidth || 600, H0 = svg.clientHeight || 200;
      const it = ge.it, L = geLen(it), p = geProp(), tr = geTrack();
      const ml = 58, mr = 20, mt = 28, mb = 18, pad = L * 0.025, t0 = -pad, t1 = L + pad;
      if (refit || !ge.vr) {
        const vals = [];
        const N = 160; for (let i = 0; i <= N; i++) vals.push(KF.at(it, ge.k, i / N * L));
        for (let i = 0; i < tr.length; i++) { vals.push(tr[i].v); if (i < tr.length - 1 && tr[i].ease !== 'hold') for (const q2 of segPts(tr[i], tr[i + 1])) vals.push(q2[1]); }
        let lo = Math.min(...vals), hi = Math.max(...vals);
        if (hi - lo < 1e-9) { const d = Math.max((p.max - p.min) * 0.05, Math.abs(lo) * 0.15, p.step * 10); lo -= d; hi += d; }
        const m = (hi - lo) * 0.14; ge.vr = [lo - m, hi + m];
      }
      const [v0, v1] = ge.vr, w = W0 - ml - mr, h = H0 - mt - mb;
      return {
        W0, H0, ml, mr, mt, mb, L, t0, t1, v0, v1,
        X: T => ml + (T - t0) / (t1 - t0) * w, T: x => t0 + (x - ml) / w * (t1 - t0),
        Y: v => mt + (1 - (v - v0) / (v1 - v0)) * h, V: y => v0 + (1 - (y - mt) / h) * (v1 - v0)
      };
    }
    const fmtS = s => (Math.round(s * 100) / 100).toString().replace('.', ',') + ' s';
    function geRender(refit) {
      if (!ge) return;
      const el = geEl(), it = ge.it, props = KF.propsOf(it), p = geProp();
      if (!p) { closeGraph(); return; }
      if (!el.querySelector('.st-gsvg')) {
        el.innerHTML = `<div class="st-geh">
            <span class="st-get">${IC.graph}<b>Graf</b><em data-g="name"></em></span>
            <div class="st-gep" data-g="props"></div>
            <span class="grow"></span>
            <div class="st-gee" data-g="eases">
              <button type="button" data-ge="linear" title="Rovnomerne cez vybrané keyframy">Lineárne</button>
              <button type="button" data-ge="easy" title="Plynulo do keyframu aj z neho (F9)">Plynulo <kbd>F9</kbd></button>
              <button type="button" data-ge="in" title="Pred keyframom spomalí (Shift+F9)">Dobeh</button>
              <button type="button" data-ge="out" title="Za keyframom sa pomaly rozbehne (Ctrl+Shift+F9)">Rozbeh</button>
              <button type="button" data-ge="hold" title="Hodnota ostane až po ďalší keyframe, potom skočí">Skok</button>
            </div>
            <button type="button" class="st-ico sm" data-g="fit" title="Prispôsobiť výšku grafu" aria-label="Prispôsobiť">${IC.fitv}</button>
            <button type="button" class="st-ico sm" data-g="x" title="Zavrieť graf (Esc / G)" aria-label="Zavrieť graf">${IC.x}</button>
          </div>
          <div class="st-geb"><svg class="st-gsvg"></svg><p class="st-gtip">Ťahaj kosoštvorce (Shift = len jedným smerom) · úchyty menia krivku · dvojklik pridá keyframe · Delete zmaže</p></div>`;
        geBind(el);
      }
      el.querySelector('[data-g=name]').textContent = it.kind === 'text' ? String(it.text || 'Text').split('\n')[0].slice(0, 28) : String(it.name || (it.src || '').split(/[\\/]/).pop() || '').slice(0, 28);
      const pe = el.querySelector('[data-g=props]');
      const ph = props.map(x => `<button type="button" class="${x.k === ge.k ? 'on' : ''}${KF.animated(it, x.k) ? ' anim' : ''}" data-gk="${x.k}" style="--c:${GE_COL[x.k] || '#ff9f0a'}"><i></i>${x.l}</button>`).join('');
      if (pe._h !== ph) { pe.innerHTML = ph; pe._h = ph; }
      const tr = geTrack();
      for (const s of [...ge.sel]) if (!tr.includes(s)) ge.sel.delete(s);
      $$('[data-ge]', el).forEach(b => b.disabled = !ge.sel.size || tr.length < 2);
      const G = geGeom(refit), c = GE_COL[ge.k] || '#ff9f0a';
      let s = '';
      // mriežka: hodnoty vľavo, čas hore
      for (const v of niceTicks(G.v0, G.v1, Math.max(2, Math.round((G.H0 - G.mt - G.mb) / 46)))) {
        const y = G.Y(v).toFixed(1); s += `<line class="gl" x1="${G.ml}" x2="${G.W0 - G.mr}" y1="${y}" y2="${y}"/><text class="gv" x="${G.ml - 8}" y="${y}">${esc(p.fmt(v))}</text>`;
      }
      for (const T of niceTicks(0, G.L, Math.max(2, Math.round((G.W0 - G.ml - G.mr) / 90)))) {
        const x = G.X(T).toFixed(1); s += `<line class="gl" x1="${x}" x2="${x}" y1="${G.mt}" y2="${G.H0 - G.mb}"/><text class="gt" x="${x}" y="${G.mt - 10}">${fmtS(T)}</text>`;
      }
      // mimo položky
      s += `<rect class="go" x="${G.ml}" y="${G.mt}" width="${Math.max(0, G.X(0) - G.ml)}" height="${G.H0 - G.mt - G.mb}"/><rect class="go" x="${G.X(G.L)}" y="${G.mt}" width="${Math.max(0, G.W0 - G.mr - G.X(G.L))}" height="${G.H0 - G.mt - G.mb}"/>`;
      // krivka (rovnaký výpočet ako náhľad a export)
      const n = Math.max(40, Math.round((G.X(G.L) - G.X(0)) / 2));
      let d = ''; for (let i = 0; i <= n; i++) { const T = i / n * G.L; d += `${i ? 'L' : 'M'}${G.X(T).toFixed(1)},${G.Y(KF.at(it, ge.k, T)).toFixed(1)}`; }
      s += `<path class="gc" d="${d}" style="stroke:${c}"/>`;
      // úchyty vybraných keyframov
      tr.forEach((k, i) => {
        if (!ge.sel.has(k)) return;
        const kx = G.X(k.t), ky = G.Y(k.v);
        if (i < tr.length - 1 && k.ease !== 'hold') { const [p1] = segPts(k, tr[i + 1]); s += `<line class="gh" x1="${kx}" y1="${ky}" x2="${G.X(p1[0])}" y2="${G.Y(p1[1])}"/><circle class="gb" data-hh="${i}:o" cx="${G.X(p1[0])}" cy="${G.Y(p1[1])}" r="5"/><circle class="gx" data-hh="${i}:o" cx="${G.X(p1[0])}" cy="${G.Y(p1[1])}" r="10"/>`; }
        if (i > 0 && tr[i - 1].ease !== 'hold') { const [, p2] = segPts(tr[i - 1], k); s += `<line class="gh" x1="${kx}" y1="${ky}" x2="${G.X(p2[0])}" y2="${G.Y(p2[1])}"/><circle class="gb" data-hh="${i}:i" cx="${G.X(p2[0])}" cy="${G.Y(p2[1])}" r="5"/><circle class="gx" data-hh="${i}:i" cx="${G.X(p2[0])}" cy="${G.Y(p2[1])}" r="10"/>`; }
      });
      tr.forEach((k, i) => {
        const x = G.X(k.t), y = G.Y(k.v), on = ge.sel.has(k);
        s += `<path class="gk${on ? ' on' : ''}" data-i="${i}" d="M${x - 6},${y}L${x},${y - 6}L${x + 6},${y}L${x},${y + 6}Z" style="--c:${c}"><title>${fmtS(k.t)} · ${esc(p.fmt(k.v))}</title></path><circle class="gx k" data-i="${i}" cx="${x}" cy="${y}" r="10"><title>${fmtS(k.t)} · ${esc(p.fmt(k.v))}</title></circle>`;
      });
      if (!tr.length) s += `<text class="ge0" x="${(G.ml + G.W0 - G.mr) / 2}" y="${(G.mt + G.H0 - G.mb) / 2 - 12}">${esc(p.l)} sa zatiaľ nemení</text><text class="ge0 sm" x="${(G.ml + G.W0 - G.mr) / 2}" y="${(G.mt + G.H0 - G.mb) / 2 + 10}">Dvojklikom do grafu pridáš prvý keyframe</text>`;
      const hx = G.X(clamp(t - it.start, -1e9, 1e9));
      s += `<line class="gph" data-g="ph" x1="${hx}" x2="${hx}" y1="${G.mt - 4}" y2="${G.H0 - G.mb}"/>`;
      if (ge.box) { const b = ge.box; s += `<rect class="gm" x="${Math.min(b.x0, b.x1)}" y="${Math.min(b.y0, b.y1)}" width="${Math.abs(b.x1 - b.x0)}" height="${Math.abs(b.y1 - b.y0)}"/>`; }
      const svg = el.querySelector('.st-gsvg');
      svg.setAttribute('viewBox', `0 0 ${G.W0} ${G.H0}`);
      svg.innerHTML = s;
    }
    function geHead() {
      if (!ge) return;
      const ph = geEl().querySelector('[data-g=ph]'); if (!ph) return;
      const G = geGeom(false), x = G.X(t - ge.it.start);
      ph.setAttribute('x1', x); ph.setAttribute('x2', x);
    }
    /* po zmene hodnôt: náhľad, hodnoty v inšpektore */
    function geLive() { if (!playing) { syncMedia(false); txtDrawn = true; drawFrame(); } liveMotion(); }
    function geDone(oe) {
      const tr = geTrack(); tr.sort((a, b) => a.t - b.t);
      if (ge.k === 'speed' && oe != null) afterLenChange(ge.it, oe);
      commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
      geRender(true);
    }
    /* plynulosť na vybraných keyframoch (obe strany keyframu ako v AE) */
    function geEase(mode) {
      if (!ge) return;
      const tr = geTrack(), oe = end(ge.it); let n = 0;
      tr.forEach((k, i) => {
        if (!ge.sel.has(k)) return;
        const out = i < tr.length - 1 ? k : null, inn = i > 0 ? tr[i - 1] : null;
        const half = (seg, j, xy) => { if (!seg) return; const bz = seg.ease === 'hold' ? [0, 0, 1, 1] : segBz(seg); bz[j] = xy[0]; bz[j + 1] = xy[1]; setSeg(seg, bz); n++; };
        if (mode === 'hold') { if (out) { out.ease = 'hold'; delete out.bz; n++; } return; }
        if (mode === 'linear') { half(out, 0, [0, 0]); half(inn, 2, [1, 1]); }
        if (mode === 'easy') { half(out, 0, [0.42, 0]); half(inn, 2, [0.58, 1]); }
        if (mode === 'in') half(inn, 2, [0.58, 1]);
        if (mode === 'out') half(out, 0, [0.42, 0]);
      });
      if (!n) { hint('Vyber keyframy, medzi ktorými je pohyb'); return; }
      geDone(oe);
      hint({ linear: 'Lineárne', easy: 'Plynulo', in: 'Dobeh pred keyframom', out: 'Rozbeh za keyframom', hold: 'Skok' }[mode]);
    }
    function geDelete() {
      if (!ge || !ge.sel.size) return false;
      const oe = end(ge.it), tr = geTrack();
      for (const k of [...ge.sel]) KF.removeKey(ge.it, ge.k, k.t);
      ge.sel.clear();
      if (!(ge.it.kf && ge.it.kf[ge.k] && ge.it.kf[ge.k].length)) { /* posledný preč → vlastnosť ostane na hodnote */ }
      geDone(oe); hint(tr.length > 1 ? 'Keyframy odstránené' : 'Keyframe odstránený');
      return true;
    }
    function geBind(el) {
      if (!el._gb) el._gb = true, el.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b || !ge) return;
        if (b.dataset.gk) { ge.k = b.dataset.gk; ge.sel.clear(); ge.vr = null; geRender(true); return; }
        if (b.dataset.ge) { geEase(b.dataset.ge); return; }
        if (b.dataset.g === 'fit') { geRender(true); return; }
        if (b.dataset.g === 'x') closeGraph();
      });
      const svg = el.querySelector('.st-gsvg');
      const pt = e => { const r = svg.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      const snapT = (T, G, alt) => {
        const ph = t - ge.it.start;
        if (!alt && Math.abs(G.X(T) - G.X(ph)) < 7) return ph;
        const f = P.fps || 30; return Math.round(T * f) / f;
      };
      svg.addEventListener('dblclick', e => {
        if (!ge || e.target.closest('[data-i], [data-hh]')) return;
        const G = geGeom(false), [x] = pt(e), T = clamp(snapT(G.T(x), G, e.altKey), 0, G.L), oe = end(ge.it);
        KF.setKey(ge.it, ge.k, T, KF.at(ge.it, ge.k, T));
        const k = geTrack().find(z => Math.abs(z.t - T) < 1e-6); ge.sel = new Set(k ? [k] : []);
        geDone(oe); hint('Keyframe pridaný · ťahaj ho hore/dole');
      });
      svg.addEventListener('pointerdown', e => {
        if (!ge || e.button !== 0) return;
        e.preventDefault(); if (playing) pause();
        const it = ge.it, tr = geTrack(), p = geProp(), [x0, y0] = pt(e);
        const G = geGeom(false), oe = end(it);
        ge.drag = { L: G.L };
        svg.setPointerCapture(e.pointerId);
        let move = null, moved = false;
        const kEl = e.target.closest('[data-i]'), hEl = e.target.closest('[data-hh]');
        if (hEl) {
          // úchyt krivky: vodorovne = ako dlho sa rozbieha/dobieha, zvislo = prekmit
          const [is, side] = hEl.dataset.hh.split(':'), i = Number(is), a = side === 'o' ? tr[i] : tr[i - 1], b2 = side === 'o' ? tr[i + 1] : tr[i];
          const dt = b2.t - a.t, dv = b2.v - a.v, j = side === 'o' ? 0 : 2;
          move = ev => {
            const [x, y] = pt(ev); moved = true;
            const bz = segBz(a);
            bz[j] = clamp((G.T(x) - a.t) / dt, 0, 1);
            if (Math.abs(dv) > 1e-9 && !ev.shiftKey) bz[j + 1] = clamp((G.V(y) - a.v) / dv, -2, 3);
            setSeg(a, bz); geRender(false); geLive();
          };
        } else if (kEl) {
          const k0 = tr[Number(kEl.dataset.i)];
          if (e.shiftKey || e.ctrlKey) { if (ge.sel.has(k0)) ge.sel.delete(k0); else ge.sel.add(k0); }
          else if (!ge.sel.has(k0)) ge.sel = new Set([k0]);
          seek(it.start + k0.t, false);
          geRender(false);
          const ks = tr.filter(k => ge.sel.has(k)), o = ks.map(k => ({ k, t: k.t, v: k.v }));
          // dovolený posun v čase: nesmú preskočiť nevybrané susedné keyframy
          let lo = -1e9, hi = 1e9; const eps = 1 / 120;
          tr.forEach((k, i) => {
            if (!ge.sel.has(k)) return;
            for (let j = i - 1; j >= 0; j--) if (!ge.sel.has(tr[j])) { lo = Math.max(lo, tr[j].t - k.t + eps); break; }
            for (let j = i + 1; j < tr.length; j++) if (!ge.sel.has(tr[j])) { hi = Math.min(hi, tr[j].t - k.t - eps); break; }
            lo = Math.max(lo, -k.t); hi = Math.min(hi, G.L - k.t);
          });
          move = ev => {
            const [x, y] = pt(ev);
            if (!moved && Math.hypot(x - x0, y - y0) < 3) return;
            moved = true;
            let dx = x - x0, dy = y - y0;
            if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
            let dT = G.T(x0 + dx) - G.T(x0); const dV = G.V(y0 + dy) - G.V(y0);
            if (dx) { const nt = snapT(k0.t + dT, G, ev.altKey); dT = nt - o.find(z => z.k === k0).t; }
            dT = clamp(dT, lo, hi);
            for (const z of o) { z.k.t = dx ? z.t + dT : z.t; z.k.v = dy ? clamp(z.v + dV, p.min, p.max) : z.v; }
            hint(`${fmtS(k0.t)} · ${p.fmt(k0.v)}`);
            geRender(false); geLive();
          };
        } else if (y0 < G.mt) {
          // pás s časom hore: posun prehrávacej hlavy
          const sk = ev => { const [x] = pt(ev); seek(it.start + clamp(G.T(x), 0, G.L), false); };
          sk(e); move = ev => { moved = false; sk(ev); };
        } else {
          // ťahanie v prázdnom mieste: výber obdĺžnikom
          const base = e.shiftKey ? new Set(ge.sel) : new Set();
          ge.sel = new Set(base); geRender(false);
          move = ev => {
            const [x, y] = pt(ev);
            if (!ge.box && Math.hypot(x - x0, y - y0) < 4) return;
            ge.box = { x0, y0, x1: x, y1: y };
            const xa = Math.min(x0, x), xb = Math.max(x0, x), ya = Math.min(y0, y), yb = Math.max(y0, y);
            ge.sel = new Set(base); for (const k of tr) { const kx = G.X(k.t), ky = G.Y(k.v); if (kx >= xa && kx <= xb && ky >= ya && ky <= yb) ge.sel.add(k); }
            geRender(false);
          };
        }
        const up = () => {
          svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); svg.removeEventListener('pointercancel', up);
          if (!ge) return;
          ge.drag = null;
          if (ge.box) { ge.box = null; geRender(false); return; }
          if (moved) geDone(oe); else geRender(false);
        };
        svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
      });
      if (!el._ro) { el._ro = new ResizeObserver(() => { if (ge && !el.hidden) geRender(false); }); el._ro.observe(el); }
    }

    /* ---------- inšpektor ----------
       Záložky podľa výberu: klip (video + jeho zvuk) = Klip a Zvuk; len zvuk = Zvuk; text = Text; nič = mix stôp. */
    let inspAt = ''; // téma, ktorá je práve na obrazovke (smer animácie pri prepnutí)
    /* vzhľady: hotové kombinácie jasu, kontrastu a sýtosti (doladiť sa dajú posuvníkmi pod nimi) */
    const LOOKS = [
      { l: 'Pôvodné', b: 1, c: 1, s: 1 }, { l: 'Živé', b: 1.03, c: 1.08, s: 1.35 }, { l: 'Kontrast', b: 1, c: 1.3, s: 1.1 },
      { l: 'Film', b: 0.96, c: 1.15, s: 0.82 }, { l: 'Vyblednuté', b: 1.1, c: 0.82, s: 0.7 }, { l: 'Čiernobiele', b: 1, c: 1.12, s: 0 }
    ];
    const pctS = (label, val, attrs, o = {}) => slide(label, Math.round(val * 100), Math.round(val * 100) + ' %', attrs, { max: 200, ...o });
    function lanesBody() {
      const ls = P.lanes.filter(l => l.kind === 'audio');
      return ls.length ? `${ls.map(l => pctS(`${esc(laneLabel(l))}`, l.vol ?? 1, `data-lvol="${esc(l.id)}"`, { dot: l.c, cls: l.mute ? 'off' : '' })).join('')}<p class="st-note sm">Platí pre celú stopu v projekte.${wa().ok === true ? '' : ' Nad 100 % počuť až vo výslednom videu.'}</p>` : '<p class="st-note">Zatiaľ žiadny zvuk.</p>';
    }
    /* prepínač stmievania + jeho dĺžka (posuvník sa ukáže, keď je zapnuté) */
    function fadeRows(it, pre, lIn, lOut) {
      const L = it._len || len(it), row = (w, lab) => {
        const on = !!it['fade' + w], d = it._len ? (it['fade' + w + 'D'] > 0 ? Math.min(it['fade' + w + 'D'], L / 2) : Math.min(0.5, L / 3)) : fadeD(it, w);
        const max = Math.max(0.2, Math.min(5, L / 2));
        return `<div class="st-fd${on ? ' on' : ''}"><label class="toggle"><input type="checkbox" data-k="${pre}${w}"${on ? ' checked' : ''}><span>${lab}</span></label>
          <div class="st-fdl"><div class="st-fdi"><input type="range" min="0.05" max="${max.toFixed(2)}" step="0.05" value="${d.toFixed(2)}" data-fd="${pre}${w}" aria-label="Dĺžka"><span class="st-tc">${d.toFixed(2).replace('.', ',')} s</span></div></div></div>`;
      };
      return `<div class="st-tg">${row('In', lIn)}${row('Out', lOut)}</div>`;
    }
    function bindFade(el, pre, items) {
      $$(`[data-fd^=${pre}]`, el).forEach(r => {
        const w = r.dataset.fd.slice(pre.length), lab = r.nextElementSibling;
        r.oninput = () => { const d = Number(r.value); for (const m of items()) m['fade' + w + 'D'] = d; lab.textContent = d.toFixed(2).replace('.', ',') + ' s'; fillRange(r); if (!playing) { syncMedia(true); drawFrame(); } };
        r.onchange = () => { commit(); renderTimeline(); };
      });
    }
    const MOVE_KEYS = ['scale', 'x', 'y', 'rot'];
    function topicsFor(v, auds, tx) {
      if (v) return [['obraz', 'Obraz', IC.tFrame], !isImg(v.src) && ['rychlost', 'Rýchlosť', IC.tSpeed], ['farby', 'Farby', IC.tColor], ['pohyb', 'Pohyb', IC.tMove], (auds.length || orphanAudio(v).length) && ['zvuk', 'Zvuk', IC.tSound]].filter(Boolean);
      if (auds.length) return [['vol', 'Hlasitosť', IC.tSound], ['lanes', 'Celé stopy', IC.tLanes]];
      if (tx) return [['text', 'Text', IC.text], ['pohyb', 'Pohyb', IC.tMove], ['anim', 'Objavenie', IC.tPop]];
      return [];
    }
    /* téma: videu patrí `tab` (klip/zvuk podľa toho, na čo sa kliklo) a zapamätaná téma */
    function setTopic(kind, k) { if (kind === 'video') tab = k === 'zvuk' ? 'zvuk' : 'klip'; if (k !== 'zvuk') { topics[kind] = k; saveInsp(); } }
    function fadeCard(it, pre, extra = '') { return card(`${extra}${fadeRows(it, pre, pre === 'fade' ? 'Roztmievanie na začiatku' : 'Zosilnenie na začiatku', pre === 'fade' ? 'Stmievanie na konci' : 'Stíšenie na konci')}`); }
    const TOPIC = {
      obraz(v) {
        const cov = fitMode(v) === 'cover' || (v.zoom || 1) > 1, tr = transOf(v), op = clamp01(v.opacity ?? 1);
        return card(`<div class="seg" data-k="fit"><button type="button" data-v="fit" class="${fitMode(v) === 'fit' ? 'on' : ''}" title="Celý záber, po stranách môžu ostať pruhy">Zmestiť</button><button type="button" data-v="cover" class="${fitMode(v) === 'cover' ? 'on' : ''}" title="Zaplní celý rám, okraje sa orežú">Vyplniť</button></div>
            ${slide('Viditeľnosť', Math.round(op * 100), Math.round(op * 100) + ' %', 'data-k="opacity"')}`)
          + fadeCard(v, 'fade', prevAdj(v) ? `<button type="button" class="btn st-wide" data-act="trin">${IC.trOn}<span>${tr ? 'Prechod: ' + TRANS[tr.type].l : 'Prechod pred klipom'}</span></button>` : '')
          + more('obraz', `${slide('Priblíženie', Math.round((v.zoom || 1) * 100), Math.round((v.zoom || 1) * 100) + ' %', 'data-k="zoom"', { min: 100, max: 400 })}
            ${cov ? slide('Vodorovne', Math.round((v.cx ?? 0.5) * 100), Math.round((v.cx ?? 0.5) * 100) + ' %', 'data-k="cx"') + slide('Zvisle', Math.round((v.cy ?? 0.5) * 100), Math.round((v.cy ?? 0.5) * 100) + ' %', 'data-k="cy"') : ''}
            <p class="st-note sm">${cov ? 'Výrez posunieš aj v náhľade: zapni úpravy (V) a ťahaj s Alt.' : 'Priblížením vyberieš len časť záberu.'}</p>`, 'Výrez záberu');
      },
      rychlost(v) {
        const rmp = ramped(v);
        return card(`<div class="seg" data-k="speed">${SPEEDS.map(r => `<button type="button" data-v="${r}" class="${!rmp && sp(v) === r ? 'on' : ''}">${String(r).replace('.', ',')}×</button>`).join('')}</div>
            ${slowed(v) ? `<label class="toggle" title="Dopočíta chýbajúce snímky. Uvidíš to až vo výslednom videu a export potrvá dlhšie."><input type="checkbox" data-k="interp"${v.interp ? ' checked' : ''}><span>Plynulé spomalenie</span></label>` : ''}`)
          + card(`<div class="st-cchips">${RAMPS.map(r => `<button type="button" class="st-cchip${rampId(v) === r.id ? ' on' : ''}" data-ramp="${r.id}">${r.l}</button>`).join('')}</div>`, 'Zmena počas klipu')
          + more('rychlost', rmp ? `${propRows(v, ['speed'])}${kfStrip(v, ['speed'])}${easeRow(v, ['speed'])}
              <div class="st-row2"><button type="button" class="btn" data-graph="speed" title="Krivka rýchlosti v čase (G)">${IC.graph}<span>Krivka</span></button><button type="button" class="btn" data-kclear="speed">${IC.x}<span>Rovnaká</span></button></div>${kfEachRow()}`
            : `${slide('Presne', sp(v), sp(v).toFixed(2).replace('.', ',') + '×', 'data-k="spx"', { min: 0.1, max: 4, step: 0.05 })}`);
      },
      farby(v) {
        const a = adjOf(v), c = lib().find(x => x.path === v.src), th = isImg(v.src) ? fileUrl(v.src) : c && c.thumb ? fileUrl(c.thumb) : '';
        const near = (x, y) => Math.abs(x - y) < 0.006;
        return card(`<div class="st-looks">${LOOKS.map((o, i) => `<button type="button" class="st-look${near(a.b, o.b) && near(a.c, o.c) && near(a.s, o.s) ? ' on' : ''}" data-look="${i}"><i style="filter:brightness(${o.b}) contrast(${o.c}) saturate(${o.s})${th ? `;background-image:url('${esc(th)}')` : ''}"></i><span>${o.l}</span></button>`).join('')}</div>`)
          + card([['b', 'Jas'], ['c', 'Kontrast'], ['s', 'Sýtosť']].map(([k, l]) => pctS(l, a[k], `data-adj="${k}" title="Dvojklik = pôvodná hodnota"`)).join(''));
      },
      pohyb(it) {
        return card(propRows(it, MOVE_KEYS)) + animCard(it, MOVE_KEYS) + more('pohyb', kfEachRow());
      },
      zvuk(v, auds) {
        if (!auds.length) return card(`<p class="st-note">Zvuk tohto klipu je odpojený.</p><button type="button" class="btn st-wide" data-act="relink">${IC.link}<span>Pripojiť zvuk späť</span></button>`);
        const all = k => auds.every(a => a[k]);
        return card(auds.map(a => { const l = lane(a.lane) || {}; return pctS(esc(l.name || 'Zvuk'), KF.at(a, 'vol', itT(a)), `data-ivol="${a.id}"`, { dot: l.c, cls: (KF.animated(a, 'vol') ? 'anim' : '') + (l.mute ? ' off' : '') }); }).join(''), auds.length > 1 ? 'Len v tomto klipe' : '')
          + fadeCard({ fadeIn: all('fadeIn'), fadeOut: all('fadeOut'), fadeInD: auds[0].fadeInD, fadeOutD: auds[0].fadeOutD, _len: len(auds[0]) }, 'gfade')
          + more('zvuk', `${lanesBody()}${v && group(v).length > 1 ? `<button type="button" class="btn st-wide" data-act="unlink">${IC.link}<span>Odpojiť zvuk od videa</span></button>` : ''}<p class="st-note sm">Hlasitosť v čase: klikni s Alt na jednu stopu na osi.</p>`, 'Celé stopy a odpojenie');
      },
      vol(it) {
        return card(propRows(it, ['vol'])) + animCard(it, ['vol'], 'Napríklad hudba potichu pod rečou: potom posuň hlavu inam a zmeň hlasitosť.') + fadeCard(it, 'afade');
      },
      lanes() { return card(lanesBody()); },
      text(tx) {
        return card(`<textarea id="stTxtIn" rows="2" spellcheck="false" aria-label="Text">${esc(tx.text || '')}</textarea>
            <div class="st-chips">${Object.entries(STYLES).map(([k, s]) => `<button type="button" class="st-chip${tx.style === k ? ' on' : ''}" data-style="${k}" style="font-family:${esc(s.font)};font-weight:${s.w}">${s.l}</button>`).join('')}</div>
            <div class="st-sw">${COLORS.map(c => `<button type="button" class="${(tx.color || '#ffffff') === c ? 'on' : ''}" data-color="${c}" style="--sw:${c}" aria-label="Farba ${c}"></button>`).join('')}<label class="st-swc${COLORS.includes(tx.color || '#ffffff') ? '' : ' on'}" title="Vlastná farba" style="--sw:${esc(tx.color || '#ffffff')}"><input type="color" data-colorx value="${/^#[0-9a-f]{6}$/i.test(tx.color || '') ? tx.color : '#ffffff'}" aria-label="Vlastná farba"></label></div>`)
          + card(`${slide('Veľkosť', Math.round((tx.size || 0.08) * 100), Math.round((tx.size || 0.08) * 100), 'data-k="tsize"', { min: 3, max: 25 })}
            <div class="seg" data-k="pos"><button type="button" data-v="0.15">Hore</button><button type="button" data-v="0.5">Stred</button><button type="button" data-v="${P.fmt === '9:16' ? 0.62 : 0.8}">Dole</button></div>`);
      },
      anim(tx) {
        const chips = (arr, cur, k) => `<div class="st-cchips">${arr.map(x => `<button type="button" class="st-cchip${x.v === cur ? ' on' : ''}" data-${k}="${x.v}">${x.l}</button>`).join('')}</div>`;
        return card(chips(ANIM_IN, tx.animIn || 'none', 'ain'), 'Ako sa objaví') + card(chips(ANIM_OUT, tx.animOut || 'none', 'aout'), 'Ako zmizne');
      }
    };
    function renderInsp() {
      geSync();
      if (ltab === 'fx') renderFx();
      const el = q('#stInsp');
      const picked = P.items.filter(i => sel.has(i.id));
      const v = picked.find(i => i.kind === 'video') || null;
      // klip ukáže svoj prepojený zvuk vždy, aj keď je na osi vybrané len video (klik na keyframe, efekt)
      const auds = (v ? group(v) : picked).filter(i => i.kind === 'audio');
      const tx = !v ? picked.find(i => i.kind === 'text') || null : null;
      let head = '', body = '', item = null, tabs = [], cur = '', who = '';
      const ih = (name, tm, tip) => `<div class="st-ih"><b title="${esc(tip || name)}">${esc(name)}</b><span>${tm}</span></div>`;
      if (trSel) { who = 'tr' + trSel; cur = 'trans'; body = transPanel(); }
      else {
        tabs = topicsFor(v, auds, tx);
        const kind = v ? 'video' : auds.length ? 'audio' : tx ? 'text' : '';
        cur = v && tab === 'zvuk' ? 'zvuk' : topics[kind];
        if (!tabs.some(x => x[0] === cur)) cur = tabs.length ? tabs[0][0] : '';
        who = kind + (v || auds[0] || tx || { id: '' }).id;
        if (v) {
          const s = src.get(v.src) || {}, nm = s.name || srcName(v.src);
          head = ih(nm, tc(len(v)), `${nm} · na osi ${tc(v.start)} – ${tc(end(v))}${isImg(v.src) ? '' : ` · zo záznamu ${tc(v.in)} – ${tc(v.out)}`}`);
          item = cur === 'zvuk' ? null : v; body = TOPIC[cur](v, auds);
        } else if (auds.length) {
          const one = auds.length === 1 ? auds[0] : null, l = one && (lane(one.lane) || {});
          head = ih(one ? (l.music ? srcName(one.src) : laneLabel(l) || 'Zvuk') : `Zvuk klipu · ${auds.length} ${auds.length < 5 ? 'stopy' : 'stôp'}`, tc(len(auds[0])));
          if (cur === 'lanes') body = TOPIC.lanes(); else if (one) { item = one; body = TOPIC.vol(one); } else body = TOPIC.zvuk(null, auds);
          if (one) item = one;
        } else if (tx) { item = tx; head = ih(String(tx.text || '').replace(/\n/g, ' ') || 'Text', tc(len(tx))); body = TOPIC[cur](tx); }
        else { head = ih('Projekt', `${tc(duration())} · ${P.fmt}`); body = `<p class="st-note st-inote">Klikni na klip, zvuk alebo text na časovej osi a tu ho upravíš.</p>${card(lanesBody(), 'Hlasitosť stôp')}`; }
      }
      inspIt = item;
      drawTf(); updKeyCtl();
      // prepnutie témy príde z tej strany, na ktorej téma je; pri zmene hodnoty sa nič neanimuje, prvky ostávajú
      const at = who + '|' + cur, ti = tabs.findIndex(x => x[0] === cur), oi = tabs.findIndex(x => who + '|' + x[0] === inspAt);
      const dir = oi < 0 || ti < 0 ? 0 : Math.sign(ti - oi); inspAt = at;
      Morph(el, `${head}${tabs.length ? `<div class="seg st-topics" role="tablist">${tabs.map(([k, l, ic]) => `<button type="button" role="tab" aria-selected="${cur === k}" data-topic="${k}" class="${cur === k ? 'on' : ''}">${ic}<span>${l}</span></button>`).join('')}</div>` : ''}<div class="st-ib" data-key="${esc(at)}">${body}</div>`);
      const ib = el.querySelector('.st-ib'); if (dir) ib.style.setProperty('--dir', dir);
      fillAll(el); bindMore(el);
      if (trSel) { bindTrans(el); return; }
      // väzby (vždy cez on…, prvky medzi prekresleniami ostávajú)
      const kind = v ? 'video' : auds.length ? 'audio' : 'text';
      $$('[data-topic]', el).forEach(b => b.onclick = () => { setTopic(kind, b.dataset.topic); renderInsp(); });
      const live = (fn, final) => e => { fn(e); if (!playing) { syncMedia(true); drawFrame(); } if (final) { commit(); renderTimeline(); renderInsp(); } else { const tcEl = e.target.parentElement.querySelector('.st-tc'); if (tcEl) tcEl.textContent = e.target.dataset.k === 'tsize' ? e.target.value : e.target.value + ' %'; } };
      if (item) bindMotion(el, item); // animácia patrí len položke, ktorú panel ukazuje
      const one = s2 => el.querySelector(s2), again = () => { commit(); renderTimeline(); renderInsp(); syncMedia(true); drawFrame(); };
      if (v) {
        $$('[data-k=speed] button', el).forEach(b => b.onclick = () => { const b0 = startsNow(); setSpeed(v, Number(b.dataset.v)); v.rampPreset = null; commit(); renderAll(); glideFrom(b0); });
        const sx1 = one('[data-k=spx]');
        if (sx1) {
          sx1.oninput = () => { sx1.parentElement.querySelector('.st-tc').textContent = Number(sx1.value).toFixed(2).replace('.', ',') + '×'; };
          sx1.onchange = () => { const b0 = startsNow(); setSpeed(v, clamp(Number(sx1.value), 0.1, 4)); v.rampPreset = null; commit(); renderAll(); glideFrom(b0); };
        }
        $$('[data-ramp]', el).forEach(b => b.onclick = () => applyRamp(v, b.dataset.ramp));
        const ip = one('[data-k=interp]'); if (ip) ip.onchange = () => { v.interp = ip.checked; commit(); renderTimeline(); hint(ip.checked ? 'Plynulé spomalenie zapnuté (uvidíš ho vo výslednom videu)' : 'Plynulé spomalenie vypnuté'); };
        const ti2 = one('[data-act=trin]'); if (ti2) ti2.onclick = () => selectTrans(v.id);
        $$('[data-k=fit] button', el).forEach(b => b.onclick = () => { v.fit = b.dataset.v; commit(); renderInsp(); syncMedia(true); });
        // farby: 100 % = bez zmeny (vtedy sa úprava z klipu odstráni)
        const setAdj = a => { v.adj = a; if (!adjOn(v)) delete v.adj; };
        $$('[data-look]', el).forEach(b => b.onclick = () => { const o = LOOKS[Number(b.dataset.look)]; setAdj({ b: o.b, c: o.c, s: o.s }); commit(); renderInsp(); syncMedia(true); });
        $$('[data-adj]', el).forEach(r => {
          const set = e => setAdj({ ...adjOf(v), [r.dataset.adj]: Number(e.target.value) / 100 });
          r.oninput = live(set); r.onchange = live(set, true);
          r.ondblclick = () => { r.value = 100; set({ target: r }); commit(); renderInsp(); syncMedia(true); };
        });
        for (const k of ['zoom', 'cx', 'cy', 'opacity']) { const r = one(`[data-k=${k}]`); if (!r) continue; const set = e => { v[k] = Number(e.target.value) / 100; }; r.oninput = live(set); r.onchange = live(set, true); }
        $$('input[type=checkbox][data-k^=fade]', el).forEach(c => c.onchange = () => { for (const m of group(v)) m[c.dataset.k] = c.checked; again(); });
        bindFade(el, 'fade', () => group(v));
        const rl = one('[data-act=relink]'); if (rl) rl.onclick = () => { relink(v); sel = groupSel(v); again(); hint('Zvuk je zase spojený s videom'); };
        const ul = one('[data-act=unlink]'); if (ul) ul.onclick = () => { for (const m of group(v)) if (m !== v) m.g = uid(); v.g = uid(); sel = new Set([v.id]); again(); hint('Zvuk je odpojený, môžeš ho strihať a posúvať zvlášť'); };
      }
      if (auds.length) {
        $$('input[type=checkbox][data-k^=afade]', el).forEach(c => c.onchange = () => { auds[0][c.dataset.k === 'afadeIn' ? 'fadeIn' : 'fadeOut'] = c.checked; again(); });
        $$('input[type=checkbox][data-k^=gfade]', el).forEach(c => c.onchange = () => { for (const a of auds) a[c.dataset.k === 'gfadeIn' ? 'fadeIn' : 'fadeOut'] = c.checked; again(); });
        bindFade(el, 'gfade', () => auds); bindFade(el, 'afade', () => auds.slice(0, 1));
        $$('[data-ivol]', el).forEach(r => { const a = P.items.find(i => i.id === r.dataset.ivol); if (!a) return; const set = e => { KF.set(a, 'vol', itT(a), Number(e.target.value) / 100); }; r.oninput = live(set); r.onchange = live(set, true); });
      }
      $$('[data-lvol]', el).forEach(r => { const l = lane(r.dataset.lvol); if (!l) return; const set = e => { l.vol = Number(e.target.value) / 100; }; r.oninput = live(set); r.onchange = live(set, true); });
      if (tx) {
        const ta = one('#stTxtIn');
        if (ta) {
          ta.oninput = () => { tx.text = ta.value; drawFrame(); const n = lanesEl.querySelector(`[data-id="${tx.id}"] .st-il`); if (n) n.textContent = ta.value.replace(/\n/g, ' ') || 'Text'; };
          ta.onchange = () => commit();
        }
        $$('[data-style]', el).forEach(b => b.onclick = () => { tx.style = b.dataset.style; tx.color = STYLES[tx.style].color; commit(); renderInsp(); drawFrame(); });
        $$('[data-color]', el).forEach(b => b.onclick = () => { tx.color = b.dataset.color; commit(); renderInsp(); drawFrame(); });
        const cx = one('[data-colorx]');
        if (cx) { cx.oninput = () => { tx.color = cx.value; cx.parentElement.style.setProperty('--sw', cx.value); txtDrawn = true; drawFrame(); }; cx.onchange = () => { commit(); renderInsp(); }; }
        const ts = one('[data-k=tsize]'); if (ts) { const set = e => { tx.size = Number(e.target.value) / 100; }; ts.oninput = live(set); ts.onchange = live(set, true); }
        $$('[data-k=pos] button', el).forEach(b => b.onclick = () => { const T = itT(tx); KF.set(tx, 'y', T, Number(b.dataset.v)); KF.set(tx, 'x', T, 0.5); commit(); renderInsp(); txtDrawn = true; drawFrame(); });
        // objavenie a zmiznutie: po výbere sa hneď prehrá
        const show = at2 => { commit(); renderInsp(); if (playing) pause(); seek(Math.max(0, at2)); playFor(1300); };
        $$('[data-ain]', el).forEach(b => b.onclick = () => { tx.animIn = b.dataset.ain; show(tx.start - 0.3); });
        $$('[data-aout]', el).forEach(b => b.onclick = () => { tx.animOut = b.dataset.aout; show(tx.end - 1); });
      }
    }

    /* ---------- ťahanie v náhľade: text (posun) a video (výrez) ---------- */
    /* čo je v náhľade pod kurzorom: text navrchu, potom najvyššia video vrstva */
    function hitAt(e) {
      const r = frame.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H;
      const texts = textItems().filter(it => t >= it.start && t < it.end && String(it.text || '').trim()).reverse();
      for (const it of texts) { const T = t - it.start, ks = KF.at(it, 'scale', T), M = textMetrics(it, H); const cx = KF.at(it, 'x', T) * W, cy = KF.at(it, 'y', T) * H; if (Math.abs(px - cx) < (M.w / 2 + M.padX) * ks && Math.abs(py - cy) < (M.h / 2 + M.padY) * ks) return it; }
      for (const L of [...layersNow].reverse()) { const rr = L.el.getBoundingClientRect(); if (e.clientX >= rr.left && e.clientX <= rr.right && e.clientY >= rr.top && e.clientY <= rr.bottom) return L.p.it; }
      return activeVideo();
    }
    function pickInFrame(it) {
      if (it.kind === 'text') { sel = new Set([it.id]); tab = 'text'; } else { sel = groupSel(it); tab = 'klip'; }
      renderTimelineSel(); renderInsp();
    }
    /* posun položky (poloha X/Y) ťahaním; snap na stred */
    function dragMove(it, e) {
      e.preventDefault(); if (playing) pause();
      const r = frame.getBoundingClientRect(), T = clamp(t - it.start, 0, it.kind === 'text' ? it.end - it.start : len(it));
      const ox = KF.at(it, 'x', T), oy = KF.at(it, 'y', T), x0 = e.clientX, y0 = e.clientY;
      const c0 = it.kind === 'text' ? 0.5 : 0, lo = it.kind === 'text' ? 0 : -1, hi = 1;
      let moved = false;
      const move = ev => {
        if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
        moved = true;
        let nx = ox + (ev.clientX - x0) / r.width, ny = oy + (ev.clientY - y0) / r.height;
        if (!ev.altKey) { if (Math.abs(nx - c0) < 0.012) nx = c0; if (it.kind !== 'text' && Math.abs(ny) < 0.012) ny = 0; }
        KF.set(it, 'x', T, clamp(nx, lo, hi)); KF.set(it, 'y', T, clamp(ny, lo, hi));
        if (it.kind === 'text') { txtDrawn = true; drawFrame(); } else applyMotion(it);
        liveMotion();
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (moved) { commit(); renderTimeline(); renderInsp(); } };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    }
    /* posun výrezu (Vyplniť / priblíženie výrezu): Alt + ťahanie v režime úprav */
    function dragCrop(v, e) {
      e.preventDefault(); if (playing) pause();
      const s = src.get(v.src), ocx = v.cx ?? 0.5, ocy = v.cy ?? 0.5, x0 = e.clientX, y0 = e.clientY;
      const fw = W * fk, fh = H * fk, z = v.zoom || 1, sw0 = (s && s.width) || 1920, sh0 = (s && s.height) || 1080;
      const k = fitMode(v) === 'cover' ? Math.max(fw * z / sw0, fh * z / sh0) : Math.min(fw * z / sw0, fh * z / sh0);
      const ex = Math.max(1, sw0 * k - fw), ey = Math.max(1, sh0 * k - fh);
      let moved = false;
      const move = ev => { moved = true; v.cx = clamp01(ocx - (ev.clientX - x0) / vz / ex); v.cy = clamp01(ocy - (ev.clientY - y0) / vz / ey); placeVideo(v); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (moved) { commit(); renderInsp(); } };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    }
    frame.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('#stTfb')) return;
      const it = hitAt(e);
      if (!it) { clearSel(); return; }
      // bez režimu úprav: klik len vyberie (nič sa omylom nepohne)
      if (!tfOn) { pickInFrame(it); return; }
      pickInFrame(it);
      if (e.altKey && it.kind === 'video' && (fitMode(it) === 'cover' || (it.zoom || 1) > 1)) { dragCrop(it, e); return; }
      dragMove(it, e);
    });
    /* rámik: ťahanie vnútri = posun, rohy = veľkosť (od stredu), gulôčka = otočenie (Shift po 15°) */
    q('#stTfb').addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const it = tfTarget(); if (!it) return;
      e.stopPropagation();
      const h = e.target.dataset && e.target.dataset.h;
      if (!h) { dragMove(it, e); return; }
      e.preventDefault(); if (playing) pause();
      const bx = q('#stTfb'), rr = bx.getBoundingClientRect(), cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
      const T = clamp(t - it.start, 0, it.kind === 'text' ? it.end - it.start : len(it));
      const s0 = KF.at(it, 'scale', T), r0 = KF.at(it, 'rot', T), d0 = Math.hypot(e.clientX - cx, e.clientY - cy) || 1, a0 = Math.atan2(e.clientY - cy, e.clientX - cx);
      bx.setPointerCapture(e.pointerId); bx.classList.add('busy');
      let moved = false;
      const move = ev => {
        moved = true;
        if (h === 'rot') {
          let r = r0 + (Math.atan2(ev.clientY - cy, ev.clientX - cx) - a0) * 180 / Math.PI;
          r = ((r + 540) % 360) - 180;
          if (ev.shiftKey) r = Math.round(r / 15) * 15; else if (Math.abs(r) < 1.5) r = 0;
          KF.set(it, 'rot', T, r); hint(`Otočenie ${Math.round(r)}°`);
        } else {
          let sc = clamp(s0 * Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0, 0.1, 5);
          if (!ev.altKey && Math.abs(sc - 1) < 0.02) sc = 1;
          KF.set(it, 'scale', T, sc); hint(`Veľkosť ${Math.round(sc * 100)} %`);
        }
        if (it.kind === 'text') { txtDrawn = true; drawFrame(); } else applyMotion(it);
        liveMotion();
      };
      const up = () => { bx.removeEventListener('pointermove', move); bx.removeEventListener('pointerup', up); bx.classList.remove('busy'); if (moved) { commit(); renderTimeline(); renderInsp(); } };
      bx.addEventListener('pointermove', move); bx.addEventListener('pointerup', up);
    });
    function toggleTf() {
      tfOn = !tfOn; try { localStorage.setItem('studio.tf', tfOn ? '1' : '0'); } catch (e) { }
      q('#stTf').classList.toggle('on', tfOn);
      txtDrawn = true; drawFrame(); drawTf();
      hint(tfOn ? 'Úpravy v náhľade zapnuté: ťahaj, rohy = veľkosť, gulôčka = otočenie' : 'Úpravy v náhľade vypnuté: klik do obrazu len vyberie');
    }
    q('#stTf').onclick = toggleTf;
    q('#stKeys').onclick = () => showKeys();
    // priblíženie náhľadu: Ctrl + koliesko ku kurzoru; keď je priblížený, koliesko posúva; prostredné tlačidlo = posun
    const viewEl = q('#stView');
    viewEl.addEventListener('wheel', e => {
      if (e.ctrlKey) { e.preventDefault(); zoomView(vz * Math.pow(1.0018, -e.deltaY * (e.deltaMode === 1 ? 30 : 1)), e.clientX, e.clientY); return; }
      if (vz !== 1) { e.preventDefault(); vpx -= e.deltaX; vpy -= e.deltaY; applyView(); }
    }, { passive: false });
    viewEl.addEventListener('pointerdown', e => {
      if (e.button !== 1 || vz === 1) return;
      e.preventDefault(); const x0 = e.clientX - vpx, y0 = e.clientY - vpy; viewEl.classList.add('pan');
      const move = ev => { vpx = ev.clientX - x0; vpy = ev.clientY - y0; applyView(); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); viewEl.classList.remove('pan'); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    const viewFit = () => { vz = 1; frame.dataset.zr = 1; layoutFrame(); txtDrawn = true; drawFrame(); };
    const viewStep = f => { const r = viewEl.getBoundingClientRect(); zoomView(vz * f, r.left + r.width / 2, r.top + r.height / 2); };
    q('#stVz').onclick = viewFit; q('#stZv').onclick = viewFit;
    q('#stZi').onclick = () => viewStep(1.25); q('#stZo').onclick = () => viewStep(1 / 1.25);
    const frameStep = dir => { if (playing) pause(); seek(t + dir / (P.fps || 60)); };
    q('#stFb').onclick = () => frameStep(-1); q('#stFf').onclick = () => frameStep(1);

    /* ---------- export ---------- */
    function layer(html, cls = '') { const l = q('#stLayer'); l.className = 'st-layer ' + cls + (!document.hasFocus() || document.hidden ? ' noanim' : ''); l.innerHTML = html; l.hidden = false; return l; }
    function hideLayer() { UI.xhide(q('#stLayer')); }
    /* prehľad klávesových skratiek (?) */
    const KEYS = [
      ['Prehrávanie', [['Medzerník', 'Prehrať / zastaviť'], ['J · L', '5 s späť / dopredu'], ['← →', 'O snímku (so Shiftom o 1 s)'], ['↑ ↓', 'Predošlý / ďalší strih alebo značka'], ['Home · End', 'Začiatok / koniec'], ['F', 'Celá obrazovka'], ['M', 'Stlmiť náhľad']]],
      ['Strih', [['S', 'Rozdeliť na hlave'], ['Q · W', 'Odrezať začiatok / koniec klipu po hlavu a zavrieť medzeru'], ['Delete', 'Odstrániť (Shift = zavrieť medzeru)'], ['Ctrl + C · X · V', 'Kopírovať / vystrihnúť / vložiť na hlavu'], ['Ctrl + D', 'Duplikovať'], ['Ctrl + Z · Ctrl + Y', 'Späť / znova'], ['N', 'Prichytávanie'], ['Alt + klik', 'Vybrať len video bez zvuku'], ['Ťahanie v prázdnom mieste osi', 'Výber obdĺžnikom (Shift pridá)']]],
      ['Úsek a export', [['I · O', 'Začiatok / koniec úseku'], ['P', 'Uložiť úsek do zoznamu'], ['Alt + X', 'Zrušiť úsek'], ['Shift + medzerník', 'Prehrať úsek dokola']]],
      ['Náhľad a animácia', [['A', 'Keyframe na hlave (prvý zapne animáciu, ďalší pridá alebo odstráni)'], ['[ · ]', 'Predošlý / ďalší keyframe'], ['V', 'Úpravy v náhľade (posun, veľkosť, otočenie)'], ['Ctrl + koliesko', 'Priblížiť náhľad'], ['G', 'Graf keyframov'], ['F9', 'Plynulo (v grafe)'], ['T', 'Pridať text']]],
      ['Časová os', [['Koliesko', 'Hore / dole'], ['Alt alebo Shift + koliesko', 'Doľava / doprava'], ['Ctrl + koliesko · + −', 'Priblížiť os'], ['Z', 'Celá os']]]
    ];
    function showKeys() {
      const sh = exSheet(`<div class="st-keysh"><h3>Klávesové skratky</h3><button type="button" class="st-ico" data-a="x" aria-label="Zavrieť">${IC.x}</button></div>
        <div class="st-keys">${KEYS.map(([g, ks]) => `<section><h4>${g}</h4>${ks.map(([k, l]) => `<div><span>${l}</span><kbd>${k}</kbd></div>`).join('')}</section>`).join('')}</div>`);
      sh.querySelector('[data-a=x]').onclick = hideLayer;
    }
    /* okno exportu (spoločné s jednoduchým editorom, ui.js) */
    const exSheet = html => UI.xsheet(q('#stLayer'), 'st-layer center', html);
    /* snímka do hlavičky exportu: aktuálny obraz náhľadu, inak náhľad prvého klipu z knižnice */
    let exThumbUrl = '';
    function exThumb() {
      try {
        const L = layersNow.find(x => x.el && x.el.videoWidth);
        if (L) { const c = document.createElement('canvas'); c.width = 320; c.height = Math.round(320 * L.el.videoHeight / L.el.videoWidth); c.getContext('2d').drawImage(L.el, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.8); }
      } catch (e) { }
      const v = P.items.find(i => i.kind === 'video'), c = v && lib().find(x => x.path === v.src);
      return c && c.thumb ? fileUrl(c.thumb) : '';
    }
    const exHead = (title, sub, extra = '') => UI.xhead({ thumb: exThumbUrl, ratio: `${W}/${H}`, title, sub, extra });
    function exportDialog() {
      if (!P.items.length) { hint('Časová os je prázdna'); return; }
      pause();
      const [w0, h0] = outSize();
      const res = P.fmt === '16:9' ? [[w0, h0], ...[[1920, 1080], [1280, 720]].filter(x => x[1] < h0)] : P.fmt === '9:16' ? [[1080, 1920], [720, 1280]] : [[1080, 1080], [720, 720]];
      const v0 = P.items.find(i => i.kind === 'video' && !isImg(i.src)), fps0 = Math.min(60, Math.round((v0 && src.get(v0.src) && src.get(v0.src).fps) || 60));
      let o = { res: 0, fps: fps0 >= 50 ? 60 : 30, mb: 0, keep: false };
      try { o = { ...o, ...JSON.parse(localStorage.getItem('studio.export') || '{}'), res: 0 }; } catch (e) { }
      // rozsah: označený úsek (In/Out), uložené úseky (každý = samostatné video) alebo celá os
      const io = ioRange(), part = io && !io.full ? io : null, rgs = rangesFor();
      o.scope = part ? 'part' : rgs.length ? 'ranges' : 'all';
      const note = () => o.scope === 'ranges'
        ? `${rgs.length === 1 ? '1 video ·' : `${rgs.length} ${rgs.length < 5 ? 'videá' : 'videí'} · spolu`} ${tc(rgs.reduce((x, r) => x + r.b - r.a, 0))} · ${P.fmt} · ${rgs.length === 1 ? 'uloží' : 'uložia'} sa do knižnice`
        : `${tc(o.scope === 'part' ? part.b - part.a : duration())} · ${P.fmt} · uloží sa do knižnice`;
      const scopes = [part && ['part', `In – Out · ${tShort(part.a)}–${tShort(part.b)}`], rgs.length && ['ranges', `Úseky (${rgs.length})`], ['all', 'Celá os']].filter(Boolean);
      const sizes = [{ v: 0, l: 'Pôvodná', s: 'plná kvalita' }, { v: 20, l: 'Discord', s: '20 MB' }, { v: 10, l: '10 MB', s: 'staré limity' }, { v: 50, l: 'Nitro Basic', s: '50 MB' }, { v: 100, l: 'Nitro', s: '100 MB' }];
      // čo pri zvolenej veľkosti vyjde (rovnaký výpočet ako pri exporte)
      const qual = () => {
        const [rw, rh] = res[o.res] || res[0];
        const D = o.scope === 'ranges' ? Math.max(...rgs.map(r => r.b - r.a)) : o.scope === 'part' ? part.b - part.a : duration();
        return UI.xquality(o.mb, D, rw, rh, o.fps);
      };
      exThumbUrl = exThumb();
      const l = exSheet(`${exHead('Exportovať video', note())}
        <div class="xs-f"><label class="xs-lbl" for="stEn">Názov</label><input id="stEn" class="xs-in" value="${esc(P.name || 'Montáž')}" spellcheck="false"></div>
        ${scopes.length > 1 ? `<div class="xs-f"><span class="xs-lbl">Rozsah</span><div class="seg" data-seg="scope">${scopes.map(([v, lb]) => `<button type="button" data-v="${v}" class="${v === o.scope ? 'on' : ''}">${esc(lb)}</button>`).join('')}</div></div>` : ''}
        <div class="xs-f"><span class="xs-lbl">Veľkosť</span>${UI.xsizes(o.mb)}<p class="xs-note xs-qn" id="stExq">${qual()}</p></div>
        <div class="xs-row">
          <div class="xs-f"><span class="xs-lbl">Rozlíšenie</span><div class="seg" data-seg="res">${res.map((r, i) => `<button type="button" data-v="${i}" class="${i === o.res ? 'on' : ''}">${r[1]}p</button>`).join('')}</div></div>
          <div class="xs-f"><span class="xs-lbl">Snímky</span><div class="seg" data-seg="fps"><button type="button" data-v="60" class="${o.fps === 60 ? 'on' : ''}">60</button><button type="button" data-v="30" class="${o.fps === 30 ? 'on' : ''}">30</button></div></div>
        </div>
        <label class="toggle xs-keep" id="stKeepRow"${o.mb ? ' hidden' : ''}><input type="checkbox" id="stKeep"${o.keep ? ' checked' : ''}><span>Pridať aj každú zvukovú stopu zvlášť (pre DaVinci, Premiere)</span></label>
        <div class="xs-acts"><button class="btn" data-a="x">Zrušiť</button><button class="btn primary" data-a="go">${IC.exp}<span>Exportovať</span></button></div>`);
      fillAll(l);
      const upd = () => { l.querySelector('[data-xs=sub]').textContent = note(); l.querySelector('#stExq').innerHTML = qual(); };
      UI.onSeg(l, (k, val) => { if (k === 'scope') o.scope = val; else o[k] = Number(val); upd(); });
      UI.xbindSizes(l, mb => { o.mb = mb; l.querySelector('#stKeepRow').hidden = !!o.mb; upd(); });
      l.querySelector('[data-a=x]').onclick = hideLayer;
      const go = () => {
        o.keep = l.querySelector('#stKeep').checked;
        const name = l.querySelector('#stEn').value.trim() || 'Montáž';
        P.name = name; q('#stName').value = name; persist();
        try { localStorage.setItem('studio.export', JSON.stringify({ fps: o.fps, mb: o.mb, keep: o.keep })); } catch (e) { }
        const list = o.scope === 'ranges' ? rgs : [o.scope === 'part' ? part : null];
        runExport(name, res[o.res] || res[0], { ...o, list });
      };
      l.querySelector('[data-a=go]').onclick = go;
      l.querySelector('#stEn').onkeydown = e => { if (e.key === 'Enter') go(); };
      setTimeout(() => { const b = l.querySelector('[data-a=go]'); if (b) b.focus(); }, 60);
    }
    /* ---------- export: jedno video podľa plánu (rovnaké výpočty ako náhľad) ---------- */
    const n4 = x => { const v = Number(x).toFixed(4); return v === '-0.0000' ? '0' : v; };
    function exportVideo(p) {
      const it = p.it, s = src.get(it.src) || {}, Dsrc = s.duration || it.out;
      const T = `(t-${n4(it.start)})`;
      let X = KF.exprOf(it, 'x', T), Y = KF.exprOf(it, 'y', T), S = KF.exprOf(it, 'scale', T), R = KF.exprOf(it, 'rot', T);
      const colorFades = [], alpha = [];
      const D = len(it), Fi = fadeD(it, 'In'), Fo = fadeD(it, 'Out');
      const lay = layerOf(it.lane) > 0; // vrstva: stmievanie = priehľadnosť (rovnako ako náhľad)
      if (it.fadeIn) (lay ? alpha : colorFades).push({ t: 'in', st: it.start, d: Fi, c: 'black' });
      if (it.fadeOut) (lay ? alpha : colorFades).push({ t: 'out', st: it.start + D - Fo, d: Fo, c: 'black' });
      for (const e of p.env) {
        const E = `(3*pow(clip((t-${n4(e.w0)})/${n4(e.d)},0,1),2)-2*pow(clip((t-${n4(e.w0)})/${n4(e.d)},0,1),3))`;
        if (!e.ov) {
          const c = e.type === 'white' ? 'white' : 'black';
          if (e.role === 'A') colorFades.push({ t: 'out', st: e.w0, d: e.cut - e.w0, c });
          else colorFades.push({ t: 'in', st: e.cut, d: e.w1 - e.cut, c });
          continue;
        }
        if (e.type === 'fade' && e.role === 'B') alpha.push({ st: e.w0, d: e.d });
        if (e.type === 'pushL') X = `(${X})+(${e.role === 'A' ? '-' + E : '(1-' + E + ')'})`;
        if (e.type === 'pushR') X = `(${X})+(${e.role === 'A' ? E : '-(1-' + E + ')'})`;
        if (e.type === 'up') Y = `(${Y})+(${e.role === 'A' ? '-' + E : '(1-' + E + ')'})`;
        if (e.type === 'zoom') { if (e.role === 'A') S = `(${S})*(1+0.3*${E})`; else { S = `(${S})*(1.2-0.2*${E})`; alpha.push({ st: e.w0, d: e.d }); } }
      }
      // rozsah zo zdroja vrátane predĺženia; čo za zdrojom chýba, sa podrží (tpad)
      const sp0 = spAt(it, 0), spL = spAt(it, D);
      let inR = it.in - (it.start - p.rs) * sp0, outR = it.out + (p.re - end(it)) * spL, fh = 0, ft = 0;
      if (inR < 0) { fh = -inR / sp0; inR = 0; }
      if (outR > Dsrc) { ft = (outR - Dsrc) / spL; outR = Dsrc; }
      let map = null;
      if (ramped(it)) {
        // výstupný čas ako funkcia času zdroja (po kúskoch lineárne, rovnaké úseky sa zlúčia)
        const pts = [];
        for (let tl = p.rs + fh; tl <= p.re - ft + 1e-6; tl += 1 / 30) pts.push([srcAtRender(it, tl) - inR, tl - p.rs - fh]);
        pts.push([outR - inR, p.re - ft - p.rs - fh]);
        const simp = [pts[0]];
        for (let i = 1; i < pts.length - 1; i++) {
          const a = simp[simp.length - 1], b = pts[i], c = pts[i + 1];
          const k1 = (b[1] - a[1]) / Math.max(1e-6, b[0] - a[0]), k2 = (c[1] - b[1]) / Math.max(1e-6, c[0] - b[0]);
          if (Math.abs(k1 - k2) > 1e-3) simp.push(b);
        }
        simp.push(pts[pts.length - 1]);
        const last = simp[simp.length - 1];
        map = `if(gte(T,${n4(last[0])}),${n4(last[1])}+(T-${n4(last[0])})*${n4(1 / spL)},${KF.piecewise(simp, 'T')})`;
      }
      return { file: it.src, start: p.rs, in: inR, out: outR, speed: ramped(it) ? 1 : sp(it), map, freezeHead: fh, freezeTail: ft,
        srcW: s.width || 0, srcH: s.height || 0, fit: fitMode(it), zoom: it.zoom || 1, cx: it.cx ?? 0.5, cy: it.cy ?? 0.5,
        fadeIn: false, fadeOut: false, colorFades, alpha, motion: { s: S, x: X, y: Y, r: R }, layer: layerOf(it.lane) > 0, interp: !!it.interp && slowed(it),
        adj: adjOn(it) ? adjOf(it) : null, opacity: clamp01(it.opacity ?? 1), image: !!s.image };
    }
    /* zvuk so speed rampom: úseky po 0,1 s s vlastným tempom (atempo), rovnaké tempá sa zlúčia */
    function audioChunks(it) {
      const L = len(it), out = [];
      for (let T0 = 0; T0 < L - 1e-6; T0 += 0.1) {
        const T1 = Math.min(L, T0 + 0.1), s0 = srcPos(it, T0) - it.in, s1 = srcPos(it, T1) - it.in;
        const r = clamp((s1 - s0) / Math.max(1e-6, T1 - T0), 0.1, 4);
        const prev = out[out.length - 1];
        if (prev && Math.abs(prev.r - r) < 0.01) prev.s1 = s1; else out.push({ s0, s1, r });
      }
      return out;
    }
    /* jedno video do exportu: položky v úseku R (alebo celá os) → payload pre exportProject */
    function exportJob(R, EW, EH) {
      const D = R ? R.b : duration(), A = R ? R.a : 0;
      // úsek: čo je celé mimo neho, do exportu vôbec nejde (zvyšok oreže ffmpeg)
      const inR = (s0, e0) => !R || (e0 > A + 1e-3 && s0 < D - 1e-3);
      // pohyb (keyframy) ako ffmpeg výrazy v čase osi: T = (t - začiatok položky)
      const motionOf = it => { const T = `(t-${it.start.toFixed(4)})`; return { s: KF.exprOf(it, 'scale', T), x: KF.exprOf(it, 'x', T), y: KF.exprOf(it, 'y', T), r: KF.exprOf(it, 'rot', T) }; };
      const video = renderPlan().filter(p => src.has(p.it.src) && inR(p.rs, p.re)).map(p => exportVideo(p));
      const audio = [];
      for (const it of P.items) {
        if (it.kind !== 'audio' || !inR(it.start, end(it))) continue;
        const ln = lane(it.lane); if (!audible(ln)) continue;
        const s = src.get(it.src); if (!s) continue;
        const animVol = KF.animated(it, 'vol');
        const vol = (ln.vol ?? 1) * (animVol ? 1 : (it.vol ?? 1)); if (vol <= 0) continue;
        // hudba: pôvodný súbor; klipy: zvuková stopa č. ti v pôvodnom klipe; hlasitosť z keyframov ako výraz (t = čas od začiatku úseku)
        audio.push({ file: s.music ? s.path : it.src, stream: s.music ? 0 : it.ti, lane: ln.id, start: it.start, in: it.in, out: it.out, speed: ramped(it) ? 1 : sp(it), chunks: ramped(it) ? audioChunks(it) : null, dur: len(it), vol, volE: animVol ? KF.exprOf(it, 'vol', 't') : null, fadeIn: !!it.fadeIn, fadeOut: !!it.fadeOut, fadeInD: it.fadeIn ? fadeD(it, 'In') : 0, fadeOutD: it.fadeOut ? fadeD(it, 'Out') : 0 });
      }
      const overlays = textItems().filter(it => String(it.text || '').trim() && it.end > it.start && inR(it.start, it.end)).map(it => {
        const m = motionOf(it), bake = !KF.animated(it, 'scale'), k = bake ? clamp(KF.getStatic(it, 'scale') || 1, 0.1, 5) : 1;
        return { ...textPng(it, EW, EH, k), start: it.start, end: it.end, animIn: it.animIn || 'none', animOut: it.animOut || 'none', xe: m.x, ye: m.y, se: bake ? '1' : m.s, re: m.r };
      });
      const empty = !video.length && !audio.length && !overlays.length;
      return { empty, D, A, video, audio, overlays };
    }
    /* o.list = [úsek | null] — null = celá os; viac úsekov = viac videí za sebou (každé zvlášť v knižnici) */
    async function runExport(name, [EW, EH], o) {
      exporting = true;
      let cancelling = false;
      const list = o.list && o.list.length ? o.list : [null], N = list.length;
      const lens = list.map(R => R ? R.b - R.a : duration()), total = lens.reduce((x, y) => x + y, 0) || 1;
      const R0 = list[0];
      const sub = N > 1 ? ` · ${N} ${N < 5 ? 'videá' : 'videí'}` : R0 ? ` · ${tShort(R0.a)}–${tShort(R0.b)}` : '';
      const l = exSheet(UI.xprogress(exHead('Exportujem…', `${esc(name)} · ${EH}p · ${o.fps} fps${sub}${o.mb ? ` · ${o.mb} MB` : ''}`)));
      let done0 = 0, curLen = lens[0];
      const track = UI.xtracker(l);
      const setP = f => track(clamp((done0 + f * curLen) / total, 0, 1));
      Studio._onEvent = ev => { if (ev.type === 'exportProgress' && !cancelling) setP(ev.value); };
      const cb = l.querySelector('[data-a=cancel]');
      cb.onclick = () => {
        if (cancelling) return;
        cancelling = true; cb.disabled = true; cb.textContent = 'Ruším…';
        l.querySelector('h3').textContent = 'Ruším export…'; const e2 = l.querySelector('[data-xs=eta]'); if (e2) e2.textContent = '';
        api.action('cancelExport').catch(() => { });
      };
      const outs = [];
      if (P.items.some(i => i.src && !src.has(i.src))) toast('warn', 'Niektoré klipy chýbajú', 'Export ich vynechá (sú na osi označené).');
      try {
        for (let i = 0; i < N && !cancelling; i++) {
          done0 = lens.slice(0, i).reduce((x, y) => x + y, 0); curLen = lens[i];
          if (N > 1 && !cancelling) l.querySelector('h3').textContent = `Exportujem ${i + 1} z ${N}…`;
          const R = list[i], j = exportJob(R, EW, EH);
          if (j.empty) { if (N === 1) throw new Error(R ? 'V označenom úseku nič nie je' : 'Časová os je prázdna'); continue; }
          const out = await api.action('exportProject', {
            name: N > 1 ? `${name} ${i + 1}` : name, W: EW, H: EH, fps: o.fps, duration: j.D, from: j.A, targetMB: o.mb, keepTracks: !!o.keep && !o.mb,
            video: j.video, audio: j.audio, overlays: j.overlays, lanes: P.lanes.filter(x => x.kind === 'audio').map(x => ({ id: x.id, title: laneLabel(x) }))
          });
          outs.push(out);
        }
        if (cancelling) throw new Error('Zrušené');
        exporting = false;
        const out = outs[outs.length - 1], fname = String(out).split(/[\\/]/).pop();
        api.action('attention').catch(() => { });
        const multi = outs.length > 1;
        const d = exSheet(`${exHead('Hotovo', multi ? `${outs.length} ${outs.length < 5 ? 'videá sú' : 'videí je'} v knižnici` : esc(fname), UI.XS_CHECK)}
          <div class="xs-acts xs-done">${multi ? '' : `<button class="btn" data-a="copy">${IC.copy}<span>Kopírovať pre Discord</span></button>`}<button class="btn" data-a="reveal">${I.folder}<span>Ukázať v priečinku</span></button></div>
          <div class="xs-acts xs-fin"><button class="btn ghost" data-a="more">Upravovať ďalej</button><button class="btn primary" data-a="close">Zavrieť editor</button></div>`);
        d.querySelector('[data-xs=sub]').title = outs.join('\n');
        const cp = d.querySelector('[data-a=copy]');
        if (cp) cp.onclick = async () => { try { await api.action('copyFile', { path: out }); cp.querySelector('span').textContent = 'Skopírované, vlož cez Ctrl+V'; } catch (er) { toast('error', 'Kopírovanie zlyhalo', er.message); } };
        d.querySelector('[data-a=reveal]').onclick = () => api.action('reveal', { path: out });
        d.querySelector('[data-a=more]').onclick = hideLayer;
        d.querySelector('[data-a=close]').onclick = () => close();
      } catch (e) {
        exporting = false; hideLayer();
        const kept = outs.length ? ` · hotové ${outs.length} z ${N}, tie ostali v knižnici` : '';
        if (cancelling) { if (kept) toast('info', 'Export zrušený', kept.slice(3)); else hint('Export zrušený'); }
        else toast('error', 'Export zlyhal', e.message + kept);
      }
      Studio._onEvent = null;
    }

    /* ---------- klávesy ---------- */
    function onKey(e) {
      if (closed) return;
      if (document.querySelector('.pop-menu')) return;  // otvorené menu si Esc a šípky rieši samo
      // písanie do poľa (názov, text, hľadanie, premenovanie stopy): klávesy patria poľu aj s jeho Enter/Esc.
      // Ďalej ich zastaví až koreň editora (viď nižšie), aby pole dostalo udalosť prvé.
      if (isTyping(e.target)) return;
      e.stopPropagation();                             // knižnica pod editorom nesmie reagovať (napr. Delete)
      if (exporting) return;
      if (document.fullscreenElement && e.key === 'Escape') { document.exitFullscreen().catch(() => { }); return; }
      // posuvník, na ktorý sa naposledy kliklo: šípky ho doladia, všetko ostatné sú skratky editora (predtým ostali „mŕtve“)
      if (e.target.tagName === 'INPUT' && e.target.type === 'range') { if (/^(Arrow|Page|Home$|End$)/.test(e.key)) return; e.target.blur(); }
      if (!q('#stLayer').hidden) { if (e.key === 'Escape') hideLayer(); return; }
      const k = e.key.toLowerCase();
      if (pv) {
        // rýchly náhľad má vlastné klávesy, časová os počká
        if (e.key === 'Escape') { e.preventDefault(); closePreview(); return; }
        if (e.key === ' ') { e.preventDefault(); pvToggle(); return; }
        if (k === 'i' && !e.ctrlKey) { e.preventDefault(); pvMark('a'); return; }
        if (k === 'o' && !e.ctrlKey) { e.preventDefault(); pvMark('b'); return; }
        if (e.key === 'Enter') { e.preventDefault(); pvAdd(false); return; }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const st = e.shiftKey ? 5 : 1; UI.smoothSeek(pv.v, clamp((pv.v.currentTime || 0) + (e.key === 'ArrowLeft' ? -st : st), 0, pv.D || 1e9)); pvPaint(); return; }
      }
      if (ge) {
        if (e.key === 'Escape') { e.preventDefault(); closeGraph(); return; }
        if (e.key === 'F9') { e.preventDefault(); geEase(e.shiftKey && e.ctrlKey ? 'out' : e.shiftKey ? 'in' : 'easy'); return; }
        if ((e.key === 'Delete' || e.key === 'Backspace') && ge.sel.size) { e.preventDefault(); geDelete(); return; }
        if (k === 'a' && e.ctrlKey) { e.preventDefault(); ge.sel = new Set(geTrack()); geRender(false); return; }
      }
      if (e.key === '?') { e.preventDefault(); showKeys(); return; }
      if (k === 'g' && !e.ctrlKey && !e.altKey) { e.preventDefault(); if (ge) closeGraph(); else { const it = inspIt && P.items.includes(inspIt) ? inspIt : null; if (it) openGraph(it); else hint('Najprv vyber klip, text alebo zvuk'); } return; }
      if (e.ctrlKey && k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
      if (e.ctrlKey && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); return; }
      if (e.key === ' ' && e.shiftKey) { e.preventDefault(); playLoop(); return; }
      if (e.key === ' ') { e.preventDefault(); playing ? pause() : play(); return; }
      if (k === 'f' && !e.ctrlKey) { e.preventDefault(); toggleFs(); return; }
      if (k === 'm' && !e.ctrlKey) { e.preventDefault(); volApi.toggleMute(); hint('Zvuk náhľadu prepnutý'); return; }
      if (k === 'z' && !e.ctrlKey) { e.preventDefault(); fitZoom(true); hint('Celá časová os'); return; }
      if (k === 'k' && !e.ctrlKey) { e.preventDefault(); playing ? pause() : play(); return; }
      if ((k === 'j' || k === 'l') && !e.ctrlKey) { e.preventDefault(); seek(t + (k === 'j' ? -5 : 5)); return; }
      if (k === 'a' && e.ctrlKey) { e.preventDefault(); P.items.forEach(i => sel.add(i.id)); renderTimelineSel(); renderInsp(); return; }
      if (k === 'c' && e.ctrlKey) { e.preventDefault(); copySel(false); return; }
      if (k === 'x' && e.ctrlKey) { e.preventDefault(); copySel(true, e.shiftKey); return; }
      if (k === 'v' && e.ctrlKey) { e.preventDefault(); paste(); return; }
      if (k === 'q' && !e.ctrlKey && !e.altKey) { e.preventDefault(); rippleTrim('l'); return; }
      if (k === 'w' && !e.ctrlKey && !e.altKey) { e.preventDefault(); rippleTrim('r'); return; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); jumpEdit(e.key === 'ArrowUp' ? -1 : 1); return; }
      if (k === 's' && !e.ctrlKey) { e.preventDefault(); splitAt(t); return; }
      if (k === 'a' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); q('#stKey').click(); return; }
      if ((e.key === '[' || e.key === ']') && !e.ctrlKey) { e.preventDefault(); jumpKey(e.key === '[' ? -1 : 1); return; }
      if ((k === 'i' || k === 'o') && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const w = k === 'i' ? 'a' : 'b';
        if (e.shiftKey) { const r = P.io && P.io[w]; if (r != null) seek(r); else hint(`${k === 'i' ? 'In' : 'Out'} nie je nastavený`); }
        else setIO(w, t);
        return;
      }
      if (k === 'x' && e.altKey) { e.preventDefault(); clearIO(); return; }
      if (k === 'p' && !e.ctrlKey && !e.altKey) { e.preventDefault(); addRange(); return; }
      if (k === 'v' && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleTf(); return; }
      if (k === 't' && !e.ctrlKey) { e.preventDefault(); addText(); return; }
      if (k === 'd' && e.ctrlKey) { e.preventDefault(); duplicateSel(); return; }
      if (k === 'n' && !e.ctrlKey) { toggleSnap(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (trSel) { const B = P.items.find(i => i.id === trSel); if (B && B.tin) { setTrans(B, null); hint('Prechod odstránený'); } trSel = null; renderInsp(); return; }
        const kit = kfSel && P.items.find(i => i.id === kfSel.id);
        if (kit) { deleteKeyAt(kit, kfSel.t); return; } // vybraný kosoštvorec → zmaž len ten keyframe
        deleteSel(e.shiftKey); return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const st = e.shiftKey ? 1 : 1 / (P.fps || 60); seek(t + (e.key === 'ArrowLeft' ? -st : st)); return; }
      if (e.key === 'Home') { seek(0); return; }
      if (e.key === 'End') { seek(duration()); return; }
      if (e.key === '+' || e.key === '=') { const z = clamp(Number(q('#stZoom').value) + 8, 0, 100); q('#stZoom').value = String(z); fillRange(q('#stZoom')); setZoom(z); return; }
      if (e.key === '-') { const z = clamp(Number(q('#stZoom').value) - 8, 0, 100); q('#stZoom').value = String(z); fillRange(q('#stZoom')); setZoom(z); return; }
      if (e.key === 'Escape' && trSel) { trSel = null; renderTimeline(); renderInsp(); return; }
      if (e.key === 'Escape' && kfSel) { kfSel = null; $$('.st-kfd.on', lanesEl).forEach(x => x.classList.remove('on')); renderInsp(); return; }
      // Esc len ruší výber; editor sa zatvára tlačidlom Späť (pri strihaní sa Esc stláča často a vyhadzovalo to z práce)
      if (e.key === 'Escape') { if (sel.size) { sel.clear(); renderTimelineSel(); renderInsp(); } }
    }
    /* textové pole, do ktorého sa práve píše (posuvníky, prepínače a výber farby sa nerátajú) */
    const isTyping = el => !!(el && el.closest && (el.closest('textarea, [contenteditable=""], [contenteditable="true"]') || (el.tagName === 'INPUT' && !/^(range|checkbox|radio|button|color)$/i.test(el.type))));
    // udalosť z poľa: najprv ju dostane pole samo, tu sa zastaví (knižnica pod editorom nesmie reagovať); Esc pole opustí
    root.addEventListener('keydown', e => { if (!isTyping(e.target)) return; e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); if (e.target.closest('#stLayer')) { if (!exporting) hideLayer(); } else e.target.blur(); } });
    function toggleSnap() { snapOn = !snapOn; q('#stSnap').classList.toggle('on', snapOn); hint(snapOn ? 'Prichytávanie zapnuté' : 'Prichytávanie vypnuté'); }
    document.addEventListener('keydown', onKey, true);
    const ro = new ResizeObserver(() => { viewW = scroll.clientWidth; barW = 0; applyPps(); layoutFrame(); txtDrawn = true; drawFrame(); setSX(sx, false); });
    ro.observe(stage); ro.observe(scroll); ro.observe(q('#stView'));

    q('#stPlay').onclick = () => playing ? pause() : play();
    const volApi = UI.wireVol(root, () => { try { syncMedia(false); } catch (e) { } });
    /* celá obrazovka: celý prehrávač (obraz + ovládanie), ovládanie sa počas prehrávania schová */
    function toggleFs() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
      else stage.requestFullscreen().catch(() => { });
    }
    let fsIdle = 0;
    const fsWake = () => { stage.classList.remove('fs-idle'); clearTimeout(fsIdle); fsIdle = setTimeout(() => { if (playing && document.fullscreenElement === stage) stage.classList.add('fs-idle'); }, 2200); };
    const onFs = () => {
      const on = document.fullscreenElement === stage;
      stage.classList.toggle('fs', on); stage.classList.remove('fs-idle');
      if (on) fsWake();
      requestAnimationFrame(() => { layoutFrame(); drawFrame(); });
    };
    document.addEventListener('fullscreenchange', onFs);
    q('#stFs').onclick = toggleFs;
    stage.addEventListener('pointermove', () => { if (document.fullscreenElement === stage) fsWake(); });
    stage.addEventListener('pointerdown', e => {
      if (document.fullscreenElement !== stage || e.button !== 0 || e.target.closest('.st-trans, .st-fprog')) return;
      playing ? pause() : play();
    });
    q('#stFprog').addEventListener('pointerdown', e => {
      e.stopPropagation();
      const bar = e.currentTarget, r = bar.getBoundingClientRect();
      const go = ev => seek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * duration(), playing);
      go(e); bar.setPointerCapture(e.pointerId);
      const up = () => { bar.removeEventListener('pointermove', go); bar.removeEventListener('pointerup', up); };
      bar.addEventListener('pointermove', go); bar.addEventListener('pointerup', up);
    });
    q('#stHq').onclick = e => { const on = !UI.previewFull(); UI.setPreviewFull([...src.values()].flatMap(x => [x.video, x.video2]), on); e.currentTarget.classList.toggle('on', on); hint(on ? 'Náhľad v plnej kvalite (skákanie je pomalšie)' : 'Rýchly náhľad, export je stále v plnej kvalite'); };
    q('#stPrev').onclick = () => seek(0);
    q('#stNext').onclick = () => seek(duration());
    q('#stSplit').onclick = () => splitAt(t);
    q('#stDel').onclick = () => deleteSel(false);
    q('#stAddMusic').onclick = addMusic;
    q('#stAddImg').onclick = addImage;
    q('#stIn').onclick = () => setIO('a', t);
    q('#stOut').onclick = () => setIO('b', t);
    q('#stIOx').onclick = clearIO;
    q('#stIOloop').onclick = playLoop;
    q('#stIOadd').onclick = addRange;
    q('#stRgchip').onclick = e => rangeMenu(e.currentTarget);
    q('#stSnap').onclick = toggleSnap;
    q('#stUndo').onclick = doUndo;
    q('#stRedo').onclick = doRedo;
    q('#stExport').onclick = exportDialog;
    q('#stClose').onclick = () => close();
    q('#stMin').onclick = () => api.action('win', { do: 'min' }).catch(() => { });
    q('#stMax').onclick = () => api.action('win', { do: 'max' }).catch(() => { });
    q('#stName').addEventListener('change', e => { P.name = e.target.value.trim() || 'Montáž'; commit(); });
    q('#stName').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
    UI.onSeg(q('#stFmt').parentElement, (k, val) => { if (!FMT[val] || val === P.fmt) return; P.fmt = val; commit(); renderAll(); seek(t); });

    /* ---------- veľkosť panelov (ťahaním za okraj, pamätá si ju) ---------- */
    const LAYOUT_DEF = { mw: 236, iw: 292, th: 0 };
    let layout = { ...LAYOUT_DEF };
    try { layout = { ...layout, ...JSON.parse(localStorage.getItem('studio.layout') || '{}') }; } catch (e) { }
    const stEl = q('#stRoot');
    function applyLayout() {
      stEl.style.setProperty('--mw', clamp(layout.mw, 170, 520) + 'px');
      stEl.style.setProperty('--iw', clamp(layout.iw, 240, 560) + 'px');
      if (layout.th) stEl.style.setProperty('--th', clamp(layout.th, 150, stEl.clientHeight - 260) + 'px'); else stEl.style.removeProperty('--th');
    }
    applyLayout();
    $$('.st-split', root).forEach(sp => {
      const k = sp.dataset.s;
      sp.addEventListener('dblclick', () => { layout[k] = LAYOUT_DEF[k]; applyLayout(); try { localStorage.setItem('studio.layout', JSON.stringify(layout)); } catch (e) { } stEl.classList.add('relayout'); setTimeout(() => stEl.classList.remove('relayout'), 400); });
      sp.addEventListener('pointerdown', e => {
        e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add('on'); root.classList.add('resizing');
        const x0 = e.clientX, y0 = e.clientY, start = k === 'th' ? q('#stTl').getBoundingClientRect().height + 42 : layout[k];
        const move = ev => {
          if (k === 'mw') layout.mw = clamp(start + ev.clientX - x0, 170, 520);
          else if (k === 'iw') layout.iw = clamp(start - (ev.clientX - x0), 240, 560);
          else layout.th = clamp(start - (ev.clientY - y0), 190, stEl.clientHeight - 260) - 42;
          applyLayout();
        };
        const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.classList.remove('on'); root.classList.remove('resizing'); try { localStorage.setItem('studio.layout', JSON.stringify(layout)); } catch (e) { } layoutFrame(); requestDraw(); };
        sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
      });
    });

    /* ---------- ľavý panel: Médiá · Text · Efekty ---------- */
    let ltab = 'media';
    function setLTab(v) {
      ltab = v;
      $$('#stLTabs button', root).forEach(b => b.classList.toggle('on', b.dataset.v === v));
      const panes = { media: '#stMedia', text: '#stTextLib', fx: '#stFx' };
      for (const [k, sel2] of Object.entries(panes)) { const p2 = q(sel2); const on = k === v; if (on && p2.hidden) { p2.hidden = false; p2.classList.remove('in'); void p2.offsetWidth; p2.classList.add('in'); } else if (!on) p2.hidden = true; }
      if (v === 'text') renderTextLib();
      if (v === 'fx') renderFx();
    }
    q('#stLTabs').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) setLTab(b.dataset.v); });
    function renderTextLib() {
      q('#stTextLib').innerHTML = `<p class="st-note">Klikni na štýl a text sa pridá na prehrávaciu hlavu. Rovno ho pridá aj kláves <kbd>T</kbd>.</p>
        <div class="st-tlib">${Object.entries(STYLES).map(([k, st]) => `<button type="button" class="st-tcard" data-style="${k}">
          <span class="st-tprev" style="font-family:${esc(st.font)};font-weight:${st.w};color:${st.color};${st.outline ? 'text-shadow:0 0 1px #000,0 0 2px #000,1px 1px 0 #000,-1px -1px 0 #000;' : ''}${st.glow ? `text-shadow:0 0 10px ${st.color};` : ''}${st.box ? 'background:rgba(0,0,0,.62);padding:3px 8px;border-radius:6px;' : ''}${st.upper ? 'text-transform:uppercase;' : ''}">Tvoj text</span><small>${st.l}</small></button>`).join('')}</div>
        <div class="st-mh sub"><b>Kde</b></div>
        <div class="st-tpos"><button type="button" class="st-chipb" data-ty="0.15">Hore</button><button type="button" class="st-chipb" data-ty="0.5">Stred</button><button type="button" class="st-chipb on" data-ty="dole">Dole</button></div>`;
      let ty = 'dole';
      $$('[data-ty]', q('#stTextLib')).forEach(b => b.onclick = () => { ty = b.dataset.ty; $$('[data-ty]', q('#stTextLib')).forEach(x => x.classList.toggle('on', x === b)); });
      $$('.st-tcard', q('#stTextLib')).forEach(b => b.onclick = () => addText(b.dataset.style, ty === 'dole' ? null : Number(ty)));
    }
    /* efekty = predvoľby keyframov (dajú sa potom ďalej upravovať v téme Pohyb) */
    const FX = [
      { id: 'zoomIn', l: 'Pomalý nájazd', d: 'Celý klip sa pomaly priblíži', on: 'whole' },
      { id: 'zoomOut', l: 'Pomalé oddialenie', d: 'Začne priblížený, pomaly sa oddiali', on: 'whole' },
      { id: 'kenburns', l: 'Ken Burns', d: 'Jemné priblíženie s posunom do strany', on: 'whole' },
      { id: 'punch', l: 'Úder', d: 'Krátke priblíženie na hlave, napr. pri kille', on: 'head' },
      { id: 'zoomKill', l: 'Nájazd na moment', d: 'Priblíži, chvíľu podrží a vráti sa', on: 'head' },
      { id: 'shake', l: 'Zatrasenie', d: 'Obraz sa na hlave krátko otrasie', on: 'head' },
      { id: 'spin', l: 'Otočka', d: 'Celé otočenie dookola na hlave', on: 'head' },
      { id: 'slideIn', l: 'Prílet zboku', d: 'Klip na začiatku priletí zľava', on: 'start' }
    ];
    function renderFx() {
      const tgt = fxTarget();
      Morph(q('#stFx'), `<p class="st-note">${tgt ? `Použije sa na: <b>${esc(tgt.kind === 'text' ? 'text „' + String(tgt.text || '').slice(0, 24) + '“' : (src.get(tgt.src) || {}).name || 'klip')}</b>` : 'Vyber klip alebo text na časovej osi, alebo daj hlavu na klip.'}</p>
        <div class="st-fxl">${FX.map(f => `<button type="button" class="st-fx" data-fx="${f.id}"${tgt ? '' : ' disabled'}><i class="st-fxp fx-${f.id}"><b></b></i><span><b>${f.l}</b><small>${f.d}${f.on === 'head' ? ' · na hlave' : ''}</small></span></button>`).join('')}
          <div class="st-mh sub"><b>Prechody</b></div>
          <p class="st-note sm">${cutNear() ? 'Pridá sa na strih najbližšie k hlave (' + tc(cutNear().start) + ').' : 'Daj dva klipy hneď za seba, prechod sa pridá na strih medzi nimi.'}</p>
          <div class="st-trg">${Object.entries(TRANS).map(([k, x]) => `<button type="button" class="st-trc" data-ftt="${k}"${cutNear() ? '' : ' disabled'}><i class="st-trp tp-${k}"><b></b><em></em></i><span>${x.l}</span></button>`).join('')}</div>
        </div>`);
      $$('.st-fx', q('#stFx')).forEach(b => b.onclick = () => applyFx(b.dataset.fx));
      $$('[data-ftt]', q('#stFx')).forEach(b => b.onclick = () => { const B = cutNear(); if (!B) return; setTrans(B, b.dataset.ftt); selectTrans(B.id); previewTrans(B); });
    }
    function fxTarget() {
      const pk = P.items.filter(i => sel.has(i.id) && i.kind !== 'audio');
      return pk.find(i => i.kind === 'video') || pk.find(i => i.kind === 'text') || activeVideo() || null;
    }
    function applyFx(id) {
      const it = fxTarget(); if (!it) { hint('Vyber klip alebo text'); return; }
      const L = len(it), T = itT(it), isText = it.kind === 'text';
      const keep = (k, a, b) => { if (it.kf && it.kf[k]) it.kf[k] = it.kf[k].filter(x => x.t < a - 1e-3 || x.t > b + 1e-3); };
      const S = k => KF.at(it, k, T);
      const put = (k, pts) => { const a = pts[0][0], b = pts[pts.length - 1][0]; keep(k, a, b); for (const [tt, v, e] of pts) KF.setKey(it, k, clamp(tt, 0, L), v, e || 'inout'); };
      const s0 = S('scale'), x0 = S('x'), y0 = S('y'), r0 = S('rot');
      const h = (d) => Math.min(L, T + d);
      if (id === 'zoomIn') put('scale', [[0, s0, 'inout'], [L, s0 * 1.18]]);
      if (id === 'zoomOut') put('scale', [[0, s0 * 1.18, 'inout'], [L, s0]]);
      if (id === 'kenburns') { put('scale', [[0, s0 * 1.1, 'inout'], [L, s0 * 1.25]]); put('x', [[0, x0 - (isText ? 0.02 : 0.03), 'inout'], [L, x0 + (isText ? 0.02 : 0.03)]]); }
      if (id === 'punch') put('scale', [[T, s0, 'out'], [h(0.12), s0 * 1.22, 'inout'], [h(0.45), s0]]);
      if (id === 'zoomKill') put('scale', [[T, s0, 'inout'], [h(0.3), s0 * 1.55, 'hold'], [h(1.2), s0 * 1.55, 'inout'], [h(1.55), s0]]);
      if (id === 'shake') {
        const A = isText ? 0.012 : 0.018, n = 9, D = 0.5;
        put('x', Array.from({ length: n + 1 }, (_, i) => [T + i * D / n, x0 + (i === n ? 0 : (i % 2 ? -1 : 1) * A * (1 - i / n)), 'inout']).filter(p => p[0] <= L));
        put('y', Array.from({ length: n + 1 }, (_, i) => [T + i * D / n, y0 + (i === n ? 0 : ((i + 1) % 3 - 1) * A * 0.7 * (1 - i / n)), 'inout']).filter(p => p[0] <= L));
      }
      if (id === 'spin') put('rot', [[T, r0, 'inout'], [h(0.6), r0 + 360]]);
      if (id === 'slideIn') put('x', [[0, isText ? x0 - 0.7 : -1, 'out'], [Math.min(L, 0.5), x0]]);
      sel = new Set([it.id]); tab = it.kind === 'text' ? 'text' : 'klip'; topics[it.kind] = 'pohyb'; kfSel = null;
      commit(); renderTimeline(); renderInsp(); syncMedia(true); txtDrawn = true; drawFrame();
      const fx = FX.find(f => f.id === id); hint(`${fx.l}: pridané ako keyframy, uprav vpravo v téme Pohyb`);
      // ukáž efekt hneď: prehraj úsek, kde sa deje
      const from = fx.on === 'head' ? it.start + T - 0.2 : it.start;
      if (playing) pause();
      seek(Math.max(it.start, from)); playFor(Math.min(2500, (fx.on === 'head' ? 1.9 : Math.min(L, 2.5)) * 1000));
    }

    /* ---------- prechod z jednoduchého editora (video „preletí“ do náhľadu) ---------- */
    let flyEl = null;
    async function enter() {
      root.classList.add('enter');
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const from = opts.fromRect, img = opts.fromImage;
      // obrázok už visí presne nad rámom jednoduchého editora (vytvoril ho on, nech medzi zatvorením a otvorením nič nebliká)
      let fly = opts.flyEl || null;
      if (from && (img || fly) && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const to = frame.getBoundingClientRect();
        if (!fly) {
          fly = document.createElement('img');
          fly.className = 'st-fly'; fly.src = img;
          Object.assign(fly.style, { left: from.left + 'px', top: from.top + 'px', width: from.width + 'px', height: from.height + 'px' });
          document.body.appendChild(fly);
        }
        flyEl = fly;
        frame.style.opacity = '0';
        // cieľ: rovnaký pomer strán ako zdroj, vycentrovaný v ráme náhľadu; jedno spoločné zväčšenie (obraz sa nedeformuje)
        const A = from.width / from.height; let tw = to.width, th = tw / A; if (th > to.height) { th = to.height; tw = th * A; }
        const k = tw / from.width, tx = to.left + (to.width - tw) / 2, ty = to.top + (to.height - th) / 2;
        // plynulé dobrzdenie bez prekmitu (prekmit vyzeral ako poskočenie)
        const anim = fly.animate([
          { transform: 'translate(0,0) scale(1)', borderRadius: '6px' },
          { transform: `translate(${tx - from.left}px, ${ty - from.top}px) scale(${k})`, borderRadius: (6 / k).toFixed(2) + 'px' }
        ], { duration: 460, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' });
        requestAnimationFrame(() => root.classList.add('in'));
        await anim.finished.catch(() => { });
      } else {
        if (fly) fly.remove();
        root.classList.add('in'); await new Promise(r => setTimeout(r, 420));
      }
    }
    /* obrázok z prechodu zmizne, až keď je v náhľade skutočný obraz (inak by na chvíľu presvitol prázdny rám) */
    async function landFly() {
      const fly = flyEl; flyEl = null;
      if (!fly) { root.classList.remove('entering'); frame.style.opacity = ''; return; }
      const v = [...src.values()].map(s => s.video).find(x => x && x.style.visibility !== 'hidden' && x.style.display !== 'none') || [...src.values()].map(s => s.video).find(Boolean);
      if (v && v.readyState < 2) await Promise.race([new Promise(r => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('seeked', r, { once: true }); v.addEventListener('error', r, { once: true }); }), new Promise(r => setTimeout(r, 1500))]);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      frame.style.opacity = ''; root.classList.remove('entering');
      fly.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' }).finished.then(() => fly.remove(), () => fly.remove());
    }

    function close() {
      if (exporting || closed) return;
      if (flyEl) { flyEl.remove(); flyEl = null; }
      closePreview(true);
      pause(); persist(true); Studio._flush = null;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
      ro.disconnect();
      root.classList.add('out');
      setTimeout(() => {
        for (const s of src.values()) {
          for (const v of [s.video, s.video2, s.scrubEl]) if (v) { v._dead = true; v.pause(); v.removeAttribute('src'); v.load(); }
          for (const a of allAudio(s)) { a._dead = true; a.pause(); a.removeAttribute('src'); a.load(); }
        }
        // poistka: čokoľvek, čo sa v okne medzitým ešte objavilo
        root.querySelectorAll('video, audio').forEach(el => { try { el.pause(); el.removeAttribute('src'); el.load(); } catch (e) { } });
        root.remove(); editorOpen = false; document.body.classList.remove('st-open');
        if (opts.onClose) opts.onClose(projectId, P.items.length > 0 || savedOnce);
      }, 260);
    }

    // štart: najprv kostra a animácia, zdroje sa načítajú popri tom
    // projekt a zvukové stopy pripravuje hlavný proces už počas animácie (animáciu to netrhá, dekódovanie videa až po nej)
    if (opts.projectId) {
      prefetch = api.action('projLoad', { id: opts.projectId }).then(prev => {
        for (const pth of new Set((prev.items || []).filter(i => i.src).map(i => i.src))) { const pr = trkLimit(() => api.action('extractTracks', { path: pth, fast: true })); pr.catch(() => { }); trkPre.set(pth, pr); }
        return prev;
      });
      prefetch.catch(() => { });
      // formát projektu (9:16…) treba poznať pred animáciou, inak by náhľad po načítaní poskočil
      const pv = await Promise.race([prefetch.catch(() => null), new Promise(r => setTimeout(() => r(null), 250))]);
      if (pv && FMT[pv.fmt]) P.fmt = pv.fmt;
    }
    // klipy z jednoduchého editora alebo z knižnice: stopy sa začnú pripravovať hneď, popri animácii
    for (const c of (input.clips || [])) if (c && c.path && !trkPre.has(c.path)) { const pr = trkLimit(() => api.action('extractTracks', { path: c.path, fast: true })); pr.catch(() => { }); trkPre.set(c.path, pr); }
    if (!opts.projectId && input.aspect && FMT[input.aspect]) P.fmt = input.aspect;
    root.classList.toggle('entering', !!(opts.fromRect && (opts.fromImage || opts.flyEl)));
    renderAll();
    // najprv dohrá animácia, až potom sa načítavajú zdroje (dekódovanie videa a náhľady by ju inak trhali)
    await enter();
    if (closed) return;
    setTimeout(() => root.classList.add('settled'), 650);
    try { await init(); }
    catch (e) { toast('error', 'Advanced editor sa nepodarilo otvoriť', e.message); }
    if (closed) { if (flyEl) { flyEl.remove(); flyEl = null; } return; }
    setTimeout(() => root.classList.add('settled'), 1000);
    if (input.t != null) seek(input.t);
    landFly();
    Studio._state = () => ({ P, sel: [...sel], t, pps });
    Studio._wa = () => WA;
  }

  /* lazy načítanie: CSS a JS sa pridajú až pri prvom otvorení */
  return { open, get isOpen() { return editorOpen; }, flush: () => (editorOpen && Studio._flush ? Studio._flush() : null), _flush: null, _onEvent: null, textPng, drawText };
})();
