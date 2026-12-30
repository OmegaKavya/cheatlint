// Reads XML and tables of comma- or tab-separated values as nested plain values.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (text) => text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? all;
  const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** An element becomes its text, or an object with "@name" for attributes and the children by name, as a list where there are several. */
export function readXml(text) {
  const root = { kids: Object.create(null), text: '' };
  const stack = [root];
  const tidy = (kids) => Object.fromEntries(Object.entries(kids).map(([k, list]) => [k, list.length > 1 ? list : list[0]]));
  const close = () => {
    const el = stack.pop();
    const own = el.text.trim();
    const bare = !Object.keys(el.kids).length && !Object.keys(el.attrs).length;
    (stack.at(-1).kids[el.name] ??= []).push(bare ? el.text : { ...el.attrs, ...(own && { '#text': own }), ...tidy(el.kids) });
  };
  const part = /<!--([^]*?)-->|<!\[CDATA\[([^]*?)\]\]>|<[!?][^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const [, comment, cdata, end, name, attrs, single, chars] of text.matchAll(part)) {
    const top = stack.at(-1);
    if (comment?.trim()) (top.kids['#comment'] ??= []).push(comment);
    else if (cdata !== undefined) top.text += cdata;
    else if (chars) top.text += plain(chars);
    else if (name) {
      stack.push({ name, kids: Object.create(null), text: '', attrs: Object.fromEntries([...attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [`@${m[1]}`, plain(m[2] ?? m[3])])) });
      if (single) close();
    } else if (end && stack.length > 1) close();
  }
  while (stack.length > 1) close();
  return tidy(root.kids);
}

/** Rows as objects named by the first row, or undefined when it is not a table. */
export function readRows(text) {
  const first = text.slice(0, text.search(/\r?\n|$/));
  const gap = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  if (!first.includes(gap)) return undefined;
  const rows = [[]];
  const cell = new RegExp(`(?:"((?:[^"]|"")*)"|([^${gap}\\r\\n]*))(${gap}|\\r?\\n|$)`, 'g');
  for (const [all, quoted, bare, end] of text.matchAll(cell)) {
    if (!all && !end) break;
    rows.at(-1).push(quoted === undefined ? bare : quoted.replaceAll('""', '"'));
    if (end !== gap) rows.push([]);
  }
  const [names, ...rest] = rows.filter((r) => r.length > 1);
  return rest?.length ? rest.map((r) => Object.fromEntries(r.map((v, i) => [names[i]?.trim() || `column ${i + 1}`, v]))) : undefined;
}
