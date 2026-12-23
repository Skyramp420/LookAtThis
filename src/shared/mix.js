/* Čo patrí do prvej stopy „Mix“. Prehrávače a Discord hrajú len prvú stopu, takže v nej musí byť všetko, čo sa nahráva.
   Jedno miesto pre engine (skladanie klipu), hlavný proces (most do OBS) aj okno (číslovanie stôp v Zvuku). */
(function (root) {
  /* ids = zapnuté stopy v poradí, sysNoVoice = v stope Systém nie je hlasový chat → vráti id stôp do mixu, alebo [] (mix netreba) */
  function mixIds(ids, sysNoVoice) {
    const has = id => ids.includes(id);
    // Systém už obsahuje hru (a chat, ak nie je vylúčený); bez Systému treba zložiť jednotlivé appky
    const parts = has('system') ? ['system', ...(sysNoVoice && has('discord') ? ['discord'] : [])] : ['game', 'discord'].filter(has);
    if (has('mic')) parts.push('mic');
    return parts.length > 1 ? parts : [];
  }
  /* názov prvej stopy v súbore (musí začínať na „Mix“, podľa toho ju spoznajú editory) */
  function mixTitle(parts) {
    if (parts.includes('discord')) return 'Mix (všetko)';
    return parts[0] === 'system' ? 'Mix (systém + mikrofón)' : 'Mix (hra + mikrofón)';
  }
  /* druh stopy podľa jej názvu v súbore */
  const kindOf = t => /^mix/i.test(t) ? 'mix' : /syst/i.test(t) ? 'system' : /^hra|game/i.test(t) ? 'game' : /discord/i.test(t) ? 'discord' : /mikro|^mic/i.test(t) ? 'mic' : '';
  /* ktoré druhy už znejú v danej stope: Mix = všetko, Systém = všetko, čo počuješ („Systém (bez Discordu)“ chat nemá) */
  function insideOf(title) {
    const k = kindOf(title);
    return k === 'mix' ? ['system', 'game', 'discord', 'mic'] : k === 'system' ? (/\(bez /i.test(title) ? ['game'] : ['game', 'discord']) : [];
  }
  /* názvy stôp, ktoré by zneli dvakrát (s ozvenou), keby hrali všetky naraz */
  function doubled(titles) {
    const inside = new Set(titles.flatMap(insideOf));
    return titles.filter(t => inside.has(kindOf(t)));
  }
  /* stopy klipu → riadky mixéra: podľa názvu, potom podľa druhu; neznáme názvy (cudzie video) podľa poradia. -1 = klip stopu nemá */
  function mapTracks(rows, titles) {
    const used = new Set(), out = rows.map(() => -1);
    const take = (r, i) => { if (i >= 0 && out[r] < 0 && !used.has(i)) { out[r] = i; used.add(i); } };
    rows.forEach((t, r) => take(r, titles.findIndex((x, i) => !used.has(i) && x === t)));
    rows.forEach((t, r) => { const k = kindOf(t); if (k) take(r, titles.findIndex((x, i) => !used.has(i) && kindOf(x) === k)); });
    if (!used.size) return rows.map((_, r) => (r < titles.length ? r : -1));
    // prvý riadok je Mix, ale klip ho nemá: nech z neho počuť aspoň jeho prvú stopu
    if (rows.length && out[0] < 0 && kindOf(rows[0]) === 'mix' && titles.length) { const p = out.indexOf(0); if (p >= 0) out[p] = -1; out[0] = 0; }
    return out;
  }
  const api = { mixIds, mixTitle, kindOf, insideOf, doubled, mapTracks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Mix = api;
})(typeof window !== 'undefined' ? window : globalThis);
