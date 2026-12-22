// Readers of the two settings blocks of the project file: ahead_of_principal and decides.
// A reader returns { value, problems }; problems are strings prefixed with the file path; none throws.

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const AHEAD_VALUES = ['off', 'draft', 'plan', 'build'];
const SETTINGS_FILE = 'wideawake.yaml';

const at = (file, msg) => (file ? `${file}: ${msg}` : msg);

export function readSettings(text, { deciders }, file = SETTINGS_FILE) {
  const problems = [];
  const value = {
    ahead: { streams: {}, features: {} },
    decides: { streams: {}, features: {} },
  };
  const tops = { ahead_of_principal: 'ahead', decides: 'decides' };
  let top = null;
  let sec = null;
  const seenTop = new Set();
  const seenSec = new Set();
  String(text ?? '').split(/\r?\n/).forEach((raw, idx) => {
    if (/\t/.test(raw.replace(/#.*$/, ''))) {
      problems.push(at(file, `line ${idx + 1}: tabs are not allowed`));
      return;
    }
    const line = raw.replace(/#.*$/, '').trimEnd();
    if (line.trim() === '') return;
    const where = `line ${idx + 1}`;
    const indent = /^ */.exec(line)[0].length;
    const m = /^([^:\s][^:]*):\s*(.*)$/.exec(line.trim());
    if (!m) {
      problems.push(at(file, `${where}: not "key: value"`));
      return;
    }
    const [, key, val] = m;
    if (indent > 4) {
      problems.push(at(file, `${where}: nesting deeper than three levels`));
    } else if (indent % 2 !== 0) {
      problems.push(at(file, `${where}: indent must be a multiple of two spaces`));
    } else if (indent === 0) {
      sec = null;
      top = null;
      if (!(key in tops)) problems.push(at(file, `${where}: unknown key "${key}"`));
      else if (val) problems.push(at(file, `${where}: "${key}" takes no value`));
      else if (seenTop.has(key)) problems.push(at(file, `${where}: duplicate key "${key}"`));
      else {
        seenTop.add(key);
        top = tops[key];
      }
    } else if (indent === 2) {
      sec = null;
      if (!top) {
        problems.push(at(file, `${where}: "${key}" sits under no known top-level key`));
      } else if (top === 'ahead' && key === 'default') {
        if (!AHEAD_VALUES.includes(val)) problems.push(at(file, `${where}: default "${val}" is not one of ${AHEAD_VALUES.join(', ')}`));
        else if (Object.hasOwn(value.ahead, 'default')) problems.push(at(file, `${where}: duplicate key "default"`));
        else value.ahead.default = val;
      } else if (key === 'streams' || key === 'features') {
        if (val) problems.push(at(file, `${where}: "${key}" takes no value`));
        else if (seenSec.has(`${top}/${key}`)) problems.push(at(file, `${where}: duplicate key "${key}"`));
        else {
          seenSec.add(`${top}/${key}`);
          sec = key;
        }
      } else {
        problems.push(at(file, `${where}: unknown key "${key}"`));
      }
    } else if (!top || !sec) {
      problems.push(at(file, `${where}: "${key}" sits under no streams or features list`));
    } else {
      const okKey = sec === 'streams' ? NAME.test(key) : /^[a-z0-9]+(-[a-z0-9]+)*\/[a-z0-9]+(-[a-z0-9]+)*$/.test(key);
      const okVal = top === 'ahead' ? AHEAD_VALUES.includes(val) : deciders.includes(val);
      if (!okKey) problems.push(at(file, `${where}: "${key}" is not a ${sec === 'streams' ? 'stream name' : '<stream>/<feature> key'}`));
      else if (!okVal) problems.push(at(file, `${where}: value "${val}" is not one of ${(top === 'ahead' ? AHEAD_VALUES : deciders).join(', ')}`));
      else if (Object.hasOwn(value[top][sec], key)) problems.push(at(file, `${where}: duplicate key "${key}"`));
      else value[top][sec][key] = val;
    }
  });
  return { value, problems };
}

export function settingFor(settings, kind, stream, featureKey) {
  const s = settings?.[kind];
  if (!s) return kind === 'ahead' ? 'off' : undefined;
  const fk = `${stream}/${featureKey}`;
  if (Object.hasOwn(s.features ?? {}, fk)) return s.features[fk];
  if (Object.hasOwn(s.streams ?? {}, stream)) return s.streams[stream];
  if (kind === 'ahead') return s.default ?? 'off';
  return undefined;
}
