// Init's templates and the records skeleton. Readers return { value, problems } and never throw;
// value is null when there is any problem. The library returns text and writes nothing.
import { readFileSync } from 'node:fs';
import { SYSTEM } from './install-record.mjs';
import { recordsContext, readTopPage, readStream, countWords } from './records.mjs';

export const INIT_KEYS = ['stream', 'stream_summary', 'what_it_is', 'date'];

// Line breaks: CR, LF, and U+2028/U+2029, which editors and renderers may break on though the record readers do not.
const BREAK = new RegExp(`[\\r\\n${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`);
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// bytes(relPath under core/): a source of the hashed bytes, or null to read beside this module.
function fromCore(rel, source) {
  if (typeof source === 'function') {
    const b = source(rel);
    if (b === null || b === undefined) throw new Error('not in the source');
    return Buffer.from(b).toString('utf8');
  }
  return readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
}

function template(name, source) {
  try {
    return { value: fromCore(`templates/${name}`, source), problems: [] };
  } catch (e) {
    return { value: null, problems: [`${name}: cannot be read`] };
  }
}

export function renderTemplate(text, values, file) {
  const problems = [];
  const vals = isMap(values) ? values : {};
  const out = String(text).replace(/\{\{([a-z_]+)\}\}/g, (m, key) => {
    const v = Object.hasOwn(vals, key) ? vals[key] : undefined;
    if (typeof v !== 'string') {
      problems.push(`${file}: no value for {{${key}}}`);
      return m;
    }
    if (BREAK.test(v) || v.includes('{{') || v.includes('}}')) {
      problems.push(`${file}: the value for {{${key}}} holds a newline or braces`);
      return m;
    }
    return v;
  });
  if (problems.length === 0 && out.includes('{{')) problems.push(`${file}: a {{ is left after rendering`);
  return problems.length > 0 ? { value: null, problems } : { value: out, problems };
}

function isDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function checkAnswers(answers) {
  const problems = [];
  const a = isMap(answers) ? answers : {};
  for (const k of INIT_KEYS) {
    if (!Object.hasOwn(a, k) || a[k] === undefined) problems.push(`init: ${k} is missing`);
    else if (typeof a[k] !== 'string') problems.push(`init: ${k} must be text`);
  }
  for (const k of Object.keys(a)) if (!INIT_KEYS.includes(k)) problems.push(`init: ${k} is not an answer init takes`);
  const ok = (k) => Object.hasOwn(a, k) && typeof a[k] === 'string';
  if (ok('stream') && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.stream) || a.stream.length > 40)) {
    problems.push('init: stream must be lower-case words joined by single hyphens, at most 40 characters');
  }
  for (const k of ['stream_summary', 'what_it_is']) {
    if (!ok(k)) continue;
    const v = a[k];
    if (v.trim() === '' || v !== v.trim() || v.length > 200 || v.startsWith('#') || BREAK.test(v) || CONTROL.test(v) || /[|"`]|\{\{|\}\}/.test(v)) {
      problems.push(`init: ${k} must be one trimmed line of 1 to 200 characters, not starting with #, with no |, ", \`, {{, }}, line break or control character`);
    }
  }
  if (ok('date') && !isDate(a.date)) problems.push('init: date must be a real date as YYYY-MM-DD');
  return problems;
}

export function initFiles(project, answers, source) {
  const problems = checkAnswers(answers);
  if (problems.length > 0) return { value: null, problems };
  let ctx;
  let values;
  try {
    ctx = recordsContext(project);
    values = {
      project: project.project,
      principal: project.principal.name,
      streams_dir: ctx.streamsDir,
      ...Object.fromEntries(INIT_KEYS.map((k) => [k, answers[k]])),
    };
  } catch {
    return { value: null, problems: ['init: the project file was not read'] };
  }
  const files = {};
  for (const [name, path] of [
    ['records/top-page.md', ctx.top],
    ['records/stream.md', `${ctx.streamsDir}${answers.stream}.md`],
  ]) {
    const t = template(name, source);
    if (t.value === null) return { value: null, problems: t.problems };
    const r = renderTemplate(t.value, values, name);
    if (r.value === null) return { value: null, problems: r.problems };
    files[path] = r.value;
  }
  const top = readTopPage(files[ctx.top], ctx, ctx.top);
  const streamPath = `${ctx.streamsDir}${answers.stream}.md`;
  const stream = readStream(files[streamPath], streamPath, ctx);
  const unread = [...top.problems, ...stream.problems].map((p) => `init: the skeleton would not read: ${p}`);
  if (unread.length > 0) return { value: null, problems: unread };
  files[`${ctx.briefsDir}.gitkeep`] = '';
  return { value: files, problems: [] };
}

// ---- The rule page's generated block ----
export const BLOCK_BEGIN = '<!-- wideawake: begin generated block, do not edit -->';
export const BLOCK_END = '<!-- wideawake: end generated block -->';
export const BLOCK_WORD_LIMIT = 400;
export const USER_VERSIONS = '~/.wideawake/versions';

function readPage(name, source) {
  try {
    return { value: fromCore(`pages/${name}`, source), problems: [] };
  } catch {
    return { value: null, problems: [`${name}: cannot be read`] };
  }
}

export function pagesFolder(project) {
  if (typeof project?.wideawake !== 'string') return { value: null, problems: ['wideawake.yaml: the version was not read'] };
  if (project.core_from === 'system') return { value: `${SYSTEM.root}/${project.wideawake}/core/pages`, problems: [] };
  return { value: `${USER_VERSIONS}/${project.wideawake}/core/pages`, problems: [] };
}

export function ruleBlock(project, source) {
  const folder = pagesFolder(project);
  if (folder.value === null) return { value: null, problems: folder.problems };
  const t = readPage('block.md', source);
  if (t.value === null) return { value: null, problems: t.problems };
  let values;
  try {
    const ctx = recordsContext(project);
    values = {
      version: project.wideawake,
      pages: folder.value,
      top: ctx.top,
      streams_dir: ctx.streamsDir,
      root: ctx.root,
      principal: project.principal.name,
      principal_upper: project.principal.name.toUpperCase(),
      trailer: project.principal.words_trailer,
      check_line: typeof project.check === 'string' ? `\`${project.check}\`, ` : '',
      tier_lead: project.tiers.lead,
      tier_owner: project.tiers.owner,
      tier_builder: project.tiers.builder,
      tier_search: project.tiers.search,
    };
  } catch {
    return { value: null, problems: ['block: the project file was not read'] };
  }
  const r = renderTemplate(t.value, values, 'block.md');
  if (r.value === null) return r;
  const words = countWords(r.value);
  if (words > BLOCK_WORD_LIMIT) {
    return { value: null, problems: [`block: ${words} words, more than the ${BLOCK_WORD_LIMIT} allowed`] };
  }
  return { value: `${BLOCK_BEGIN}\n${r.value.replace(/\n*$/, '')}\n${BLOCK_END}\n`, problems: [] };
}

// The one marker reader: lines with their endings, and where the block is, or why it cannot be found.
// { lines: [[text, ending]], begin, end, problem } where begin is -1 when there is no marker at all.
function readMarkers(text) {
  const parts = text.split(/(\r?\n)/);
  const lines = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (i + 1 < parts.length || parts[i] !== '') lines.push([parts[i], parts[i + 1] ?? '']);
  }
  const begins = [];
  const ends = [];
  const fenced = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i][0];
    const f = /^\s*(`{3,}|~{3,})/.exec(t);
    if (f !== null) {
      if (!inFence) {
        inFence = true;
        fenceChar = f[1][0];
        fenceLen = f[1].length;
      } else if (f[1][0] === fenceChar && f[1].length >= fenceLen) {
        inFence = false;
      }
    }
    fenced.push(inFence);
    if (t === BLOCK_BEGIN) begins.push(i);
    else if (t === BLOCK_END) ends.push(i);
    else if (t.includes(BLOCK_BEGIN) || t.includes(BLOCK_END)) {
      return { lines, begin: -1, end: -1, problem: `line ${i + 1} holds a Wideawake marker with other text` };
    }
  }
  if (begins.length === 0 && ends.length === 0) return { lines, begin: -1, end: -1, problem: null };
  const broken = (why) => ({ lines, begin: -1, end: -1, problem: `the Wideawake block's markers are broken: ${why}` });
  if (begins.length !== 1 || ends.length !== 1) {
    return broken(`one begin and one end expected; found ${begins.length} and ${ends.length}`);
  }
  if (ends[0] < begins[0]) return broken('the end comes before the begin');
  if (fenced[begins[0]] || fenced[ends[0]]) {
    return { lines, begin: -1, end: -1, problem: "the Wideawake block's markers sit inside a fenced code block" };
  }
  return { lines, begin: begins[0], end: ends[0], problem: null };
}

export function extractRuleBlock(text) {
  try {
    if (typeof text !== 'string') return null;
    const m = readMarkers(text);
    if (m.problem !== null || m.begin < 0) return null;
    return `${m.lines.slice(m.begin, m.end + 1).map((l) => l[0]).join('\n')}\n`;
  } catch {
    return null;
  }
}

export function placeRuleBlock(pageText, project, source) {
  const b = ruleBlock(project, source);
  if (b.value === null) return b;
  if (pageText === null) return { value: `# ${project.project}\n\n${b.value}`, problems: [] };
  if (typeof pageText !== 'string') return { value: null, problems: ['the page is not text'] };
  const m = readMarkers(pageText);
  if (m.problem !== null) return { value: null, problems: [m.problem] };
  const endings = m.lines.map((l) => l[1]).filter((e) => e !== '');
  const crlf = endings.length > 0 && endings.every((e) => e === '\r\n');
  const nl = crlf ? '\r\n' : '\n';
  const block = crlf ? b.value.replace(/\n/g, '\r\n') : b.value;
  if (m.begin < 0) {
    const sep = pageText === '' || /\n$/.test(pageText) ? '' : nl;
    return { value: `${pageText}${sep}${nl}${block}`, problems: [] };
  }
  const join = (ls) => ls.map((l) => l[0] + l[1]).join('');
  return { value: join(m.lines.slice(0, m.begin)) + block + join(m.lines.slice(m.end + 1)), problems: [] };
}

export function checkRuleBlock(pageText, project, file, source) {
  if (pageText === null || pageText === undefined) return [`${file}: is missing`];
  if (typeof pageText !== 'string') return [`${file}: is not text`];
  const m = readMarkers(pageText);
  if (m.problem !== null) return [`${file}: ${m.problem}`];
  if (m.begin < 0) return [`${file}: has no Wideawake block`];
  const b = ruleBlock(project, source);
  if (b.value === null) return b.problems.map((p) => `${file}: ${p}`);
  if (extractRuleBlock(pageText) !== b.value) return [`${file}: the Wideawake block is not what Wideawake ${project.wideawake} generates`];
  return [];
}

export function settingsDenials(source) {
  const t = template('claude/settings-deny.json', source);
  if (t.value === null) return [];
  try {
    const deny = JSON.parse(t.value)?.permissions?.deny;
    return Array.isArray(deny) ? deny.filter((d) => typeof d === 'string') : [];
  } catch {
    return [];
  }
}
