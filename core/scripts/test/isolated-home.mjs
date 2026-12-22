// Preloaded with `node --import` before the core's tests: HOME is a fresh empty folder, so no
// real ~/.gitconfig, XDG git config or attributes file is read by any test. The folder is made once
// by the process that starts the run and goes in WIDEAWAKE_TEST_HOME, which the test files and any child
// node process inherit, so they all share it; only that first process removes it, at its exit or when
// it is ended by SIGINT or SIGTERM. An inherited value is taken only when it names an existing folder
// called wideawake-home-* directly under the real temporary folder; anything else is ignored and a new
// folder is made.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY = 'WIDEAWAKE_TEST_HOME';
const tmp = fs.realpathSync(os.tmpdir());
const usable = (p) => {
  if (typeof p !== 'string' || p === '' || !path.isAbsolute(p)) return false;
  try {
    const real = fs.realpathSync(p); // the folder's own name and parent, after links
    return fs.statSync(real).isDirectory() && path.dirname(real) === tmp && /^wideawake-home-/.test(path.basename(real));
  } catch {
    return false;
  }
};
let home = process.env[KEY];
if (!usable(home)) {
  home = fs.mkdtempSync(path.join(tmp, 'wideawake-home-'));
  process.env[KEY] = home;
  const made = home;
  const remove = () => fs.rmSync(made, { recursive: true, force: true });
  process.on('exit', remove);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(sig, () => {
      remove();
      process.exit(code);
    });
  }
}
process.env.HOME = home;
delete process.env.XDG_CONFIG_HOME;
