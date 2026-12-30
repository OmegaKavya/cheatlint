const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Removes markup but keeps tags that are the text itself, as in "Which tag is a heading? <h1>".
 * Markup comes in pairs around some text, or as a line break or picture.
 */
function stripTags(text) {
  if (!text.includes('<')) return text;
  if (text.length > 5000) return text.replace(/<\/?[a-z][^<>]*>/gi, ' ');
  let out = text;
  for (let before; before !== out;) {
    before = out;
    out = out.replace(/<([a-z][a-z0-9-]*)(?:\s[^<>]*)?>((?:(?!<\/?\1[\s>])[^])*?\S(?:(?!<\/?\1[\s>])[^])*?)<\/\1>/gi, ' $2 ');
  }
  const plain = out.replace(/<(?:br|hr|img|wbr)\b[^<>]*>/gi, ' ');
  return plain.trim() ? plain : out;
}

/** Text as a learner reads it: no markup or entities, one kind of quote and space, and lower case unless `cased`. */
export function norm(value, cased = false) {
  const text = stripTags(String(value))
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return cased ? text : text.toLowerCase();
}

const wordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Where `part` stands in `text` as whole words, or -1. Both must be normalised. */
export function findWords(text, part) {
  if (!part) return -1;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + 1)) {
    const startOk = !wordChar(part[0]) || !wordChar(text[i - 1]);
    const endOk = !wordChar(part.at(-1)) || !wordChar(text[i + part.length]);
    if (startOk && endOk) return i;
  }
  return -1;
}
