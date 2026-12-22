/* Videá, z ktorých sa nedal urobiť náhľad (poškodený súbor, ešte sa kopíruje…): kedy to má zmysel skúsiť znova.
   Bez tejto brzdy sa taký súbor zaradil pri každom prehľadaní knižnice a ffmpeg sa spúšťal dokola. */
const RETRY_NEW = 5000, RETRY_OLD = 60000, FRESH = 60000, MAX = 3;
const sig = st => st.mtimeMs + '|' + st.size;

class ThumbGate {
  constructor() { this.bad = new Map(); }
  /* smie sa to teraz skúsiť? st = { mtimeMs, size } */
  allow(p, st, now = Date.now()) {
    const b = this.bad.get(p); if (!b) return true;
    if (b.sig !== sig(st)) return now - b.at > RETRY_NEW;        // súbor sa zmenil (dokopíroval sa) → znova, ale nie stále dokola
    return b.n < MAX && now - b.at > (now - st.mtimeMs < FRESH ? RETRY_NEW : RETRY_OLD);
  }
  /* vráti true, keď je súbor čerstvý a oplatí sa ho o chvíľu skontrolovať znova */
  fail(p, st, now = Date.now()) {
    const b = this.bad.get(p), s = sig(st);
    const n = b && b.sig === s ? b.n + 1 : 1;
    this.bad.set(p, { sig: s, n, at: now });
    return n < MAX && now - st.mtimeMs < FRESH;
  }
  ok(p) { this.bad.delete(p); }
  /* nedá sa prehrať (v knižnici sa ukáže ako poškodené); čerstvý súbor sa ešte môže kopírovať */
  broken(p, st, now = Date.now()) { const b = this.bad.get(p); return !!b && b.sig === sig(st) && now - st.mtimeMs > 15000; }
}
module.exports = { ThumbGate };
