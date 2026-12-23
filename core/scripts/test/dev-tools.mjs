// Surroundings for a test that starts git under a made-up home folder. Apple's git looks its real place
// up anew for each unknown home folder, which costs far more than the call itself; told where the
// command line tools are, it looks nothing up.
// Where the folder is missing, or its git is another version, every test must hold as before, only
// slower; no row may depend on which git answers.
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {string} folder
 * @returns {Record<string, string>}
 */
export function devToolsFor(folder) {
  /** @type {Record<string, string>} */
  const found = {};
  if (fs.existsSync(path.join(folder, 'usr', 'bin', 'git'))) found.DEVELOPER_DIR = folder;
  return found;
}

export const DEV_TOOLS = devToolsFor('/Library/Developer/CommandLineTools');
