// The project file, wideawake.yaml: its reader. The keys, patterns and defaults come from
// core/schema/wideawake.schema.json, the one list. Every reader returns { value, problems }, with
// problems prefixed by the file path, and never throws; value is null when there is any problem.
import { readFileSync } from 'node:fs';
import { readYaml } from './yaml.mjs';
import { readSettings } from './settings.mjs';
import { registryFor } from './kinds.mjs';
import { FIXED_PROTECTED, RUN_KEYS, norm, cutAtGlob, hasGlob, patternCovers, patternProblem } from './protected.mjs';

const PROJECT_FILE = 'wideawake.yaml';

// What the method keeps, in one order: the fixed protected set, the project's protected entries, the
// records root, specs and plans, the check when set, then scripts and .mcp.json. Each as
// { path, protected }: protected is true for what the gate protects (fixed, protected entries, the
// check), false for the rest. A trailing slash is dropped, an empty or missing value left out, a
// repeat (after norm) left out with the first kept. A glob is not cut here; a reader cuts on use with cutAtGlob(norm(path)).
export function keptList({ protected: entries = [], gitHooks = [], hookScripts = [], root, specs, plans, check } = {}) {
  const seen = new Map();
  const out = [];
  const add = (raw, isProtected) => {
    if (typeof raw !== 'string') return;
    const path = raw.replace(/\/+$/, '');
    if (path === '') return;
    const first = seen.get(norm(path));
    if (first) {
      first.protected = first.protected || isProtected;
      return;
    }
    const item = { path, protected: isProtected };
    seen.set(norm(path), item);
    out.push(item);
  };
  for (const p of FIXED_PROTECTED) add(p, true);
  for (const p of entries) add(p, true);
  for (const p of gitHooks) add(p, true);
  for (const p of hookScripts) add(p, true);
  for (const p of [root, specs, plans]) add(p, false);
  add(check, true);
  add('scripts', false);
  add('.mcp.json', false);
  return out;
}
const SCHEMA = JSON.parse(readFileSync(new URL('../../schema/wideawake.schema.json', import.meta.url), 'utf8'));

const clone = (v) => JSON.parse(JSON.stringify(v));
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A relative posix path: "./" and a trailing "/" dropped (the slash kept for a folder when asked).
function normPath(text, keepSlash) {
  if (text.includes('\\')) return { error: `"${text}" holds a backslash` };
  if (text.startsWith('/')) return { error: `"${text}" is not a relative path` };
  let t = text;
  while (t.startsWith('./')) t = t.slice(2);
  const folder = t.endsWith('/');
  while (t.endsWith('/')) t = t.slice(0, -1);
  if (t === '' || t === '.') return { error: `"${text}" is empty` };
  for (const seg of t.split('/')) {
    if (seg === '') return { error: `"${text}" holds an empty segment` };
    if (seg === '..') return { error: `"${text}" holds ".."` };
    if (seg === '.') return { error: `"${text}" holds a "." segment` };
  }
  return { value: keepSlash && folder ? `${t}/` : t };
}

// The lines of the two settings blocks; every other line blanked so line numbers hold.
// A key written as a one-line flow map is blanked in place and its entries, as the equivalent block
// lines, follow the last line; lineMap sends those later line numbers back to the flow line. A flow
// value that is not a flat map of plain values, or whose text holds a quote or a #, is a problem
// naming the key and its line.
function settingsText(text, parsed, bad) {
  const lines = String(text ?? '').split(/\r?\n/);
  let inBlock = false;
  const extra = [];
  const lineMap = new Map();
  const out = lines.map((line, idx) => {
    const flow = /^(ahead_of_principal|decides):\s*[{[]/.exec(line);
    if (flow) {
      inBlock = false;
      const key = flow[1];
      const v = parsed?.[key];
      const inner = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}'));
      if (!isMap(v) || !Object.values(v).every((x) => typeof x === 'string')) {
        bad(key, `line ${idx + 1}: a flow value must be a flat map of plain values`);
      } else if (/["'#]/.test(inner)) {
        bad(key, `line ${idx + 1}: a flow value takes plain values only, with no quote and no #`);
      } else {
        for (const l of [`${key}:`, ...Object.entries(v).map(([k, x]) => `  ${k}: ${x}`)]) {
          extra.push(l);
          lineMap.set(lines.length + extra.length, idx + 1);
        }
      }
      return '';
    }
    if (/^(ahead_of_principal|decides):/.test(line)) inBlock = true;
    else if (/^\S/.test(line) && !line.startsWith('#')) inBlock = false;
    return inBlock ? line : '';
  });
  return { text: [...out, ...extra].join('\n'), lineMap };
}

export function readProject(text, file = PROJECT_FILE) {
  const problems = [];
  const bad = (path, msg) => problems.push(`${file}: ${path}: ${msg}`);

  const y = readYaml(text, file);
  if (y.problems.length > 0) return { value: null, problems: y.problems };

  function scalar(node, v, path) {
    if (typeof v !== 'string') {
      bad(path, 'must be a single text value');
      return undefined;
    }
    if (node.enum && !node.enum.includes(v)) {
      bad(path, `"${v}" is not one of ${node.enum.join(', ')}`);
      return undefined;
    }
    if (node.pattern && !new RegExp(node.pattern).test(v)) {
      bad(path, `"${v}" does not match ${node.pattern}`);
      return undefined;
    }
    if (node['x-not'] && node['x-not'].includes(v.toLowerCase())) {
      bad(path, `"${v}" is a method word`);
      return undefined;
    }
    if (node['x-kind'] === 'nonempty' && v.trim() === '') {
      bad(path, 'must not be empty');
      return undefined;
    }
    if (node['x-kind'] === 'path' || node['x-kind'] === 'folder-path') {
      const r = normPath(v, node['x-kind'] === 'folder-path');
      if (r.error) {
        bad(path, r.error);
        return undefined;
      }
      return r.value;
    }
    return v;
  }

  function walk(node, v, path) {
    if (node.type === 'array') {
      if (!Array.isArray(v)) {
        bad(path, 'must be a list');
        return undefined;
      }
      return v.map((item, i) => (node.items.type === 'object' ? walk(node.items, item, `${path}[${i}]`) : scalar(node.items, item, `${path}[${i}]`))).filter((x) => x !== undefined);
    }
    if (node.type === 'object') {
      if (!isMap(v)) {
        bad(path, 'must be a mapping');
        return undefined;
      }
      const props = node.properties ?? {};
      const out = {};
      for (const key of Object.keys(v)) {
        if (!Object.hasOwn(props, key)) {
          const sub = path ? `${path}.${key}` : key;
          if (node['x-unknown']) bad(path, node['x-unknown'].replace('{key}', key));
          else bad(sub, 'unknown key');
        }
      }
      for (const [key, prop] of Object.entries(props)) {
        const sub = path ? `${path}.${key}` : key;
        if (prop['x-kind'] === 'settings') continue;
        if (v[key] === undefined) {
          if ((node.required ?? []).includes(key)) bad(sub, 'is required');
          else if (Object.hasOwn(prop, 'default')) out[key] = clone(prop.default);
          // An object marked x-absent is left out of the value when the file does not have it.
          else if (prop.type === 'object' && !prop['x-absent']) out[key] = walk(prop, {}, sub);
        } else {
          const r = walk(prop, v[key], sub);
          if (r !== undefined) out[key] = r;
        }
      }
      return out;
    }
    return scalar(node, v, path);
  }

  const root = walk(SCHEMA, y.value, '');
  // A top-level key whose schema node names an extra needs that extra on (or a mapping).
  if (root) {
    for (const [key, prop] of Object.entries(SCHEMA.properties)) {
      const name = prop['x-needs-extra'];
      if (name === undefined || y.value[key] === undefined) continue;
      const setting = Object.hasOwn(root.extras ?? {}, name) ? root.extras[name] : undefined;
      if (setting !== 'on' && !isMap(setting)) bad(key, `needs extras.${name} on`);
    }
  }

  // The two settings blocks, in block form or as one-line flow maps of plain values, read by the settings reader.
  const principalName = root?.principal?.name ?? y.value?.principal?.name;
  const deciders = [...(typeof principalName === 'string' ? [principalName] : []), 'lead'];
  const blockKeys = new Set(String(text).split(/\r?\n/).map((l) => /^(ahead_of_principal|decides):/.exec(l)?.[1]).filter(Boolean));
  for (const key of ['ahead_of_principal', 'decides']) {
    if (Object.hasOwn(y.value, key) !== blockKeys.has(key)) bad(key, `must be written as "${key}:" at the start of a line, in block form or as a one-line flow map`);
  }
  const st = settingsText(text, y.value, bad);
  const s = readSettings(st.text, { deciders }, file);
  problems.push(...s.problems.map((p) => p.replace(/line (\d+)/, (m, n) => (st.lineMap.has(Number(n)) ? `line ${st.lineMap.get(Number(n))}` : m))));
  const aheadDefault = SCHEMA.properties.ahead_of_principal.default.default;
  s.value.ahead = { default: aheadDefault, ...s.value.ahead };

  // git_hooks: plain folders, none inside or holding a folder the method keeps (records root, specs,
  // plans). protected_patterns: no bracket, brace or ** inside a segment, and none that matches all of
  // a records folder (the folder itself, or one of two probe paths under it, wideawake-probe and wideawake-probe/wideawake-probe).
  if (root && Array.isArray(root.git_hooks)) {
    const folders = [root.records?.root, root.records?.specs, root.records?.plans].filter((f) => typeof f === 'string');
    for (const entry of root.git_hooks) {
      if (hasGlob(norm(entry))) {
        bad('git_hooks', `"${entry}" holds a glob`);
        continue;
      }
      const o = norm(entry).replace(/\/+$/, '');
      if (o === '.claude/worktrees' || o.startsWith('.claude/worktrees/')) {
        bad('git_hooks', `"${entry}" is under .claude/worktrees/, which no landing may track`);
        continue;
      }
      const folder = folders.find((f) => {
        const k = norm(f).replace(/\/+$/, '');
        return o === k || o.startsWith(`${k}/`) || k.startsWith(`${o}/`);
      });
      if (folder !== undefined) bad('git_hooks', `"${entry}" overlaps "${folder}", kept by the method`);
    }
  }
  if (root && Array.isArray(root.hook_scripts)) {
    const folders = [root.records?.root, root.records?.specs, root.records?.plans].filter((f) => typeof f === 'string');
    for (const entry of root.hook_scripts) {
      if (hasGlob(norm(entry))) {
        bad('hook_scripts', `"${entry}" holds a glob`);
        continue;
      }
      const o = norm(entry).replace(/\/+$/, '');
      if (o === '.claude/worktrees' || o.startsWith('.claude/worktrees/')) {
        bad('hook_scripts', `"${entry}" is under .claude/worktrees/, which no landing may track`);
        continue;
      }
      const folder = folders.find((f) => {
        const k = norm(f).replace(/\/+$/, '');
        return o === k || o.startsWith(`${k}/`) || k.startsWith(`${o}/`);
      });
      if (folder !== undefined) bad('hook_scripts', `"${entry}" overlaps "${folder}", kept by the method`);
    }
  }
  // The raw items, so the index is the source index and a file that failed its path check is still present.
  if (root && Array.isArray(y.value.hook_scripts_cover)) {
    y.value.hook_scripts_cover.forEach((item, i) => {
      if (!isMap(item)) return;
      const has = (k) => typeof item[k] === 'string';
      const ok = has('file') && ((has('command') && !has('env') && !has('value') && !has('value_sha256')) ||
        (!has('command') && has('env') && has('value_sha256') && !has('value')));
      if (!ok) bad(`hook_scripts_cover[${i}]`, 'needs file: with command:, or file: with env: and value_sha256:');
      else if (has('value_sha256') && !/^[0-9a-f]{64}$/.test(item.value_sha256)) bad(`hook_scripts_cover[${i}]`, 'value_sha256 is not 64 lowercase hex digits');
    });
  }
  if (root && Array.isArray(root.settings_keys_inert)) {
    for (const key of root.settings_keys_inert) {
      if (key === 'env' || RUN_KEYS.includes(key)) {
        bad('settings_keys_inert', `"${key}" runs something, so Wideawake reads it and it cannot be listed as inert`);
      }
    }
  }
  if (root && Array.isArray(root.submodules)) {
    for (const entry of root.submodules) {
      if (hasGlob(norm(entry))) bad('submodules', `"${entry}" holds a glob`);
    }
  }
  if (root && Array.isArray(root.protected_patterns)) {
    const folders = [root.records?.root, root.records?.specs, root.records?.plans].filter((f) => typeof f === 'string');
    for (const pattern of root.protected_patterns) {
      const why = patternProblem(pattern);
      if (why !== null) {
        bad('protected_patterns', `"${pattern}" ${why}`);
        continue;
      }
      const all = folders.find((f) => [f, `${f}/wideawake-probe`, `${f}/wideawake-probe/wideawake-probe`].some((probe) => patternCovers(pattern, probe)));
      if (all !== undefined) bad('protected_patterns', `"${pattern}" matches all of "${all}"`);
    }
  }

  // An outside path may not be, hold, or sit inside anything the method keeps (the one list,
  // keptPaths). Each side is normed (NFKC, lower case) then cut at its first glob, so no spelling
  // slips past; a side that cuts to '' overlaps everything. One problem per entry, naming the first
  // kept path that equals or sits inside it, else the first that holds it.
  if (root && Array.isArray(root.outside)) {
    const kept = keptList({ protected: root.protected, gitHooks: root.git_hooks, hookScripts: root.hook_scripts, root: root.records?.root, specs: root.records?.specs, plans: root.records?.plans, check: root.check });
    const bare = (p) => cutAtGlob(norm(p)).replace(/\/+$/, '');
    for (const entry of root.outside) {
      const o = bare(entry);
      const inside = (f) => o === '' || f === o || f.startsWith(`${o}/`);
      const holds = (f) => f === '' || o === f || o.startsWith(`${f}/`);
      const named = kept.find((k) => inside(bare(k.path))) ?? kept.find((k) => holds(bare(k.path)));
      if (named !== undefined) bad('outside', `"${entry.replace(/\/+$/, '')}" overlaps "${named.path}", kept by the method`);
    }
  }

  if (problems.length > 0 || !root) return { value: null, problems };
  const value = { ...root, ahead: s.value.ahead, decides: s.value.decides };
  // The rules the extras a project has on add run last, on the final value, and only when the core
  // found nothing.
  for (const rule of registryFor(value).loadRules) problems.push(...rule(value));
  if (problems.length > 0) return { value: null, problems };
  return { value, problems };
}

export function loadProject(tree) {
  // an error thrown by the read (a refusal, an unreadable working tree) is not "missing": it goes out
  const text = tree.read(PROJECT_FILE);
  if (text === null || text === undefined) return { value: null, problems: [`${PROJECT_FILE}: is missing`] };
  return readProject(text, PROJECT_FILE);
}
