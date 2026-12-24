// The wording of the two fetch hints. The hand-over scripts carry literal copies of these texts;
// a test holds them equal.
export const CLONE = '<your Wideawake clone>';

// A path as a shell takes it: bare where nothing in it means anything to the shell.
export const quoted = (p) => (/^[A-Za-z0-9_./@+-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`);

// For a version that is not on this machine, or whose Node record is missing or moved.
export const fetchLine = (v) => `fetch it: node ${CLONE}/core/scripts/fetch.mjs ${v} --from ${CLONE}`;

// For a folder that holds a different copy: fetch refuses it until the person removes it.
export const refetchLine = (v) => `remove ~/.wideawake/versions/${v} yourself, then ${fetchLine(v)}`;
