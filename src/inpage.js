// Functions that run inside the page under test. Each must stand on its own.

/** Runs before the page's own scripts: opens closed parts, and reports data the page unpacks by itself. */
export function watchUnpacking() {
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function open(init) { return attachShadow.call(this, { ...init, mode: 'open' }); };
  // Data that was scrambled on its way usually ends in JSON.parse once it is readable.
  const { parse } = JSON;
  const report = globalThis.cheatlintReport;
  delete globalThis.cheatlintReport;
  let left = 3000;
  JSON.parse = function (text, ...rest) {
    const value = parse.call(this, text, ...rest);
    if (value !== null && typeof value === 'object' && left > 0 && String(text).length < 5_000_000) {
      left--;
      report?.(String(text)).catch(() => {});
    }
    return value;
  };
}

/** The live document as nested plain objects, without its scripts. */
export function readLive() {
  const walk = (el) => {
    const out = {};
    for (const a of el.attributes) out[`@${a.name}`] = a.value;
    // The live state, which the attributes do not show.
    if ('checked' in el && el.checked) out['@checked'] = 'checked';
    if (el.localName === 'input' && el.type === 'hidden' && el.value) out['@value'] = el.value;
    const kids = [];
    for (const n of [...(el.shadowRoot?.childNodes ?? []), ...(el.localName === 'template' ? el.content.childNodes : el.childNodes)]) {
      if (n.nodeType === 8 && n.data.trim()) kids.push({ '#comment': n.data });
      if (n.nodeType !== 1 || n.localName === 'script' || n.localName === 'style') continue;
      kids.push(walk(n));
    }
    const own = el.shadowRoot ?? el;
    const text = el.localName === 'html' || el.localName === 'body' ? '' : own.textContent.replace(/\s+/g, ' ').trim();
    if (text && (text.length < 2000 || !own.children.length)) out['#text'] = text;
    if (kids.length) out[el.localName] = kids;
    return out;
  };
  return walk(document.documentElement);
}

/** Storage, databases, the variables of the page's scripts, and what React and Vue hold for the parts on screen. */
export async function readState(names) {
  const store = (s) => Object.fromEntries(Object.keys(s).map((k) => [k, s.getItem(k)]));
  const frame = document.createElement('iframe');
  document.documentElement.append(frame);
  const usual = new Set(Object.getOwnPropertyNames(frame.contentWindow));
  frame.remove();
  const plain = (v) => {
    try {
      if (typeof v === 'function' || v instanceof Node || v === window) return undefined;
      const text = JSON.stringify(v);
      return text && text.length < 5_000_000 ? JSON.parse(text) : undefined;
    } catch { return undefined; }
  };
  const globals = {};
  for (const name of Object.getOwnPropertyNames(window)) {
    if (usual.has(name) || /^\d+$/.test(name)) continue;
    let v;
    try { v = plain(window[name]); } catch { /* not for reading */ }
    if (v !== undefined) globals[name] = v;
  }
  // Names made with let and const are not on the window.
  for (const [name, value] of Object.entries(names ?? {})) globals[name] ??= value;

  const parts = [];
  const seen = new Set();
  const keep = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v) || parts.length > 400) return;
    seen.add(v);
    const copy = {};
    for (const k of Object.keys(v).slice(0, 60)) {
      if (k === 'children' || k[0] === '$' || k.startsWith('__')) continue;
      const c = plain(v[k]);
      if (c !== undefined && JSON.stringify(c).length < 200_000) copy[k] = c;
    }
    if (Object.keys(copy).length) parts.push(copy);
  };
  for (const el of [...document.querySelectorAll('*')].slice(0, 5000)) {
    const fiber = el[Object.keys(el).find((k) => /^__react(Fiber|InternalInstance|Container)\$/.test(k))];
    for (let f = fiber, n = 0; f && n < 60; f = f.return, n++) {
      if (seen.has(f)) break;
      seen.add(f);
      if (typeof f.type === 'string') continue;
      keep(f.memoizedProps);
      if (typeof f.type === 'function' && f.type.prototype?.isReactComponent) keep(f.memoizedState);
      else for (let h = f.memoizedState, i = 0; h && typeof h === 'object' && 'next' in h && i < 40; h = h.next, i++) keep({ state: h.memoizedState });
    }
    for (let c = el.__vueParentComponent; c && !seen.has(c); c = c.parent) {
      seen.add(c);
      for (const v of [c.props, c.setupState, c.data]) keep(v);
    }
    if (el.__vue__) keep(el.__vue__.$data);
  }

  const databases = {};
  try {
    for (const { name } of (await indexedDB.databases()).slice(0, 10)) {
      const ask = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = no; r.onblocked = no; });
      const db = await ask(indexedDB.open(name));
      for (const table of [...db.objectStoreNames]) databases[`${name} ${table}`] = plain(await ask(db.transaction(table).objectStore(table).getAll(null, 5000)));
      db.close();
    }
  } catch { /* none, or not allowed */ }
  const safe = (f) => { try { return f(); } catch { return {}; } };
  return { localStorage: safe(() => store(localStorage)), sessionStorage: safe(() => store(sessionStorage)), IndexedDB: databases, 'global variables': globals, 'component data': parts };
}
