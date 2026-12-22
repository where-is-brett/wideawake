# The protected set

## Why it exists

Some files decide what the rules are: the project file, the landing scripts, the check, the settings that tell an agent session what it may run. If a session could change them in an ordinary piece, every other rule would be one commit away from gone. So these files form the protected set. A change to any of them lands only with the principal's dated words, and those words must name each path they let in.

## What is in it

Three layers. The first is outside the project entirely.

1. **The core itself.** It is not in the project at all. It is read from an installed, hash-checked version (see [versions.md](versions.md)), so no landing in the project can change it.
2. **Fixed in every project** (`FIXED_PROTECTED` and `protectedMatcher` in `core/scripts/lib/protected.mjs`):
   - `wideawake.yaml`, the project file;
   - `scripts/land`, `scripts/check`, `scripts/status`, the hand-over scripts;
   - the file the project names as its `check:`;
   - the generated block of the rule page (`CLAUDE.md`);
   - every path under a folder named `.claude` at any depth, except the root's `.claude/worktrees/`;
   - every file named `.mcp.json` at any depth;
   - each folder listed under `git_hooks:`, and each file or folder listed under `hook_scripts:`;
   - each submodule listed under `submodules:`, with `.gitmodules`.
3. **The project's own:** paths under `protected:` and patterns under `protected_patterns:` in the project file.

Every comparison is made on the path's NFKC form, lower-cased, so another spelling or case of a protected path is the same path (`norm`). A glob in a `protected:` entry is cut back to the folder before it, which can only widen what is protected. `protected_patterns:` is matched exactly, and brackets and braces are refused when the file loads.

The landing reads the set from `main` and from the tree being landed, and protects the union. So a branch that adds a path to the list must name that path too (`protectedUnion` in `gate.mjs`).

## The words must name it

A protected change is let through only when both hold (`ruleProtected` in `gate.mjs`; `protectedCovered` and `namingCover` in `words.mjs`):

1. The landing message carries a words trailer for a turn of the principal's, answered in a brief that this landing closes.
2. That turn, as it stands on `main` before the landing, has a `Protected:` field naming the path, or a folder above it.

The field is part of the turn's identity, so it cannot be edited after the principal saw it (`ruleTrail`). Some paths must be named file by file, and no folder entry covers them: the project file, the hand-over scripts, the check, every settings file, every `.mcp.json`, every skill, agent or command definition, and every hook script listed as a file; a script under a listed folder is covered by the folder (`fileByFile` in `protected.mjs`). Naming `.claude/` for a new skill therefore does not let in a change to `.claude/settings.json`.

Each entry must match something the landing changes; an entry that matches nothing is refused. The landing commit's message lists every protected path it lands, each with the turn that named it (`withProtectedNote` in `landing.mjs`).

Tests: `core/scripts/test/words-name.test.mjs` ("one trailer naming a, landing a and b, is refused naming b"; ".claude/ does not cover .claude/settings.json, whatever else it covers"; "a turn naming a path not changed is refused"), `protected-02.test.mjs`, `protected-land.test.mjs`, `words-name-message.test.mjs`.

## Hooks: what a session runs

An agent session runs commands from configuration it reads at start: hooks in `.claude/settings.json`, helper keys, MCP server commands in `.mcp.json`, the front matter of skills and agents, and git hooks. A branch could change what runs without changing any line of code a reviewer reads. So the landing reads every such declaration on both trees (`core/scripts/lib/hook-decls.mjs`, `hook-tree.mjs`):

- A hook command passes with no further step only if it is `true` or `:`, alone or followed by plain words: letters, digits, spaces and `. / - _ : , = + @ %` (`passesBare`). A hook that prints anything needs a cover line, because what it prints reaches the session. Every `env` entry needs a cover line too.
- Every other command must match a `hook_scripts_cover:` line in the project file exactly, by file and text. The paths it runs are listed under `hook_scripts:` and so become protected. Anything else refuses every landing until the principal adds the line, which is itself a protected change.
- Every `env` entry needs a cover line with its exact name and the sha256 of its value (`value_sha256:`); `check` prints the line to add and never the value. An `env` value that is not a string refuses, and no cover line passes it.
- Each top-level settings key is either known to run something, known to run nothing, or unknown. An unknown key refuses every landing until the project lists it as inert. A key added to the harness later is therefore judged by the principal, not passed by default.
- A link that points into a protected path, or a change to a protected path's attributes (`eol`, `filter` and the like), counts as a change to that path.
- A `core.hooksPath` inside the repository that no `git_hooks:` entry covers refuses every landing (`hooks-path.mjs`). A git hook that changes during a landing refuses it (`hookSnapshot`, `requireHooks` in `landing.mjs`).

Tests: `core/scripts/test/hook-land.test.mjs` ("a branch that changes a hook to tools/new.sh and adds the script is refused by the cover line"), `hook-decls.test.mjs`, `hook-keys.test.mjs`, `hooks-path.test.mjs`, `hooks-fixwave.test.mjs`.

## The limits of the hook rule

The rule is deliberately narrow. There is no attempt to follow what a listed script does once it runs. A script under `hook_scripts:` that loads files outside its listed paths, or builds a path at run time, is not seen. Listing it is a statement by the principal that they accept what it runs. The cover line names the command exactly, so changing the command needs a new line.

## Session hooks are a courtesy, not the gate

A harness hook that refuses an edit to a protected path during a session would tell an owner early. That hook is designed and not built. It would not be relied on either way: an edit hook does not see a file changed by a shell command, and a session can commit without writing the file at all. The landing is the gate. The machine's settings deny sessions, by pattern, pushes, some deploy commands, some moves of `main` by name and reads of some secrets files (`core/templates/claude/settings-deny.json`), but not a commit straight to `main` or another spelling of those commands; those settings are the principal's to install.

## Checked against

`core/scripts/lib/protected.mjs` (`FIXED_PROTECTED`, `protectedMatcher`, `protectedEntries`, `fileByFile`, `norm`, `patternMatches`); `core/scripts/lib/gate.mjs` (`ruleProtected`, `ruleWorktrees`); `core/scripts/lib/words.mjs` (`protectedCovered`, `namingCover`, `namedOnMain`); `core/scripts/lib/hook-decls.mjs` (`passesBare`, `hookProblemItems`, `INERT_KEYS`, `LOADER_ENV`); `core/scripts/lib/hook-tree.mjs`; `core/scripts/lib/hooks-path.mjs`; `core/scripts/lib/landing.mjs` (`withProtectedNote`, `hookSnapshot`). Tests as named above.
