# The landing gate

## One way onto main

Every change reaches a project's `main` through `scripts/land`. Sessions do not push, merge by hand or commit to `main`. The lead runs `land`; the owner's branch waits for it.

`land` is the gate, not a helper. Rules a session might talk itself out of are checked here, against `main`, by a script that reads only what is committed. It never reads what a session says.

Three properties hold for every form but `install`, which is run bare and vouches for the branch itself (see [versions.md](versions.md)):

- **It reads `main`, not the branch, for the rules.** The project file, the protected set and the records it judges by come from `main` (`gate.mjs`: "Every rule that reads main takes main's project file from `before`, never the branch's own").
- **When a case is unclear, it refuses.** A refusal is one line starting `land: refused:`, exit 1. The repository is left as it was and the lock is released (`core/scripts/land.mjs`, header).
- **The environment is narrowed.** The core's git calls run without any `GIT_*` variable, with the file monitor off, and without the user's or the system's git configuration (`cleanEnv` in `core/scripts/lib/tree.mjs`). They carry over only a few values from it: the identity, the excludes file, `safe.directory` and line endings. The project's check runs with the user's configuration, as a person would run it (`runEnv`). The landing's git calls from the merge on run under the landing's own environment (`landingEnv`), which turns off what the repository's configuration names a program for: merge drivers, configured hooks, commit signing, signature checks, automatic maintenance, submodule recursion and `branch.main.mergeOptions`. The clean-tree check at the start is not under it, and still runs the filters that `main`'s attributes name. The hooks folder still runs and is guarded by `requireHooks`. The repository's configuration, `branch.*` aside, is compared before and after each check and the commit, and any change is refused. The hand-over starts Node with an emptied environment, and refuses a recorded Node inside the project folder (see [versions.md](versions.md)).

## The forms

| Form | Lands | Main checks |
|---|---|---|
| `land prd <stream>` | A stream's PRD, from `stream/<stream>` | The branch changes only that PRD |
| `land design <piece>` | A design doc and its row, from `piece/<piece>` | The row is `next` on `main`, or new on the branch; the doc is new and under the specs folder; scope is agreed; a `Decides: <principal>` row has an answered turn. The row is stamped `agreed` with the day and commit |
| `land piece <piece>` | A finished piece | The row is `agreed`; the design doc is on `main`; no turn waits; the branch ends in `Rulings: <piece>`; the brief is open. The row is stamped `landed` and the brief closed |
| `land pages` | The lead's own records: the top page, briefs, PRDs of streams with no live owner, the project file | Each path is a page `pages` may change; no stream page another branch owns |
| `land outside <name>` | Paths the project file lists under `outside` (code the method does not gate) | Every path is under `outside`; none is protected or a records folder; a landing never mixes the two |
| `land install` | The first landing, run from the installed version | See [versions.md](versions.md) |
| `land upgrade <version>` | A move to another version: the version lines, the rule block and the three scripts. To the pinned version, a settle | See [versions.md](versions.md) |

Source: `core/scripts/lib/land-forms.mjs`, `land-outside.mjs`, `land-install.mjs`, `land-upgrade.mjs`.

## What a landing does, in order

```mermaid
sequenceDiagram
  participant L as land
  participant G as git (clean env)
  participant C as project check
  L->>G: take the lock (land.lock in the git dir)
  L->>G: read object format, eol settings; refuse attributes from outside the tree
  L->>G: require a checkout of main, clean
  L->>L: load main's project file; refuse an unreadable one
  L->>G: snapshot refs and git hooks
  L->>G: merge the branch, read the result as a tree first
  L->>L: run the rules on main's tree and the merged tree
  L->>G: write status files; stage; index must equal the ruled tree
  L->>C: run the project's check on the merged checkout (prd, piece, outside, upgrade)
  L->>G: the checkout, refs and hooks must be unchanged by the check
  L->>G: main must not have moved; commit; HEAD must be the ruled tree
```

If any step refuses, an undo puts the checkout, the index and `main` back as they were.

`land upgrade` merges no branch and adds a step. Before anything is written, it tries the tree about to land in a private temporary repository: the new version writes the status files there, and must read the project and answer through the three scripts. The trial takes about half a minute, so afterwards `main`, the refs, the hooks, the repository's configuration and the lead's edits are judged again, before the undo is armed. The scripts are written beside the old ones and renamed over them, never written into, because the shell running `scripts/land` is still reading it; the undo does the same, and names a script it cannot put back. The trial does not cover the repository's own hooks and git settings, or the project's own check under the new version.

## The rules

Every merge form runs all of them, from `runRules` in `core/scripts/lib/landing.mjs`:

| Rule | Refuses | Why |
|---|---|---|
| Main loads | A `main` whose project file does not read | Nothing can be judged without it |
| Version lines | A change to `wideawake`, `core_hash` or `core_from` outside `land upgrade` | The version moves by one form only |
| Records' place | A change to `records.root`, `top_page`, `specs` or `plans` (`recordsMoveRefusal`; it runs after Hooks) | The rules read the records where `main` puts them, so a moved copy would land unread. The place is chosen at install |
| Time zone | A `time_zone` this runtime does not know (`requireZone`); `land install` asks it too. While `main` holds such a zone, only `land pages` runs, for the correction, judged in the new zone, or for changes to briefs alone, so that its question can be asked | The dates are read in that zone |
| Worktrees | Any tracked path under `.claude/worktrees/` | That folder holds working copies, where a later session would read settings |
| Hooks | A hook command no cover line in the project file names; a link into a protected path; an unlisted submodule | What runs in a session must be visible and approved (see [protected-set.md](protected-set.md)) |
| A move's answer | In `land upgrade`: a brief that is not the fixed text for this move, an answer that is not `yes` or stood on `main` before, two moves' answers, or another question that covers a path of the move. Elsewhere: a trailer that names a move's question, unless a `land pages` changes nothing but briefs (`ruleMove`) | A yes to a move is good for that move and nothing else |
| Protected | A protected path changed with no covering words, or one no answered turn on `main` names | The principal decides what is protected |
| Rule block | A rule page whose generated block differs from what the pinned version makes | The shared rules are not edited by hand |
| Trail | A spec on `main` changed; a closed brief changed; an open turn's text changed; a frozen record changed without an `Unfreeze:` line; paths that differ only in case; a new question whose `Asked` is no real date; an unanswered new question of the principal's not dated the landing day (with no `time_zone` set, any date that is today somewhere on Earth); the text above the turns of an open `plan` or `scope` brief, once a question of the principal's stands in it; new text before a brief's first turn | The record of what was agreed and asked stays as it was |
| Words | A record change that needs the principal's words with no trailer covering it; a trailer that covers nothing, is dated after the landing day, or has an invisible character in its words; an answer or a scope dated before the one it replaces | Every answer, scope line and decision of theirs is quoted and dated in the landing that uses it, and words that stand on `main`, whatever their case or punctuation, do not cover a new scope, `Live:` line, line of theirs, `Decides` or top page (an old answer can still cover a protected path: see [the threat model](threat-model.md)) |
| Shown | A new HTML comment in a record; a value of the principal's newly inside a code fence of the top page or a stream's page (`ruleShown`) | A page must not show a decision the records do not hold, or hide one they do |
| One writer | A branch that changes another stream's records; a row set to `agreed` or `landed` by hand; a kept row deleted. The rows are read from the branch's merge base to the branch, and again from `main` to the merged tree | Status is written by `land`, not claimed |
| Outside | An `outside` path in a gated landing, or a gated path in `land outside` | A prototype never rides in on a piece, or the other way round |
| Sound | Records that do not parse or contradict each other | `status` must be able to read `main` |

Two more checks surround the rules:

- **Attribution.** A landing message holding `Co-Authored-By` or `Generated with` is refused (`requireNoAttribution`), and so is a branch that comes in as a merge and holds a commit with one (`requireBranchUnattributed`). Test: `core/scripts/test/land.test.mjs`, "no landing message carries Co-Authored or Generated".
- **The check did not change what is committed.** After the project's check runs, the tracked files on disk must still equal the tree the rules read. The comparison reads them in a fresh temporary git folder that borrows only the object store, so the repository's own configuration and filter drivers are not used. Files with a `filter` attribute are compared by their bytes before and after instead. Files hidden from git by `skip-worktree` or `assume-unchanged` are refused (`requireCheckoutIsIndex`, `requireCheckUnchanged`, `requireNothingHidden`).

## The project's own check

The project file may name a `check:` command. The `prd`, `piece`, `outside` and `upgrade` forms run it on the merged checkout; `design` and `pages` do not, though `pages` may change the project file. In an `upgrade` the check runs while the old version is still pinned, so it must not run `scripts/status --check`: where the two versions write different status files, that fails and the move is refused. The check's folder is protected, so a change to anything beside the check needs the principal's words. That is why a check is best kept in a small folder of its own. If the branch changes that folder, `main`'s own copy of the check runs first, from a new temporary folder, then the branch's check. In an `upgrade`, a move or a settle, one kind of change does not count: `scripts/land`, `scripts/check` or `scripts/status`, under exactly that path and not itself the check, which the landing tree holds as a runnable plain file with the bytes of a runnable `core/scripts/handover/<name>` in the version the landing moves to, held to the hash in that version's change log entry. The copy is sealed: every entry's inode, ctime, mode, size and content is recorded, the files are checked against `main`'s tree, and the record is read again after the run. Any difference refuses: "main's own copy of the check changed while it ran". The tracked files in the checkout's check folder are sealed the same way across every run: "the check's folder changed while the check ran". A check should write its scratch files elsewhere, for example in `$TMPDIR`. The seals do not catch everything: see [threat-model.md](threat-model.md) for the limits (`runProjectCheck`, `seal.mjs`). A check that is a link, not executable, or cannot start is refused, never counted as passed. With no `check:` set, the landing says in its output and its message that nothing of the code was checked (`NO_CHECK_LINE`).

## What the gate does not do

It does not judge the code. Review does that. The gate makes sure the steps around the code happened in order, under the right words, and that the rules it judges by were not changed by the branch being judged. See [threat-model.md](threat-model.md) for what it cannot stop.

## Checked against

`core/scripts/land.mjs`; `core/scripts/lib/landing.mjs` (`runRules`, `finishMerge`, `runProjectCheck`, `requireCheckoutIsIndex`, `acquireLock`, `requireNoAttribution`); `core/scripts/lib/gate.mjs`; `core/scripts/lib/land-forms.mjs`; `core/scripts/lib/land-upgrade.mjs`, `move.mjs`, `trial.mjs`; `core/scripts/lib/attrs.mjs`; `core/scripts/lib/hooks-path.mjs`; `core/scripts/lib/object-format.mjs`. Tests: `core/scripts/test/land-refusals.test.mjs`, `land.test.mjs`, `gate.test.mjs`, `outside.test.mjs`, `attrs-land-filters.test.mjs` (filtered files), `hooks-path.test.mjs` ("a hook changed during the landing"), `sha256-run.test.mjs` and `sha256-upgrade-run.test.mjs` (the landing suite run again on SHA-256 repositories).
