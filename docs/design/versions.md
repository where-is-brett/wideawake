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

- it needs the principal's dated answer to one brief, whose text is fixed (`move-brief.mjs`): the brief on `main` must be exactly what `plan-upgrade` prints for that move, and the answer must be `yes` and land with the move: one that is on `main` already moves nothing (`ruleMove` in `gate.mjs`). No other landing takes that answer, and no other question of the principal's may cover a file the move writes;
- it refuses a move across a major version, either way;
- it copies and hashes the new installed version against its change log entry on the clone's `main`;
- it waits, for a minor or major move, while any piece is between "plan confirmed" and "landed", unless the change log entry says the version is safe mid-piece;
- in one commit it writes the two version lines, the rule page's block and the three hand-over scripts, from the bytes that were hashed, each script at mode 100755 (`move.mjs`);
- before `main` moves it tries the result in a private temporary repository, with the scripts about to land and the new version, which writes the status files the commit holds (`trial.mjs`). The trial does not cover the repository's own hooks and git settings, or the project's own check under the new version;
- it refuses a project whose own `check:` is one of the three scripts.

**A settle** is `land upgrade` to the version `main` already names. It changes no version line and carries whatever of the rule block and the scripts is not that version's. It does not wait for pieces in flight, and it needs `core_hash` on `main`, the change log entry's hash and the running copy's to be one.

The published 0.1.0 has its own `land upgrade`, which moves the version lines and the rule block only, with no trial. After a move from it, a settle brings any script that differs.

**`plan-upgrade`** prints that brief, with the change log entries, the landing's message and the command (`plan-upgrade.mjs`). It takes the steps of `land upgrade` that can be taken before the answer, the trial among them, and writes nothing in the project but git objects. The version `main` pins prints its own questions, since its code compares them; 0.1.0 has no such command, so the new version's copy is run there. It is advice: the landing judges everything again. Its entries come from a clone the sessions can write, so each line of them is printed behind a mark, and the principal compares the hash on the brief with the published page.

A landing always runs the version pinned on `main`. So a piece that started under one version and lands after the project moved is judged by the new rules.

Tests: `core/scripts/test/install.test.mjs` ("install refuses unless three hashes agree"; "install lands only what init writes"), `upgrade.test.mjs` ("across a major, never"; "a minor waits for pieces in flight"), `upgrade-carry.test.mjs` ("the same version settles"), `upgrade-rules.test.mjs`, `upgrade-plan-command.test.mjs`, `upgrade-plan-walk.test.mjs`, `upgrade-check.test.mjs`, `upgrade-trial.test.mjs`, `upgrade-trial-runs.test.mjs`, `upgrade-trial-repos.test.mjs`.

## Two forms of install

| | `user` (built) | `system` (built; no landing moves a project onto it yet) |
|---|---|---|
| Where | `~/.wideawake/versions/<v>/`, written by `fetch` | `/usr/local/lib/wideawake/<v>/`, owned by root, with its install record at `records/<v>` |
| Who installs | Any session can run `fetch` | The principal, at the admin login, with the root-owned installer and the version's hash |
| What the hash proves | That the copy did not drift or half-write. A process running as the sessions' own user could replace the folder and the clone together | That the code run is the code the principal installed. Not that the code is good: see "What the hash does not prove" |
| Upgrades | Every one, patches included, needs the principal's words | Every one needs the principal's words too: no lead may move a project on its own |

The `user` form is a drift check, not a gate, and the design does not lean on it.

## The `system` form

**The installer** (`core/install/wideawake-installer`) is one fixed program. The principal puts it in place once, at the admin login, as `/usr/local/lib/wideawake/installer`, owned by root. From then on it takes each version as data and runs nothing of it as root. It runs through `sudo` and refuses anything it cannot vouch for:
- It re-runs itself under an emptied environment.
- Every level from `/` down to its own file and the records must be owned by root, have no group or other write bit, be not writable by the sessions' account, and carry no access-list entry that allows.
- It refuses a sessions' account that can act as root: one in the `admin` group, or one that `sudo` lets run something.
- It walks every level to the recorded Node, and the sessions' account starts that Node once.
- As the sessions' account it lists the plain files of the fetched version and reads each one. Root writes what comes through the pipe into new files of its own, in a folder only root can open. Only a name under `core/`, or `VERSION`, is taken. So the copy holds nothing but plain files.
- It hashes that copy and compares it with the hash the principal pasted. It never shows the hash it worked out. It asks all its questions before it copies.
- A version may name, in `core/install/installer-format`, the oldest installer that can install it.
- It moves the version folder into place, hashes it there once more, and only then writes the record. A folder without a record is not installed.

Its commands are `adopt`, which puts it in place, `install <version> --node <path>`, `remove <version>` and `check <project folder>`. No version can replace it: another installer comes only by the principal pasting block 1 of another release's guide.

**`check <project folder>`** says whether a project really uses the installed version, from outside the sessions' account. A project's own `scripts/check` runs in that account, whose settings the sessions can write.
- It asks for the sessions' account and passes the same ground and account checks as an install. It takes no lock and writes nothing.
- The sessions' account does every read of the project, each 1 MB at most. It uses Apple's own `git`, found by `xcode-select -p` and walked like Node, with the hand-over's own options.
- It asks that `git` for the top of the repository, in the hand-over's own words, and refuses unless it is the very folder given: `core.worktree` or `core.bare` would send the hand-over scripts elsewhere, or nowhere.
- It takes `main` only as one plain branch, by the hand-over's own rule: a commit under that one name. It refuses, for example, when `main` points at another branch, or when another branch has its name in other capitals. It finds the commit `main` is on once, and reads `wideawake.yaml`, by the hand-over's strict rules, and the three scripts from that commit.
- It refuses, as the hand-over does, when the version's folder or its record is not as an install left it, when the record names the sessions' account as its administrator, or when the recorded Node is gone, can be changed by the sessions' account, or does not start. Like the hand-over it judges that Node for the record's administrator, not for the one who runs `check`.
- It does not look at everything the scripts start. They run `/usr/bin/git`, which keeps a cache that a session can write; `check` runs the real `git` and does not look at that cache.
- It says one line for each difference: `core_from` is not `system`; `main` names another hash than the installed version; the version's record does not name the project; one of `scripts/land`, `check` and `status`, on `main` or in the folder, is not the version's copy at mode 755.
- Its yes names the folder as the principal typed it, since a session writes the project's id. What it says is true at that moment only. It does not compare the rule block: the version's own `check` does that.

Tests: `core/scripts/test/installer-check.test.mjs`.

0.1.0 had no such installer: its `core/install/wideawake-install-version` ran as root from inside the version being installed. For a missing version the hand-over scripts of 0.1.0 print that name, with the hash from `main`; use neither.

**The install record** names, one per line:
- the version and its hash;
- the Node binary the hand-over runs;
- the principal's administrator account;
- one line per project: `project <id> guard_pins <folder|none> hostname <name|none>`. Until the guard ships, the installer writes only `none` for the pins.

The record has three readers, which read the same text the same way: `readInstallRecord` in `core/scripts/lib/install-record.mjs` (its walk is `systemVersion`), the hand-over's shell, by position, and the installer's own `read_record`, by pattern, when it installs a version that is there already, removes one, or checks a project. The installer writes `none` for a new project's guard folder and hostname. A version's other projects keep their lines; its Node and administrator become those of the last run, for all of them.

**The hand-over** reads the record and walks the version's chain, where a link is refused, and the recorded Node's chain, where links are followed as the kernel resolves them:
- Each level of the Node's chain must be owned by root or the administrator, and not be writable by the sessions' account.
- The Node must be a plain executable file outside the project folder.
- A record that names the account running the hand-over as its administrator is refused.

It then hashes the installed tree and runs it in place, with `--disable-sigusr1`, so that a signal does not open Node's inspector. A missing version stops with a line that says so and a line that sends the principal to the system install guide. It names no command, link or hash, since a session can write `main`. The scripts of 0.1.0 still name one (above).

**`land upgrade`** in this form:
- reads the version only through the record and the walk;
- requires the record to name the project;
- checks the installed hash against the change log entry on the source's `main`;
- generates the rule block from the installed root, with the recorded Node, and takes the scripts from that root;
- still needs the principal's `yes` to the printed question.

`init` and `land install` make only the `user` form and say so. `fetch` stays the `user` form's tool.

**What the `system` form does not yet do:**
- **No landing moves a project onto it.** `land upgrade` does not change `core_from`, and every other landing refuses a change to it. A project in the `user` form has no route to `system` through `land` in this version.
- It does not carry the guard or signed answers. The record holds a project's guard pin folder and hostname, but nothing reads them yet. Wiring them in waits for the release that brings `signed_answers` and `guard`.
- The Node binary's shared libraries are not walked, nor the OpenSSL configuration Node reads at start (which can load providers); on a Homebrew machine both sit under the administrator's `/opt/homebrew`.
- There is no lead move: a version the principal installs does not move any project by itself.
- The version's own `check` does not fail on a hand-over script that has fallen behind, or was changed. Where the running copy is the one `main` pins, by version and hash, it names each script on `main` that is missing, is not mode 100755 or holds other bytes than that version's, in one information line with the command that asks for them, and stays green. The installer's `check` (above) counts the same as a difference.

**What the hash does not prove.** It proves that the principal installed the version that was published under that number, not that the version is honest. Sessions write most of the code, and a bad release that the principal approves is installed, though it runs as the sessions' account and not as root. The hash is the one in the version's change log entry at the release's tag, which the principal opens by its full address, with `refs/tags`; `main`, the clone and `~/.wideawake` are writable by the sessions' account, so none of them is used. That holds only if nobody but the repository's owner can make or move a tag, or make a branch, whose name starts with `v`, and no session or workflow holds an administrator's token for the repository. The published repository has three rules on GitHub, read from its public list on 24 December 2026, all active: `branches`, on every branch but `main` and `piece/*`, and `release tags`, on every tag, each of which forbids creating, changing and deleting; and `main`, which forbids deleting `main` and forced pushes to it and asks for a green `check`. Who may bypass them is not shown to an anonymous reader. The hash in block 1 of the guide stands on the same page as the program's address, so it is no second witness: it stops a broken download.

**The first installer is trusted as published.** No earlier program can vouch for it. Whoever publishes it, or controls the publisher's account on GitHub, gets root on every Mac that adopts it. Nor can any program see where a paste came from: a principal who takes the block, the link or the hash from a session is not protected.

The system form is optional and for developers only until a first real install has passed. The principal's steps are in [the system install guide](../guide/system-install.md).

## Releases in the SHA-256 world

Every temporary git folder the core makes uses the repository's own object format. An object id offered in the other format is refused, and a repository with a compatibility format set is refused (`core/scripts/lib/object-format.mjs`). The whole landing suite runs a second time on SHA-256 repositories (`core/scripts/test/sha256-run.test.mjs`, and `sha256-upgrade-run.test.mjs` for the long upgrade files).

## Checked against

`core/scripts/handover/land`, `check`, `status`; `core/install/wideawake-installer`; `core/scripts/lib/install-record.mjs`, `pages.mjs`; `core/scripts/fetch.mjs`; `core/scripts/init.mjs`; `core/scripts/lib/version.mjs`, `own.mjs`, `changelog.mjs`, `land-install.mjs`, `land-upgrade.mjs`, `move.mjs`, `trial.mjs`, `object-format.mjs`, `landing.mjs` (`versionLinesRefusal`); `core/schema/wideawake.schema.json`; `VERSION`; `CHANGELOG.md`. Tests as named above, and `version.test.mjs`, `release.test.mjs`, `sha256.test.mjs`, `installer-text.test.mjs`, `installer-ground.test.mjs`, `installer-accounts.test.mjs`, `installer-source.test.mjs`, `installer-install.test.mjs`, `installer-remove.test.mjs`, `installer-check.test.mjs`.
