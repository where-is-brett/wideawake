// A small reader for the YAML subset the project file uses.
// Block mappings at two-space steps; block sequences of scalars; flow mappings and sequences of scalars on
// one line; plain, single- and double-quoted scalars; comments after a space or at line start.
// Every scalar is a string: nothing is coerced. Anything else is a problem naming its line.
// readYaml returns { value, problems } and never throws.

function stripComment(raw) {
  let quote = null;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    const prev = i === 0 ? ' ' : raw[i - 1];
    if (quote === '"') {
      if (c === '\\') i += 1;
      else if (c === '"') quote = null;
    } else if (quote === "'") {
      if (c === "'") quote = null;
    } else if ((c === '"' || c === "'") && /[\s[{,]/.test(prev)) {
      quote = c;
    } else if (c === '#' && /\s/.test(prev)) {
      return raw.slice(0, i);
    }
  }
  return raw;
}

const ESCAPES = { '"': '"', '\\': '\\', '/': '/', n: '\n', t: '\t' };

// A quoted scalar starting at s[i]; returns { value, end } with end just past the closing quote.
function readQuoted(s, i) {
  const q = s[i];
  let out = '';
  for (let j = i + 1; j < s.length; j += 1) {
    const c = s[j];
    if (q === "'") {
      if (c === "'") {
        if (s[j + 1] === "'") {
          out += "'";
          j += 1;
        } else return { value: out, end: j + 1 };
      } else out += c;
    } else if (c === '\\') {
      const e = s[j + 1];
      if (e === undefined || !Object.hasOwn(ESCAPES, e)) throw new Error(`unsupported escape "\\${e ?? ''}"`);
      out += ESCAPES[e];
      j += 1;
    } else if (c === '"') return { value: out, end: j + 1 };
    else out += c;
  }
  throw new Error('quoted text is not closed on its line');
}

function flowScalar(s, i, stops) {
  let j = i;
  while (s[j] === ' ') j += 1;
  if (s[j] === '"' || s[j] === "'") {
    const r = readQuoted(s, j);
    let k = r.end;
    while (s[k] === ' ') k += 1;
    return { value: r.value, end: k, quoted: true };
  }
  if (s[j] === '[' || s[j] === '{') throw new Error('flow values nest only one level');
  let k = j;
  while (k < s.length && !stops.includes(s[k])) k += 1;
  const raw = s.slice(j, k).trim();
  if (/^[&*!|>%@`]/.test(raw)) throw new Error('anchors, aliases, tags and block scalars are not supported');
  return { value: raw, end: k };
}

function readFlow(s) {
  const open = s[0];
  const close = open === '[' ? ']' : '}';
  let i = 1;
  while (s[i] === ' ') i += 1;
  const out = open === '[' ? [] : {};
  if (s[i] === close) {
    i += 1;
  } else {
    for (;;) {
      if (open === '[') {
        const r = flowScalar(s, i, [',', ']', '}', '{', '[']);
        if (r.value === '' && !r.quoted) throw new Error('empty item in a flow list');
        out.push(r.value);
        i = r.end;
      } else {
        const k = flowScalar(s, i, [':', ',', '}', '{', '[', ']']);
        if (k.value === '' && !k.quoted && s[k.end] !== ':') throw new Error('empty item in a flow mapping');
        if (s[k.end] !== ':') throw new Error('a flow mapping holds "key: value" pairs');
        if (k.value === '' || k.value === '__proto__') throw new Error('a flow mapping key is empty or not allowed');
        if (Object.hasOwn(out, k.value)) throw new Error(`duplicate key "${k.value}"`);
        const v = flowScalar(s, k.end + 1, [',', '}', '{', '[', ']']);
        out[k.value] = v.value;
        i = v.end;
      }
      if (s[i] === ',') {
        i += 1;
        if (s[i] === undefined) throw new Error('flow value is not closed on its line');
      } else if (s[i] === close) {
        i += 1;
        break;
      } else throw new Error('flow value is not closed on its line, or holds a nested value');
    }
  }
  if (s.slice(i).trim() !== '') throw new Error('text after the end of a flow value');
  return out;
}

// The value written after "key:" or "- ".
function readInline(rest) {
  if (rest[0] === '[' || rest[0] === '{') return readFlow(rest);
  if (rest[0] === '"' || rest[0] === "'") {
    const r = readQuoted(rest, 0);
    if (rest.slice(r.end).trim() !== '') throw new Error('text after a quoted value');
    return r.value;
  }
  if (rest[0] === '&') throw new Error('anchors are not supported');
  if (rest[0] === '*') throw new Error('aliases are not supported');
  if (rest[0] === '!') throw new Error('tags are not supported');
  if (rest[0] === '|' || rest[0] === '>') throw new Error('multi-line scalars are not supported');
  if (/^[%@`]/.test(rest)) throw new Error(`"${rest[0]}" cannot start a value`);
  if (/:(\s|$)/.test(rest)) throw new Error('a mapping on one line needs braces');
  return rest;
}

function splitKey(text) {
  if (text[0] === '"' || text[0] === "'") {
    const r = readQuoted(text, 0);
    const after = text.slice(r.end);
    const m = /^\s*:(?:\s+(.*))?$/.exec(after);
    if (!m) return null;
    return { key: r.value, rest: (m[1] ?? '').trim() };
  }
  const m = /^([^\s:][^:]*?|:[^\s][^:]*?)\s*:(?:\s+(.*))?$/.exec(text);
  if (!m) return null;
  return { key: m[1], rest: (m[2] ?? '').trim() };
}

export function readYaml(text, file = 'wideawake.yaml') {
  const problems = [];
  const bad = (n, msg) => problems.push(`${file}: line ${n}: ${msg}`);
  const lines = [];
  try {
    String(text ?? '').split(/\r?\n/).forEach((raw, idx) => {
      const n = idx + 1;
      if (raw.includes('\t')) {
        bad(n, 'tabs are not allowed');
        return;
      }
      const body = stripComment(raw).trimEnd();
      if (body.trim() === '') return;
      if (body === '---' || body === '...') {
        bad(n, 'document markers are not supported');
        return;
      }
      const indent = body.length - body.trimStart().length;
      if (indent % 2 !== 0) {
        bad(n, 'indent must be a multiple of two spaces');
        return;
      }
      lines.push({ n, indent, text: body.trim() });
    });

    let pos = 0;
    const isItem = (t) => t === '-' || t.startsWith('- ');
    const skipDeeper = (indent) => {
      while (pos < lines.length && lines[pos].indent > indent) pos += 1;
    };
    const inline = (rest, n) => {
      try {
        return readInline(rest);
      } catch (e) {
        bad(n, e.message);
        return '';
      }
    };

    const parseSeq = (indent) => {
      const out = [];
      while (pos < lines.length && lines[pos].indent >= indent) {
        const ln = lines[pos];
        pos += 1;
        if (ln.indent > indent) {
          bad(ln.n, 'unexpected indent');
        } else if (!isItem(ln.text)) {
          bad(ln.n, 'a key sits among list items');
        } else {
          const rest = ln.text.slice(1).trim();
          if (rest === '') bad(ln.n, 'list items must be scalars');
          else if (rest[0] === '[' || rest[0] === '{') bad(ln.n, 'list items must be scalars');
          else {
            const kv = rest[0] === '"' || rest[0] === "'" ? null : splitKey(rest);
            if (kv && kv.key !== '') out.push(parseItemMap(ln, kv, indent));
            else out.push(inline(rest, ln.n));
          }
        }
      }
      return out;
    };

    // A list item "- key: value" is a flat map: its first key is on the "- " line, the others sit at the
    // item's indent plus two. Each value is a plain scalar.
    const parseItemMap = (first, firstKv, indent) => {
      const item = {};
      const put = (ln, kv) => {
        let val = '';
        if (kv.rest === '') {
          const next = lines[pos];
          if (next && next.indent > indent + 2) {
            bad(ln.n, "a list item's keys hold plain values only");
            skipDeeper(indent + 2);
          }
        } else {
          val = inline(kv.rest, ln.n);
          if (typeof val !== 'string') {
            bad(ln.n, "a list item's keys hold plain values only");
            val = '';
          }
        }
        if (kv.key === '__proto__') bad(ln.n, 'key "__proto__" is not allowed');
        else if (Object.hasOwn(item, kv.key)) bad(ln.n, `duplicate key "${kv.key}"`);
        else item[kv.key] = val;
      };
      put(first, firstKv);
      while (pos < lines.length && lines[pos].indent === indent + 2) {
        const ln = lines[pos];
        pos += 1;
        let kv = null;
        try {
          kv = splitKey(ln.text);
        } catch (e) {
          bad(ln.n, e.message);
          continue;
        }
        if (isItem(ln.text) || !kv || kv.key === '') bad(ln.n, 'not "key: value"');
        else put(ln, kv);
      }
      return item;
    };

    const parseMap = (indent) => {
      const out = {};
      while (pos < lines.length && lines[pos].indent >= indent) {
        const ln = lines[pos];
        pos += 1;
        if (ln.indent > indent) {
          bad(ln.n, 'unexpected indent');
          continue;
        }
        if (isItem(ln.text)) {
          bad(ln.n, 'a list item sits among keys');
          continue;
        }
        let kv = null;
        try {
          kv = splitKey(ln.text);
        } catch (e) {
          bad(ln.n, e.message);
          continue;
        }
        if (!kv || kv.key === '') {
          bad(ln.n, 'not "key: value"');
          continue;
        }
        let val = '';
        if (kv.rest === '') {
          const next = lines[pos];
          if (next && next.indent > indent) {
            if (next.indent !== indent + 2) {
              bad(next.n, 'indent must step by two spaces');
              skipDeeper(indent);
            } else val = isItem(next.text) ? parseSeq(indent + 2) : parseMap(indent + 2);
          }
        } else val = inline(kv.rest, ln.n);
        if (kv.key === '__proto__') bad(ln.n, 'key "__proto__" is not allowed');
        else if (Object.hasOwn(out, kv.key)) bad(ln.n, `duplicate key "${kv.key}"`);
        else out[kv.key] = val;
      }
      return out;
    };

    let value = {};
    if (lines.length > 0) {
      if (lines[0].indent !== 0) {
        bad(lines[0].n, 'unexpected indent');
        pos = lines.length;
      } else if (isItem(lines[0].text)) {
        bad(lines[0].n, 'the file must be a mapping, not a list');
        pos = lines.length;
      } else value = parseMap(0);
    }
    return { value, problems };
  } catch (e) {
    problems.push(`${file}: ${e.message}`);
    return { value: {}, problems };
  }
}
