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
  const api = { mixIds, mixTitle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Mix = api;
})(typeof window !== 'undefined' ? window : globalThis);
