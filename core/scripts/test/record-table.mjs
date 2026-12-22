// One table of install-record texts, valid and invalid, that every reader of the record must read the
// same way: readInstallRecord, the hand-over's shell reading and the installer's own read_record. Each
// text is built from the values its reader runs with (the version, the installed hash, a Node and an
// admin uid), so a valid text is one a reader goes on to use. Every text holds a line for alpha-one,
// the project the hand-over's rows ask for, but the one about having no project line at all.
// Invisible and non-ASCII characters are made with String.fromCharCode, never typed raw.
const NUL = String.fromCharCode(0);
const TAB = String.fromCharCode(9);
const CR = String.fromCharCode(13);
const DEL = String.fromCharCode(0x7f);
const E_ACUTE = String.fromCharCode(0xe9);

export function recordTable({ version, hash, node, admin }) {
  const hdr = ['wideawake-install 1', `version ${version}`, `hash ${hash}`, `node ${node}`, `admin ${admin}`];
  const A = 'project alpha-one guard_pins /made/up/pins hostname dash.example.test';
  const B = 'project beta guard_pins none hostname none';
  const text = (ls) => `${ls.join('\n')}\n`;
  const at = (i, line) => hdr.map((l, j) => (j === i ? line : l));
  const head = (i, line, ...projects) => text([...at(i, line), ...(projects.length ? projects : [A, B])]);
  const proj = (...projects) => text([...hdr, ...projects]);
  const pins = (p) => proj(`project alpha-one guard_pins ${p} hostname none`, B);
  const host = (h) => proj(`project alpha-one guard_pins none hostname ${h}`, B);
  const nodeAt = (p) => head(3, `node ${p}`);
  const adminAt = (a) => head(4, `admin ${a}`);
  const hex = hash.slice('sha256:'.length);
  const valid = [
    ['the two-project sample', proj(A, B)],
    ['one project line', proj(A)],
    ['guard_pins and hostname both none', proj('project alpha-one guard_pins none hostname none')],
    ['an underscore, a colon, an at sign and a plus in guard_pins', pins('/made/up/p_i:n@s+x')],
    ['an underscore, a colon, an at sign and a plus in node', nodeAt('/made/up/n_o:d@e+x')],
    ['an id of 20 characters', proj(A, `project ${'z'.repeat(20)} guard_pins none hostname none`)],
    ['an id that starts with a hyphen', proj('project -x guard_pins none hostname none', A)],
    ['an id of digits only', proj('project 0 guard_pins none hostname none', A)],
    ['ids that differ after a hyphen, in byte order', proj(A, 'project alpha-two guard_pins none hostname none')],
    ['a hyphen id before a digit id before a letter id, in byte order', proj('project - guard_pins none hostname none', 'project 9 guard_pins none hostname none', A)],
    ['admin 1', adminAt('1')],
    ['admin 2147483647', adminAt('2147483647')],
    ['a hostname of one label', host('localhost')],
    ['a hostname with digits and inner hyphens', host('a-1.b2--c.example.test')],
    ['a hostname label of one character', host('a.b.c')],
  ];
  const invalid = [
    ['an empty text', ''],
    ['a first line of another format', head(0, 'wideawake-install 2')],
    ['a first line with a trailing word', head(0, 'wideawake-install 1 x')],
    ['a first line with a leading space', head(0, ' wideawake-install 1')],
    ['a version that is not x.y.z', head(1, 'version 0.1')],
    ['a version with a trailing dot', head(1, `version ${version}.`)],
    ['a hash of 63 hex digits', head(2, `hash sha256:${hex.slice(0, 63)}`)],
    ['a hash of 65 hex digits', head(2, `hash ${hash}0`)],
    ['a hash in capitals', head(2, `hash sha256:${hex.toUpperCase()}`)],
    ['a hash without sha256:', head(2, `hash ${hex}`)],
    ['a hash written SHA256:', head(2, `hash SHA256:${hex}`)],
    ['a relative node', nodeAt('made/up/node')],
    ['a node with an empty component', nodeAt('/made//up/node')],
    ['a node with a . component', nodeAt('/made/./up/node')],
    ['a node with a .. component', nodeAt('/made/../up/node')],
    ['a node ending in a slash', nodeAt('/made/up/node/')],
    ['a node of / alone', nodeAt('/')],
    ['a node with a % sign', nodeAt('/made/up/no%de')],
    ['a node with a tilde', nodeAt('/made/up/no~de')],
    ['admin 0', adminAt('0')],
    ['admin with a leading zero', adminAt('0501')],
    ['admin 2147483648', adminAt('2147483648')],
    ['admin of eleven digits', adminAt('12345678901')],
    ['admin negative', adminAt('-1')],
    ['admin not a number', adminAt('root')],
    ['version and hash swapped', text([hdr[0], hdr[2], hdr[1], hdr[3], hdr[4], A, B])],
    ['the node line twice', text([...hdr.slice(0, 4), hdr[3], hdr[4], A, B])],
    ['the admin line missing', text([...hdr.slice(0, 4), A, B])],
    ['the header alone, no project line', text(hdr)],
    ['a project line of five fields', proj('project alpha-one guard_pins none hostname', B)],
    ['a project line of seven fields', proj(`${A} extra`, B)],
    ['a project line with its keys swapped', proj('project alpha-one hostname none guard_pins none', B)],
    ['a project line with another first word', proj(A, 'projects beta guard_pins none hostname none')],
    ['an id in capitals', proj(A, 'project Beta guard_pins none hostname none')],
    ['an id with an underscore', proj(A, 'project beta_two guard_pins none hostname none')],
    ['an id of 21 characters', proj(A, `project ${'z'.repeat(21)} guard_pins none hostname none`)],
    ['ids not in sorted order', proj(B, A)],
    ['an id repeated', proj(A, B, B)],
    ['a relative guard_pins', pins('made/up/pins')],
    ['a guard_pins with an empty component', pins('/made//pins')],
    ['a guard_pins with a . component', pins('/made/./pins')],
    ['a guard_pins with a .. component', pins('/made/../pins')],
    ['a guard_pins ending in a slash', pins('/made/up/')],
    ['a guard_pins of / alone', pins('/')],
    ['a guard_pins with a % sign', pins('/made/up/pi%ns')],
    ['a hostname with an underscore', host('dash_one.example.test')],
    ['a hostname in capitals', host('Dash.example.test')],
    ['a hostname with two dots in a row', host('a..b')],
    ['a hostname ending in a dot', host('a.')],
    ['a hostname starting with a dot', host('.a')],
    ['a hostname starting with a hyphen', host('-a.b')],
    ['a hostname label ending in a hyphen', host('a-.b')],
    ['a hostname with a slash', host('a/b')],
    ['a hostname with an exclamation mark', host('a!b')],
    ['an empty line among the project lines', text([...hdr, A, '', B])],
    ['an empty line at the start', `\n${proj(A, B)}`],
    ['two new lines at the end', `${proj(A, B)}\n`],
    ['no new line at the end', proj(A, B).slice(0, -1)],
    ['a double space', proj(A.replace(' guard_pins', '  guard_pins'), B)],
    ['a trailing space', proj(`${A} `, B)],
    ['a leading space on a project line', proj(` ${A}`, B)],
    ['a tab', proj(A.replace(' guard_pins', `${TAB}guard_pins`), B)],
    ['a CR at the end of a line', proj(`${A}${CR}`, B)],
    ['a NUL byte', proj(A, B.replace('beta', `be${NUL}ta`))],
    ['a NUL byte at the end of a line', proj(`${A}${NUL}`, B)],
    ['the DEL byte', pins(`/made/up${DEL}`)],
    ['a byte above 0x7E', pins(`/made/${E_ACUTE}`)],
  ];
  return [...valid.map(([name, t]) => ({ name, text: t, valid: true })), ...invalid.map(([name, t]) => ({ name, text: t, valid: false }))];
}
