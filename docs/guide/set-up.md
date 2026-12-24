# Set-up guide: your first hour

For Wideawake 0.2.0. Steps 1 to 3 and 5 to 9 were walked one command at a time, on a made-up project on 24 December 2026, in a copy tagged ahead of the release, on the route for a repository that has no `main` yet. Step 4 was not walked: the rules of the Mac used for it keep sessions from writing that file.

Target: install in 20 minutes, a first piece in the next 40, with [the worked first piece](first-piece.md) beside you.

You will not need: an account anywhere, the admin login, the dashboard, or the guard.

## 1. Check your machine

You need macOS, Apple's command-line developer tools, git 2.45 or later at `/usr/bin/git`, Node 26, and Claude Code. The hand-over scripts call `/usr/bin/git` and `/sbin/sha256`, which is why macOS is required. It is built and tested on a current macOS; older releases are untried.

```bash
xcode-select -p
```

It prints a folder. If it prints an error instead, run `xcode-select --install`, let the installer finish, then run the check again.

```bash
/usr/bin/git --version
```

This is the git the hand-over uses, whatever is first on your `PATH`.

```bash
ls -l /sbin/sha256
```

```bash
node --version
```

```bash
claude --version
```

Your project's trunk must be called `main`: every landing refuses a trunk by any other name. For a new project, make its folder and, inside it:

```bash
git init -b main
```

For a project you already have, if its trunk has another name:

```bash
git branch -m <old name> main
```

Give git your name first, if it has none yet, with `git config --global user.name` and `git config --global user.email`. Otherwise it makes them up from your Mac's user name and prints a long notice.

## 2. Clone Wideawake, in full

```bash
git clone https://github.com/where-is-brett/wideawake.git <clone>
```

Replace `<clone>` with a folder of your choice, for example `~/src/wideawake`. Keep the tags: `fetch` reads them.

## 3. Install a version into your home folder

```bash
node <clone>/core/scripts/fetch.mjs 0.2.0
```

It prints three lines:

```
fetched Wideawake 0.2.0 into <home>/.wideawake/versions/0.2.0
hash sha256:<64 hex characters>
node <path of your Node> recorded
```

Compare the hash with the `Hash:` line under `## 0.2.0` in `<clone>/CHANGELOG.md`. They must be equal.

`fetch` copies `core/` and `VERSION` from the tag, checks the copy's hash, and remembers which Node ran it. It records the exact path of that Node. With Homebrew that path holds the version number, so after `brew upgrade node` every `scripts/land`, `scripts/check` and `scripts/status` refuses (`the recorded Node is not an executable plain file`); run `fetch` again after any change of Node. It never overwrites a different copy: it tells you to remove it yourself.

This is the `user` form: the core sits in your home folder, and the sessions run as you, so the hash check catches drift. It is not a wall. A `system` form, installed at the admin login, is built, for developers only ([the system install guide](system-install.md)), but `init` and the landings put a project only on the `user` form, so this guide does not use it. `fetch 0.2.0 --system` refuses.

## 4. Deny sessions pushes, deploys, moves of `main` and reads of secrets files: one commit on `main`

Wideawake never writes your settings. You do. The template denies sessions, by pattern: pushes; deploys by `wrangler deploy`, `wrangler versions deploy`, `wrangler pages deploy` (each also through `npx`), `vercel` or `npm run deploy`; some moves of `main` by name, such as `git branch -f main`, `git switch -C main` or `gh pr merge`; and reads of secrets files: `.env`, `.env.local`, `.env.<anything>.local`, `.env.development`, `.env.production`, `.env.staging`, `.env.test`, `.dev.vars`, `.dev.vars.production` and `.dev.vars.staging` files anywhere, and `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.kube` and Wrangler's sign-in folder. Example files (`.env.example`, `.env.sample`, `.env.template` and the like) stay readable. Other `.env` names are not covered: if yours holds real values under another name, add it. If your project deploys another way, add your own deploy command to the list. It does not deny a commit straight to `main`, which a pattern cannot tell from a commit on a branch. It does not cover other spellings of those commands, other deploy commands and tools, or, outside the sandbox, a command or script that reads a file in a way Claude Code does not recognise (such as `grep -r`, or a Node script that opens the file itself).

With Claude Code's sandbox on, sandboxed commands cannot read those secrets files either: Claude Code turns `Read` denials into sandbox read blocks. So a dev server, a test run or `scripts/check` that a session starts cannot load those files. Run those yourself, or give them their values from a file under another name that holds no secrets. On Linux and WSL2 the sandbox does not apply the `.env` and `.dev.vars` rules, so there only Claude's own file reading is refused.

It also refuses every `vercel` command, not only deploys, and any `git -C`, `git -c`, `--git-dir` or `--work-tree` command in which ` push ` stands between spaces or ends the command: a commit message such as `-m "fix push rules"`, or `git -C <folder> stash push`. Reword the message, run the command from inside the folder, or use `git -C <folder> stash -u -m <tag>`, which does the same as `stash push`.

In your project, on `main`. If a session does the set-up, Claude Code can refuse to let it write this file. Then type the lines of this step yourself.

- **No `.claude/settings.json` yet:** copy the template.

  ```bash
  mkdir -p .claude && cp ~/.wideawake/versions/0.2.0/core/templates/claude/settings-deny.json .claude/settings.json
  ```

- **You have one already:** do not copy over it. Open it and add every entry of `~/.wideawake/versions/0.2.0/core/templates/claude/settings-deny.json` to its `permissions` > `deny` list.

```bash
git add .claude/settings.json && git commit -m "Deny push and deploy to sessions"
```

Do this before step 5. The install landing refuses an unclean tree, and never lands anything under `.claude/`.

In a new project this commit is the first. (A repository with no `main` at all also works: `init` then makes the install branch with no parent, and `land install` runs from `piece/wideawake-install` itself. This guide takes the route that makes `main` first.)

## 5. Make the install branch

```bash
git switch -c piece/wideawake-install
```

## 6. Run `init`

Run it from the installed copy, not from your clone:

```bash
node ~/.wideawake/versions/0.2.0/core/scripts/init.mjs --project tea-stand --principal Sam --stream prices --stream-summary "The stand's price list" --what-it-is "A tea stand's website"
```

| Flag | What it is | Rule |
|---|---|---|
| `--project` | Your project's id | Lowercase letters, digits and `-`, at most 20 |
| `--principal` | Your name as the records use it | One word: a capital letter, then letters or `-`, at most 30; not `Lead` or `Void` |
| `--stream` | Your first stream | Lowercase words joined by single hyphens, at most 40 |
| `--stream-summary` | One line on the stream | 1 to 200 characters, no space at either end; not starting with `#`; no `"`, `\|`, backtick, `{{` or `}}` |
| `--what-it-is` | One line on the project | The same as `--stream-summary` |

It writes `wideawake.yaml`, `scripts/land`, `scripts/check`, `scripts/status`, `docs/product/product.md`, `docs/product/streams/<stream>.md`, `docs/product/briefs/.gitkeep` and `CLAUDE.md`, and commits them on the branch.

If your project already has a file at one of these paths, `init` refuses and names the first it finds (`scripts/check already exists`). A `CLAUDE.md` committed on `main` is kept, and the rule block is added to it. For the others:

- **Your own `scripts/check`:** go back to `main`, commit the file there under another name, make the install branch again with `git switch -C piece/wideawake-install`, and add `--check <path>` to the `init` command. The file must be executable and start with a `#!` line. Let it use the folder it is started in, which is the project's top folder. A check that finds the project from its own path (`cd "$(dirname "$0")/.."`) refuses every landing that changes its folder, other than the three scripts an upgrade writes, and so also the landing that would repair it.
- **Your own `scripts/land` or `scripts/status`:** move it the same way; no option is needed.
- **A page under `docs/product`:** leave it where it is, and add `--root <folder>` to keep the records in another folder.
- **`wideawake.yaml`:** do not rename it. Wideawake may already be installed here.

Use both options if you need both.

The day `init` writes in the stream's page is the day in UTC, and so is the day a landing stamps unless `time_zone` in `wideawake.yaml` names another zone, so either can differ from yours. Then it prints the settings entries, a check line, and the steps to land the install: the exact `land install` command, then a line on when to commit the settings file. If you did step 4, the settings entries are already on `main`. If you skipped it, leave the file until the landing has gone through, then do step 4 on `main`: this version's landing cannot take the file, and committing it before the landing moves `main` past the install branch, which `land install` refuses (`piece/wideawake-install is not a descendant of main`). `init` does not check your settings itself: once they are in, run that line from your project's top folder. It should say:

```
The push and deploy denials are in place.
```

## 7. Land the install with your words

Read `wideawake.yaml` through, line by line. No landing moves the records (`records.root`, `top_page`, `specs` and `plans`) once they are on `main`, so choose their place at install.

A question is dated the day it lands, an answer the day you gave it. With no `time_zone` in the file, any date that is today somewhere on Earth counts as today, and landings stamp the day in UTC. To have your own day, exactly, name your zone now: add a line such as `time_zone: Europe/Paris` to `wideawake.yaml` on `piece/wideawake-install`, and amend the install commit, since the install must be one commit: `git commit --amend --no-edit wideawake.yaml`.

Then write the install message in a file outside the repository. It holds the whole project file and your dated words:

```bash
{ printf 'Install Wideawake\n\n'; git show piece/wideawake-install:wideawake.yaml; printf '\nPrincipal-words: "Install it as read." (2026-12-17)\n'; } > "$TMPDIR/install-message.txt"
```

Use your own words and the date you said them. Then, on `main` (if there is no `main` yet, stay on `piece/wideawake-install` and leave out the next command):

```bash
git switch main
```

```bash
node ~/.wideawake/versions/0.2.0/core/scripts/land.mjs install --from <clone> -F "$TMPDIR/install-message.txt"
```

It prints:

```
landed install
land install ran no project check: it lands only the method's own files.
Next: each owner brings main into its branch at its next task boundary.
```

From now on, use `scripts/land`, `scripts/check` and `scripts/status` in your project.

The method tells sessions to leave no sign that AI wrote any of the work, and `land` refuses a landing message with a `Co-Authored-By` line, a human co-author's included, or the words `Generated with`.

## 8. Agree your first stream's scope

No piece starts before your words are in the stream's `scope_agreed`. The lead writes a scope brief with one turn, records your answer, fills `scope_agreed` and lands it with `scripts/land pages`. Leave the scope brief open: changing the scope later needs a new question in it. A changed scope, like a `Live:` line, lands only by `land pages`, which waits while a branch of that stream has work that is not on `main`, so change it between pieces. A `Live:` line also needs the go-live extra on. [The worked first piece](first-piece.md#1-agree-the-streams-scope) shows each file, and [the records page](records.md) gives every format, with templates to copy.

## 9. Land a first piece

Open a lead session in your project and work through [the worked first piece](first-piece.md).

## 10. Optional: see the dashboard

From the top folder of your Wideawake clone, after `npm ci --ignore-scripts`, see it on a made-up tea stand:

```bash
scripts/preview
```

Or on your own project, once its records are on `main`:

```bash
scripts/preview <your project folder>
```

Open the address it prints, `http://127.0.0.1:8788/__harness/` (it answers only `127.0.0.1`, not `localhost`). Stop it with Ctrl-C.

It only reads: nothing can be answered from it, and it writes nothing in your project. While it runs, any program on your computer can read the page. [The dashboard preview](status.md#the-dashboard-preview) says what it shows, what it leaves out and what it refuses.

The real dashboard needs a hosting account and a domain of your own. [A dashboard of your own](dashboard.md) has the steps to a page that you can read; nobody has walked its online steps yet, and answering from it is not offered yet.

## When something refuses

Every refusal is one line, and the repository is left as it was, with [one known fault](status.md#not-yet). The ones you are most likely to meet:

| You see | Why | Do |
|---|---|---|
| `no tag v0.2.0 in <clone>` | The clone was made without tags | `git -C <clone> fetch --tags`, then step 3 again |
| `init: refused: HEAD is on main, not piece/wideawake-install` | `init` runs only on that branch | Step 5 |
| `init: refused: ... run init from <home>/.wideawake/versions/0.2.0` | You ran `init` from your clone | Run it from the installed copy |
| `land: refused: run from a checkout of main (this is ...)` | Landings run on `main` | `git switch main` |
| `land: refused: the repository is shallow, so its history is cut short; run git fetch --unshallow first` | The clone was made with `--depth`, so a landing cannot see every commit it must judge. Or somebody ran `git fetch --depth` for another address, which marks the whole repository as shallow | Run that command once. If the refusal stays, the cut came from another address: `git fetch --unshallow <that address> <its branch>` |
| `main is not one plain branch: another branch or tag has its name, or it points elsewhere` (from `land`, `check`, `init`, `status --live` or the three scripts; the administrator's installer says it of `main of <path>`) | Often a second branch that is `main` in other letters, such as `Main` | Run `git pack-refs --all`, or a change to one can take the other with it. Then `git for-each-ref --ignore-case refs/heads/main` lists them. If there are two, delete neither: the other one may hold your newest work. Give it a spare name, `git branch -m Main main-other`; `git log --oneline main..main-other` then shows what it alone holds. If `Main` is the only one: `git branch -m Main main` |
| `land: refused: another branch, piece/Order-Form, has the name piece/order-form in other letters` | The branch, or the folder part of its name, was first made in other letters | Run `git pack-refs --all`, or a change to one can take the other with it, and a folder part such as `Piece/` keeps its letters. Then `git for-each-ref --ignore-case refs/heads/piece/order-form` lists them. If there are two, delete neither: the other one may hold your newest work. Give it a spare name, `git branch -m piece/Order-Form order-form-other`; `git log --oneline piece/order-form..order-form-other` then shows what it alone holds. If it is the only one: `git branch -m piece/Order-Form piece/order-form`. With a folder part in other letters, rename every branch under it the same way |
| `land: refused: the working tree is not clean` | A new or changed file, often `.claude/settings.json` made after step 5 | Move it aside until the install has landed, then step 4 |
| `land: refused: piece/wideawake-install is not a descendant of main` | `main` moved after the install branch was made, often by a settings commit | Put the install branch back on top: `git rebase main piece/wideawake-install`, then `git switch main` and land again |
| `land: refused: no change log entry for 0.2.0 on <clone>'s main; bring the clone up to date: ...` | The clone's `main` lacks the entry | Check out `main` in the clone and run the command the line gives |
| `land: refused: <clone> has no main to read the change log from; ...` | `--from` names a clone of a tag alone, an unpacked archive or a folder inside a clone | Point `--from` at a full clone with `main` |
| `land: refused: answer change at scope-<stream>#T1 has no Principal-words trailer that covers it (and 1 more)` | The trailer must name the scope brief's turn, and the answer must be dated no earlier than the turn's `Asked` | `Principal-words: scope-<stream>#T1: "<words>" (<date>)` |
| `land: refused: wideawake.yaml changes records.<key> from <old> to <new>: no landing moves the records` | The project file names another place for the records | Leave the records where the install put them; choose their place at install |
| `land: refused: top-page change at <page> has no Principal-words trailer that covers it` | Anything on the top page beyond the destination and the roadmap (the Streams table, "What it is", what is yours) needs your answer to a question in a brief of kind `plan`, and the question must land before you answer it | Land a `plan` brief with the question; then land your answer and the page together, with `Principal-words: <plan brief>#T<n>: "<words>" (<date>)` |
| `land: refused: <scope, live, line, line-removed or decides> change at <place> has no Principal-words trailer that covers it`, though the trailer quotes the line exactly | Your words must be new: the same words with the same date must not already stand on `main`. All but a stream's first scope and a wholly new line also need a question that was on `main` before you answered it, in the brief the change belongs to; rewording a line counts as removing it too | Land the question, then land your answer and the change together |
| `land: refused: <brief>: T<n>: Asked <date> is before <today>, the day it lands: re-date the question` (or `is after`) | A question for you carries the date it reaches `main`, so older words cannot answer it and today's can. The day is read in the project's `time_zone`; with none set, the line names the day in UTC, and any date that is today somewhere on Earth passes | Change `Asked` to today, in the project's zone, or by your own calendar when none is set, and land again |
| `land: refused: <brief>: the text above the turns is changed, and a question of <you>'s stands on it; put the change in a new brief` (for a scope, `in a new question`) | In a `plan` or `scope` brief your answer adopts the text above the question, so it stays as you saw it | For a plan, close the brief and ask in a new one. For a scope, write the new proposal in a new turn's `Proposed:` line |
| `land: refused: <change> has no Principal-words trailer that covers it: "<words>" reads as words already on main; quote more of what <you> said, or ask again` | The same words with the same date stand on `main` already, but for case or punctuation | Quote a longer part of the answer, in the record and the trailer |
| `land: refused: <change> has no Principal-words trailer that covers it: it is dated before the answer it replaces` (or `the scope`) | An older answer cannot take the place of a later one | Ask again, and record the new answer under its own date |
| `land: refused: answer change at <brief>#T<n> has no Principal-words trailer that covers it: it is dated before its question was asked` | Words older than the question do not answer it | If you did answer after it was asked, one of the two dates was written in another zone: write the answer's in the zone `Asked` was written in. If not, answer it now |
| `land: refused: the Principal-words trailer ... is dated after <day>, the day it lands` | The day is read in the project's `time_zone`; with none set, any date that is today somewhere on Earth passes | With a zone set, write the date it was in that zone when you answered; with none, the date it was where you were. To set your own zone, see [concepts](concepts.md#the-protected-set) |
| `land: refused: time_zone "<name>" in the project file is not a time zone this runtime knows; one it knows is Europe/Paris` | The name is mistyped, or this Mac's Node does not have it | Write a name such as `Europe/Paris`. If `main` already holds the wrong one, put a question on `main` that names `wideawake.yaml`, answer it, and land the corrected line with `scripts/land pages`; until then only changes to briefs land. |
| `land: refused: the Principal-words trailer for <brief>#T<n> has an invisible character (U+<code>) in its words: leave it out, in the record and the trailer` | Some emoji and pasted text carry one, and it would make old words look new | Do what the line says |
| `land: refused: void-or-lead change at <brief>#T<n> has no Principal-words trailer that covers it` | A question for you was closed with `lead` or `void`, or such an answer was blanked. No trailer covers either | Leave it as it stands on `main` and ask a new question |
| `land: refused: <record>: line <n> holds an HTML comment, which can hide a record` | A comment can hide a line from whoever reads the page | Take the comment out |
| `land: refused: commit <id> on <branch> carries an attribution line (Co-Authored-By or Generated with)` | Every commit a merged branch brings is read, not only the landing message; the words "generated with" anywhere count | The owner rewrites the branch's messages, for example `git rebase main --exec 'git commit --amend --allow-empty --no-edit -m "$(git log -1 --format=%B \| grep -viE "co-authored-by\|generated with")"'`, then land again |
| `Wideawake 0.2.0 is not installed on this machine`, then `fetch it: node <your Wideawake clone>/core/scripts/fetch.mjs 0.2.0 --from <your Wideawake clone>` | The hand-over cannot find the installed copy | Run that command with your clone's path |
| `Wideawake 0.2.0: the installed copy's hash differs` | The installed copy changed | Remove `~/.wideawake/versions/0.2.0` and fetch again |
| `<file> runs "<command>", which no hook_scripts_cover: line covers` | A hook runs anything but a plain `true` or `:` | Add the cover line `check` prints (below) |
| `<file> sets <NAME> (value_sha256 <hex>), which no hook_scripts_cover: line covers` | Every `env` entry in a settings file or `.mcp.json` needs a cover line | Add the cover line `check` prints (below) |
| `<file> sets env with a value that is not text`, or `<file> sets an MCP server env with a value that is not text` | An `env` value is a number, `true`, `false`, `null`, a list or an object | Make every `env` value a string; no cover line can pass it |
| `<file> sets env inside what it runs, which cannot be read`, or `<file> sets an MCP server env in a front matter, which cannot be read server by server` | An `env` key sits inside something Wideawake prints whole (a settings key, a plugin or marketplace entry, an MCP server, a launch configuration, a skill or agent's `mcpServers`) | Move the variable out of that file; a secret belongs in none of them |
| `land: refused: the project's worktree records cannot be read, so PATH cannot be judged; run git worktree repair or git worktree prune` (`check`, `status` and `init` say the same) | A record under `.git/worktrees` is broken, so a `PATH` folder in another worktree could not be told apart | Run `git worktree repair`, or `git worktree prune` for a worktree that is gone. If neither clears it (a `git worktree add` that was interrupted leaves a locked record), delete that record's folder under `.git/worktrees`. If a `git worktree add` was running at that moment, try again |
| `the repository's filter <d> runs <path>, a file in the work tree` (or `the user's filter`) | A git filter's command runs a script inside the project, which a branch could change | Make the filter run a program outside the work tree |
| `the repository's filter <d> runs a command that cannot be judged` (or `the user's filter`) | The filter's command uses quotes, shell characters, braces, a `NAME=` or `NAME+=` word anywhere, a `%` that is not exactly `%f` or `%%`, a tab, or any character outside printable ASCII (a line break, a non-breaking space, an accented letter) | Wrap it in one program outside the work tree and name that; spell the path in ASCII, or name a link with an ASCII name outside the project that points at it |
| `<head> <path>, which cannot be read to decide whether it lies in the work tree` (for a filter word, a configuration file or an include), or `hook <name> cannot be read to decide whether what it runs lies in the repository` | The path lies under a folder you cannot read, so Wideawake cannot tell whether it is in the project | Name a path you can read |
| `the repository's filter <d> starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file` (or `the user's filter`) | The filter's first program is one that only starts another (`env`, `nice`, `xargs`, `sudo`, `xcrun`, `arch`, `timeout`, `caffeinate` and the like) or a shell or interpreter (`sh`, `bash`, `python3`, `node` and the like, with or without a version suffix such as `perl5.34`), unless it is an interpreter (not `Rscript`, `bun`, `lua` or `deno`) followed by exactly one absolute path to a regular file outside the project and outside `/dev` and `/proc` | Do what the line says, or name the tool's own executable |

A full list, generated from the code, is not written yet.

Folders of your project on `PATH`: `land`, `check`, `status` and `init` take every `PATH` entry inside your project off their own `PATH` before they start anything. Such an entry might be `bin/` put there by direnv, or `node_modules/.bin`. Neither git nor your check, nor main's copy of it, finds a program there. A folder reached through your project is taken off too, such as a link of yours that points into it, even on the way elsewhere, because a branch could repoint a link it passes. The same holds for a folder in, or reached through, another worktree of your project or its main checkout, but not for one in a separate clone, which is kept, so do not put a clone's folder on `PATH`; nor for a main checkout whose git folder lies elsewhere (`--separate-git-dir`, or a `.git` that is a link), which is not found from a linked worktree; nor for a worktree you moved by hand, until `git worktree repair` has corrected its record. Do not point `core.hooksPath` or a filter at a folder in another worktree: they are judged against the checkout landed on only, and would run what the branch there holds. An entry with a `..` part, such as `<project>/vendor/../../tools`, is taken off too, whatever it points at, because a link a branch adds could bend it into the project. So is an entry that cannot be read to decide whether it lies in the project (a folder you cannot open, a link that loops, or a `..` after a part that does not exist). `land` and `check` say so in up to four lines, each only when it names something: folders inside the project or reached through it (the line calls both inside), folders in another worktree of the project or reached through one, folders with a `..` part, and folders that cannot be read to decide; each line names the folders and ends with the reminder to name a tool by its path. A check that needs such a tool must name it by its path, for example `./node_modules/.bin/vitest`. `PATH` is judged again once the merge is made, for the landing's later git calls, and at the moment the check starts, so a folder the merge just added inside your project is not searched for the check's programs either. Only the folders are judged, not the programs in them, so do not keep a link to a file of your project, or one that leads through your project, in a folder on `PATH`: a `git` in your own `bin` that points into the project, even on the way elsewhere, would still run, and a branch can change what it runs. A `PATH` that is empty or not set becomes `/usr/bin:/bin`. Run through the hand-over (`scripts/land`, `scripts/check`, `scripts/status`), the commands already start with `PATH` set to `/usr/bin:/bin`. So your check finds only what lies there and must name any other tool by its full path; `npm` itself is found only if it lies in one of those folders. A git filter whose program lives only there does not run during a landing; install it outside the project.

An interpreter other than `Rscript`, `bun`, `lua` and `deno` is accepted in a git filter only with one absolute path to a regular file outside the project and outside `/dev` and `/proc`, and nothing else, as in `node /opt/tools/filter.js`; `sh /dev/stdin`, a folder, a missing file and a named pipe are refused. Interpreter names take a version suffix (`perl5.34`, `tclsh8.5`). `xcrun`, `arch`, `timeout` and `caffeinate` are among the programs that only start another, refused in every shape. `Rscript`, `bun` and `lua` read code from the working folder even when given a script (`lua`'s `package.path` holds `./?.lua`), so they are refused in every shape. `deno` is refused in every shape too, because it may take its configuration from a `deno.json` it finds by itself. A `git` `!` alias used as a filter's program is not caught, and neither is a starter or interpreter reached through a link or a copy under another name, or a starter that is not on the list. Otherwise use the tool's own executable or a script file: `python3 -m tool` is refused, `tool` is not. A filter that needs a variable set, or a shell around it, must be an executable file outside the project that does that, named as the filter. A program that runs its input as code but is not on Wideawake's list is not caught, so do not use one as a filter. A filter command that holds a tab or any character outside printable ASCII is refused: spell the path in ASCII, or name a link with an ASCII name outside the project that points at it; a home folder with an accented name is the usual case.

A `hooks:` block in a skill or agent's front matter that holds the letters `env` anywhere, even inside `.venv` or `printenv`, is refused, because Wideawake cannot read it safely. Put that command in a script listed under `hook_scripts:` and name the script. Your own global and system filters are judged too, even for drivers this project never names, because `check` reads every level of git's configuration: a global filter written with quotes stops every landing until it is wrapped in a program outside any project.

### What these refusals do not catch yet

Not closed in this version:

- A file that git ignores can change what your check sees, such as a tool in `node_modules/`. It lies in the checkout and no landing judges it.
- `check`'s hook walk reads `..` as text. A branch link through a link of yours that points into the project can therefore reach a protected file and not be refused.

### Cover lines for hooks and env entries

Wideawake reads every hook command and every `env` entry your project declares, because each can run a program on every session. A hook that prints anything needs a cover line, because what it prints reaches the session. Only `true` or `:`, alone or with plain words after them (letters, digits, spaces and `. / - _ : , = + @ %`), passes on its own. Every other hook, every `echo` and `printf` included, needs a line under `hook_scripts_cover:` in `wideawake.yaml`. So does every `env` entry, whatever its name or value. Run `check`: for each one it prints `information: to cover it, under hook_scripts_cover: ...` with the exact `file:`, `command:` or `env:` and `value_sha256:` to paste, exactly as `check` prints them. An `env` cover line holds the sha256 of the value, never the value, and neither `check` nor `land` prints an `env` value. When a command, a name or a file holds a character no cover line can carry, `check` says so instead; change the hook so it no longer holds that character. A settings file and `.mcp.json` are committed and a hook command is printed whole, because its text is what the cover line pins, so a secret never belongs in an `env` value, a hook command, or an MCP server's `args` or `headers`. The hash is one more reason: the hash of a short or guessable value can be guessed back. The project file is protected, so adding the line is a change you land with your words.

## Undoing it

Not yet written as a tested step. Removing `~/.wideawake/versions/0.2.0` makes every `scripts/land`, `scripts/check` and `scripts/status` refuse. The files `init` wrote stay in your project's history.
