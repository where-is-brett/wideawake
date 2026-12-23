# Versions and the hash-checked hand-over

## The aim

A project must never run quietly on rules other than those of the version it names, and the scripts that judge a landing must not live where the sessions being judged can edit them. So the method's code is not copied into each project. A project pins one version by its hash, and three short scripts in the project hand over to that version, after checking it.

## What a version is

- A version is the file `VERSION` plus everything under `core/` (`inVersion` in `core/scripts/lib/version.mjs`). The dashboard, the guard and the home base are not inside it, so a fix there forces no project to move.
- `MAJOR.MINOR.PATCH`. A patch changes no rule and no refusal. A minor changes a rule, a page or a gate. A major changes a record format.
- Its hash is one SHA-256 over sorted lines of `<mode> <sha256 of the file> <path>`, with the owner-execute bit alone deciding the mode. Links and submodules are refused, and so is any file name outside a plain character set (`listText`, `hashEntries`).
- `CHANGELOG.md` holds one entry per version, with exactly one `Hash:` line (`core/scripts/lib/changelog.mjs`). A release is the tag `v<version>`.

## The project file

`wideawake.yaml` at the project root names the version and its hash:

```yaml
wideawake: 0.1.0
core_hash: sha256:<64 hex>
core_from: user
project: tea-stand
principal:
  name: Marlo
  words_trailer: Principal-words
```

The schema is `core/schema/wideawake.schema.json`. The whole file is protected, and the three version lines change only by `land upgrade` (`versionLinesRefusal` in `landing.mjs`).

## The hand-over

```mermaid
flowchart TD
  A["scripts/land (shell, in the project)"] --> B["read wideawake.yaml from refs/heads/main<br/>git by full path, no config, empty env"]
  B --> C{"core_from"}
  C -->|system| S["read the install record for &lt;v&gt;<br/>under /usr/local/lib/wideawake"]
  S --> T["walk every folder from / down, the version tree,<br/>and the recorded Node's chain"]
  T -->|a link, a writable level, an allow entry,<br/>a wrong owner| Z["refuse, naming the path"]
  T --> U["hash the installed tree"]
  U -->|differs from core_hash or the record| Y
  U -->|equal| V["run it in place with the recorded Node,<br/>PATH=/usr/bin:/bin, HOME, TMPDIR only"]
  C -->|user| D["copy ~/.wideawake/versions/&lt;v&gt;<br/>to a private temporary folder"]
  D --> E["hash the copy with /sbin/sha256"]
  E -->|differs from core_hash| Y["refuse, naming both hashes"]
  E -->|equal| F["run the copy with Node from env -i,<br/>PATH=/usr/bin:/bin, HOME, TMPDIR only"]
```

`core/scripts/handover/land` (with `check` and `status`, the same text but one line):

- runs itself again under an emptied environment, with only `HOME` and `TMPDIR` carried over, when the one it was given holds a name outside a short fixed list; if its own marker is already set, it refuses instead;
- reads the version lines from `main`, never from the working tree or the branch;
- runs every program by full path, with `PATH` fixed first, and git with no system or user configuration, no replace objects and no lazy fetch;
- copies the installed folder to a fresh private folder and hashes and runs that copy, so nothing can change between the check and the run;
- refuses links, special files and file names the hash does not take;
- starts the Node binary recorded by `fetch`, with an emptied environment. The record must be a plain file owned by the account; the Node it names must be a plain executable file, not a link.

If the version is not installed it stops with one line and the command to fetch it. It never falls back to another version.

Tests: `core/scripts/test/handover.test.mjs` ("main is read, not the working tree or the branch"; "a hash that differs names both"; "a changed byte, an added file, a removed file, or an owner-execute bit in the installed copy each refuse").

## Fetch

`node core/scripts/fetch.mjs <version> --from <clone>` reads the tag `v<version>` from a local clone, checks the tag's `VERSION`, hashes the tree, and unpacks it into `~/.wideawake/versions/<version>/` through a partial folder. It refuses to overwrite a different copy, and refuses a tag that holds a link (`core/scripts/fetch.mjs`). It records which Node ran it.

Tests: `core/scripts/test/fetch.test.mjs` ("fetch reads the tag, not the working tree or a later commit"; "a folder that differs is refused and left as it was").

## Install and upgrade

**`land install`** is the one landing where the branch vouches for itself, since `main` has no hand-over scripts yet. It runs from the installed version's own folder and checks that three hashes agree: the installed folder's, the branch's `core_hash`, and the hash in that version's change log entry in the clone named by `--from`. It lands only the files `init` writes, byte for byte, and refuses anything under `.claude/` or `.git`, and any `.mcp.json` (`core/scripts/lib/land-install.mjs`). Before the principal gives their words, they are read the whole project file.

**`land upgrade <version>`** is the only way the version lines move (`land-upgrade.mjs`):

- it needs the principal's dated words in the message;
- it refuses a move across a major version, either way;
- it copies and hashes the new installed version against its change log entry on the clone's `main`;
- it waits, for a minor or major move, while any piece is between "plan confirmed" and "landed", unless the change log entry says the version is safe mid-piece;
- in one commit it writes the two version lines, the rule page's block and the three hand-over scripts, from the bytes that were hashed, each script at mode 100755 (`move.mjs`);
- before `main` moves it tries the result in a private temporary repository, with the scripts about to land and the new version, which writes the status files the commit holds (`trial.mjs`). The trial does not cover the repository's own hooks and git settings, or the project's own check under the new version;
- it refuses a project whose own `check:` is one of the three scripts.

**A settle** is `land upgrade` to the version `main` already names. It changes no version line and carries whatever of the rule block and the scripts is not that version's. It does not wait for pieces in flight, and it needs `core_hash` on `main`, the change log entry's hash and the running copy's to be one.

The published 0.1.0 has its own `land upgrade`, which moves the version lines and the rule block only, with no trial. After a move from it, a settle brings any script that differs.

A landing always runs the version pinned on `main`. So a piece that started under one version and lands after the project moved is judged by the new rules.

Tests: `core/scripts/test/install.test.mjs` ("install refuses unless three hashes agree"; "install lands only what init writes"), `upgrade.test.mjs` ("across a major, never"; "a minor waits for pieces in flight"), `upgrade-carry.test.mjs` ("the same version settles"), `upgrade-trial.test.mjs`, `upgrade-trial-runs.test.mjs`, `upgrade-trial-repos.test.mjs`.

## Two forms of install

| | `user` (built) | `system` (built; no landing moves a project onto it yet) |
|---|---|---|
| Where | `~/.wideawake/versions/<v>/`, written by `fetch` | `/usr/local/lib/wideawake/<v>/`, owned by root, with its install record at `records/<v>` |
| Who installs | Any session can run `fetch` | The principal, at the admin login, with `core/install/wideawake-install-version` and the version's hash |
| What the hash proves | That the copy did not drift or half-write. A process running as the sessions' own user could replace the folder and the clone together | That the code run is the code the principal installed. Not that the code is good: see "What the hash does not prove" |
| Upgrades | Every one, patches included, needs the principal's words | Every one needs the principal's words too: no lead may move a project on its own |

The `user` form is a drift check, not a gate, and the design does not lean on it.

## The `system` form

**The installer** (`core/install/wideawake-install-version`) runs as root through `sudo` and refuses anything it cannot vouch for:
- It re-runs itself under an emptied environment.
- It walks every level from `/` down: each must be owned by root, have no group or other write bit, be not writable by the sessions' account, and carry no access-list entry that allows.
- It refuses a version whose `.mjs` files import by a path outside the version's own folder, by `require(`, `createRequire` or a computed `import(` (test files under `core/scripts/test/` are not read; nothing installed runs them). This is a lint, not a boundary: it does not see a worker, a spawned process, `vm` or a file that is not `.mjs`.
- It copies the version through a partial folder, checks the copy's hash, and only then writes the record.
- Its read-only pass, `--print`, shows the hash and, for each project already installed, the paths changed since that project's version.

**The install record** names, one per line:
- the version and its hash;
- the Node binary the hand-over runs;
- the principal's administrator account;
- one line per project: `project <id> guard_pins <folder|none> hostname <name|none>`. Until the guard ships, the installer writes only `none` for the pins.

The record has three readers, which read the same text the same way: `readInstallRecord` in `core/scripts/lib/install-record.mjs` (its walk is `systemVersion`), the hand-over's shell, by position, and the installer's own `read_record`, when a re-run carries over the other projects' lines.

**The hand-over** reads the record and walks the version's chain, where a link is refused, and the recorded Node's chain, where links are followed as the kernel resolves them:
- Each level of the Node's chain must be owned by root or the administrator, and not be writable by the sessions' account.
- The Node must be a plain executable file outside the project folder.
- A record that names the account running the hand-over as its administrator is refused.

It then hashes the installed tree and runs it in place, with `--disable-sigusr1`, so that a signal does not open Node's inspector. A missing version stops with one line and the install command.

**`land upgrade`** in this form:
- reads the version only through the record and the walk;
- requires the record to name the project;
- checks the installed hash against the change log entry on the source's `main`;
- generates the rule block from the installed root, with the recorded Node, and takes the scripts from that root;
- still needs the principal's dated words.

`init` and `land install` make only the `user` form and say so. `fetch` stays the `user` form's tool.

**What the `system` form does not yet do:**
- **No landing moves a project onto it.** `land upgrade` does not change `core_from`, and every other landing refuses a change to it. A project in the `user` form has no route to `system` through `land` in this version.
- It does not carry the guard or signed answers. The record holds a project's guard pin folder and hostname, but nothing reads them yet. Wiring them in waits for the release that brings `signed_answers` and `guard`.
- The Node binary's shared libraries are not walked, nor the OpenSSL configuration Node reads at start (which can load providers); on a Homebrew machine both sit under the administrator's `/opt/homebrew`.
- There is no lead move: a version the principal installs does not move any project by itself.
- `check` does not compare the project's hand-over scripts on `main` with the installed version's copies. A script that has fallen behind, or was changed, goes unreported by `check` until a `land upgrade` carries the version's copy again.

**What the hash does not prove.** The installer that runs as root is the one inside the version being installed, and the version's hash is the one its change log entry names. Both are written by sessions: `main`, the clone and `~/.wideawake` are writable by the sessions' account. The install guide therefore has the principal read the hash and the installer at the published release's tag, never at `main`, and its block compares that installer with the copy root runs. That shows that what runs is what was read, not that it is honest. So the hash proves the principal installed the version the change log names, not that the version is honest. A hostile version would run its own installer as root during the install. Until the installer is a fixed, root-owned tool the principal adopts in their own words, and the hash comes from somewhere the sessions cannot write, the install is only as safe as the principal's review of that version's installer.

The principal's steps for the install are in [the system install guide](../guide/system-install.md).

## Releases in the SHA-256 world

Every temporary git folder the core makes uses the repository's own object format. An object id offered in the other format is refused, and a repository with a compatibility format set is refused (`core/scripts/lib/object-format.mjs`). The whole landing suite runs a second time on SHA-256 repositories (`core/scripts/test/sha256-run.test.mjs`, and `sha256-upgrade-run.test.mjs` for the long upgrade files).

## Checked against

`core/scripts/handover/land`, `check`, `status`; `core/install/wideawake-install-version`; `core/scripts/lib/install-record.mjs`, `pages.mjs`; `core/scripts/fetch.mjs`; `core/scripts/init.mjs`; `core/scripts/lib/version.mjs`, `own.mjs`, `changelog.mjs`, `land-install.mjs`, `land-upgrade.mjs`, `move.mjs`, `trial.mjs`, `object-format.mjs`, `landing.mjs` (`versionLinesRefusal`); `core/schema/wideawake.schema.json`; `VERSION`; `CHANGELOG.md`. Tests as named above, and `version.test.mjs`, `release.test.mjs`, `sha256.test.mjs`.
