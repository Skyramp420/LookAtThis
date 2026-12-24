/* Morph: prekreslenie bez zahodenia prvkov. Namiesto innerHTML porovná nové HTML s tým, čo je na stránke, a zmení len rozdiely.
   Prvok teda ostane ten istý → jeho CSS prechody dobehnú (jazdec, prepínač, výber), nestratí sa posunutie ani rozťahané plátno.
   Kľúč (data-key, data-id, data-lane…) spáruje prvky aj po zmene poradia; data-keep = obsah a vlastnosti prvku patria skriptu. */
window.Morph = (function () {
  const KEYS = ['data-key', 'data-id', 'data-lane', 'data-grp', 'data-tw', 'data-tb', 'data-kt', 'data-st'];
  const keyOf = n => {
    if (n.nodeType !== 1) return '';
    if (n.id) return '#' + n.id;
    for (const k of KEYS) { const v = n.getAttribute(k); if (v != null) return n.nodeName + k + v; }
    return '';
  };
  const typeOf = n => n.nodeType === 1 ? n.nodeName + '.' + (n.classList[0] || '') : '#' + n.nodeType;

  function attrs(a, b) {
    for (const x of [...a.attributes]) if (!b.hasAttribute(x.name)) a.removeAttribute(x.name);
    for (const x of b.attributes) if (a.getAttribute(x.name) !== x.value) a.setAttribute(x.name, x.value);
    // stav polí nie je v atribútoch: hodnota posuvníka, zaškrtnutie; do poľa, kde sa píše, sa nesiaha
    if (a.nodeName === 'INPUT') {
      if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
      else if (a.type !== 'file' && (a.type === 'range' || a !== document.activeElement)) { const v = b.getAttribute('value') ?? ''; if (a.value !== v) a.value = v; }
    }
  }
  function node(a, b) {
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    if (a.hasAttribute('data-keep')) return;
    attrs(a, b);
    if (a.nodeName === 'TEXTAREA') { if (a !== document.activeElement && a.value !== b.value) a.value = b.value; return; }
    if (a.nodeName === 'svg') { if (a.innerHTML !== b.innerHTML) a.innerHTML = b.innerHTML; return; }
    kids(a, b);
  }
  function kids(from, to) {
    const keyed = new Map(), pool = new Map();
    for (const c of from.childNodes) {
      const k = keyOf(c);
      if (k && !keyed.has(k)) keyed.set(k, c); else { const t = typeOf(c); if (!pool.has(t)) pool.set(t, []); pool.get(t).push(c); }
    }
    let at = from.firstChild;
    for (const n of [...to.childNodes]) {
      const k = keyOf(n);
      let m = null;
      if (k) { m = keyed.get(k) || null; if (m && m.nodeName !== n.nodeName) m = null; else keyed.delete(k); }
      else { const p = pool.get(typeOf(n)); if (p && p.length) m = p.shift(); }
      if (m) {
        node(m, n);
        if (m === at) at = at.nextSibling; else from.insertBefore(m, at);
      } else from.insertBefore(n, at);
    }
    for (const c of keyed.values()) c.remove();
    for (const p of pool.values()) for (const c of p) c.remove();
  }
  return function (el, html) {
    const t = document.createElement('template'); t.innerHTML = html;
    kids(el, t.content);
  };
})();
