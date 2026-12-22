# Installing a version in the system form

For Wideawake 0.1.0.

> **Not yet run whole.** The block below has not been run from start to end at a real administrator login: its installer and its checks are tested on made-up folders.

> **Optional, and for developers only.** The installer this block runs as root is the one inside the version being installed, and sessions can write it: yours can write the fetched copy, and the sessions that build Wideawake can write its `main`. A matching hash means you install the version that was published, not that the version is honest. Do not use the system form for a real project yet: [the threat model](../design/threat-model.md#what-the-gate-does-not-stop) says what must exist first.

In the `user` form, the core sits in the sessions' own home folder, and sessions could change it. In the `system` form it sits in `/usr/local/lib/wideawake/<version>/`, owned by root, where they cannot.

This is one sitting at your administrator login. The commands take about ten minutes; reading the installer, over 500 lines of shell, takes longer. It installs one version and writes its install record for one project. Nothing in any repository changes. No session runs any of it. You fetch and read the installer (step 1), then paste one block into Terminal (step 2), type your password when `sudo` asks, read what it shows, and press Return to install.

"You" is the person at the administrator login. "The sessions' account" is the account on the same Mac that your agent sessions run in.

## What you need

- Two accounts on the Mac: the sessions' account, and an administrator account that no session runs in. The installer refuses if they are the same one. Both home folders sit in the same folder, normally `/Users`. The sessions' account should not be able to use `sudo`; the installer does not check that.
- Node at the administrator login, installed by that account or by root. Every folder on the way to it must belong to one of those two, and the sessions' account must not be able to write any of them. The installer checks this.
- A current macOS with Apple's command-line developer tools (`xcode-select -p` prints a folder; if not, run `xcode-select --install`), and `/sbin/sha256`.

## Before the sitting

Steps 1 and 2 here need no administrator login; your lead session, the agent session that runs the project, can do them. In step 3 it may send you the five values, never the block.

1. Check that the version is released: tagged `v<version>` on the published repository, with a change log entry that holds its hash.
2. In the sessions' account, fetch it. `<clone>` is that account's clone of Wideawake, with its tags:

   ```sh
   node <clone>/core/scripts/fetch.mjs <version> --from <clone>
   ```

   That makes `~/.wideawake/versions/<version>/`. The block copies from there, and checks the copy against the change log's hash before anything in it runs.
3. Write down the five values for the top of the block:
   - `V`: the version, for example `0.1.0`;
   - `H`: its hash, `sha256:` and 64 characters, from the change log entry at the release's tag;
   - `SU`: the sessions' account name;
   - `P`: the project's id, as `project:` in its `wideawake.yaml`;
   - `HOST`: the hostname of the project's dashboard, or `none`.

## Step 1: fetch and read the installer

Do this at your administrator login, before you paste the block. The installer runs as root, so read it first, and read the published one: take it from the release's tag on the published repository, never from `main`.

1. Make your own copy of the published release, which the sessions' account cannot write. The command names the tag in full, because a branch with the same name would otherwise win. Put the version where `<version>` stands:

   ```sh
   cd ~ && /usr/bin/git init -q wideawake-release-<version> && cd wideawake-release-<version> && /usr/bin/git fetch -q --depth 1 https://github.com/where-is-brett/wideawake.git refs/tags/v<version> && /usr/bin/git checkout -q --detach FETCH_HEAD
   ```

2. Read `~/wideawake-release-<version>/core/install/wideawake-install-version` from top to bottom, or have someone you trust read it.
3. Take an early look at whether the fetched version holds the same installer. Put the sessions' account name where `<sessions account>` stands:

   ```sh
   /usr/bin/shasum -a 256 ~/wideawake-release-<version>/core/install/wideawake-install-version "${HOME%/*}/<sessions account>"/.wideawake/versions/<version>/core/install/wideawake-install-version
   ```

   The two 64-character values must be the same. If they differ, stop. The check that counts comes later: the sessions' account can still change the fetched version, so the block compares the installer again, on its own private copy, before it runs anything from it.
4. Open `docs/guide/system-install.md` in your own copy, in a text editor, and take the block of step 2 from there, never from a session or a message: it runs with your `sudo`. Put in the five values and check each one yourself. `H` must be the same as the hash in `CHANGELOG.md` at the top of your own copy, in the entry for `<version>`. If it differs, stop.

## Step 2: paste the block

At your administrator login, open Terminal and paste the whole block, with your five values in it. If nothing starts, press Return once; press it again only when the block asks. It stops at the first thing that is not right and says why.

```sh
/bin/sh <<'BLOCK'
set -eu
umask 022
V=0.1.0
H=sha256:0000000000000000000000000000000000000000000000000000000000000000
SU=sessions-account
P=project-id
HOST=none
NODE=$(command -v node)
S="$HOME/wideawake-$V"
I=/usr/local/lib/wideawake
F="${HOME%/*}/$SU/.wideawake/versions/$V"
fail() { printf '\nDID NOT WORK: %s\nIt stopped here and undid nothing. If this run printed "installed Wideawake", the version is installed: do not use it.\n' "$1"; exit 1; }
HASHOF='l=$(cd "$1" && { /usr/bin/find . -type f -perm -100 -exec /sbin/sha256 -r {} + | /usr/bin/sed "s|^\([0-9a-f]\{64\}\) \./\(.*\)\$|100755 \1 \2|"; /usr/bin/find . -type f ! -perm -100 -exec /sbin/sha256 -r {} + | /usr/bin/sed "s|^\([0-9a-f]\{64\}\) \./\(.*\)\$|100644 \1 \2|"; } | LC_ALL=C /usr/bin/sort -t " " -k3,3) && [ -n "$l" ] && printf "%s\n" "$l" | /sbin/sha256 -q;'
hashof() { /usr/bin/sudo /bin/sh -c "$HASHOF" sh "$1"; }
[ -n "$NODE" ] || fail "no node on this login's PATH"
[ "$(/usr/bin/stat -f %Su "$F" 2>/dev/null)" = "$SU" ] || fail "$F is not there, or is not owned by $SU"
[ ! -e "$S" ] || fail "$S is already there; remove it first with: sudo rm -rf $S"
/bin/mkdir -m 700 "$S" || fail "$S could not be made"
/usr/bin/sudo -u "$SU" /usr/bin/tar -C "$F" -cf - . 2>/dev/null | /usr/bin/tar -C "$S" -xf - 2>/dev/null || fail "the fetched copy of $V could not be copied; remove $S with: sudo rm -rf $S"
odd=$(/usr/bin/sudo /usr/bin/find "$S" -mindepth 1 ! -type f ! -type d -print) || fail "the copy could not be listed; remove it with: sudo rm -rf $S"
[ -z "$odd" ] || fail "the copy holds a link or a special file, so nothing from it was run; remove it with: sudo rm -rf $S"
nl=$(printf '\n.'); nl=${nl%.}
nln=$(/usr/bin/sudo /usr/bin/find "$S" -name "*$nl*" -print) || fail "the copy could not be listed; remove it with: sudo rm -rf $S"
[ -z "$nln" ] || fail "the copy holds a file name with a line break, so nothing from it was run; remove it with: sudo rm -rf $S"
all=$(/usr/bin/sudo /usr/bin/find "$S" -mindepth 1 -print) || fail "the copy could not be listed; remove it with: sudo rm -rf $S"
bad=$(printf '%s\n' "$all" | /usr/bin/sed "s|^$S/||" | LC_ALL=C /usr/bin/grep -Evxc '[A-Za-z0-9._@+-]+(/[A-Za-z0-9._@+-]+)*') || true
[ "$bad" = 0 ] || fail "the copy holds a file name outside the plain set, so nothing from it was run; remove it with: sudo rm -rf $S"
got=$(hashof "$S") || fail "the copy of $V could not be hashed"
got=sha256:$got
[ "$got" = "$H" ] || fail "the copy hashes to $got, not to the change log's $H"
/usr/bin/cmp -s "$HOME/wideawake-release-$V/core/install/wideawake-install-version" "$S/core/install/wideawake-install-version" || fail "the installer in the copy is not the one you fetched and read in step 1, or step 1 was not done; remove the copy with: sudo rm -rf $S"
printf 'The copy matches the change log: %s\n\n' "$H"
/usr/bin/sudo /bin/sh -p "$S/core/install/wideawake-install-version" --print "$V" --from "$S" --session-user "$SU" || fail "the read-only pass refused"
printf '\nAbove: the hash, and the paths changed since the version last installed for each project.\nPress Return to install, or close this window to stop. '
read _ </dev/tty
printf '%s\n' "$P" none "$HOST" | /usr/bin/sudo /bin/sh -p "$S/core/install/wideawake-install-version" "$V" "$H" --from "$S" --session-user "$SU" --node "$NODE" || fail "the installer refused"
[ "sha256:$(hashof "$I/$V")" = "$H" ] || fail "the installed folder does not hash to $H"
/usr/bin/grep -qx "project $P guard_pins none hostname $HOST" "$I/records/$V" || fail "the install record does not name $P as typed"
[ "$(/usr/bin/stat -f %u "$I/$V")" = 0 ] || fail "the installed folder is not owned by root"
w=$(/usr/bin/sudo -n -u "$SU" /bin/sh -c 'if [ -w "$1" ]; then echo W; else echo R; fi' sh "$I/$V") || w=
[ "$w" = R ] || fail "the sessions' account can write the installed folder, or could not be asked"
/usr/bin/sudo /bin/rm -rf "$S"
printf '\nIT WORKED: Wideawake %s is installed for %s, owned by root, and matches the change log.\n' "$V" "$P"
BLOCK
```

It ends with `IT WORKED: …`, or with `DID NOT WORK: …` and one more line. Anything else means it did not finish.

If it did not work:

- If this run printed `installed Wideawake …` before `DID NOT WORK`, the version is installed but a check on it failed. Do not use it; remove it as in [Going back](#going-back). That removes it for every project that uses it.
- Before another try, remove the block's temporary copy if it is still there: `sudo rm -rf ~/wideawake-<version>`.

## What the block does

1. It checks that the fetched version belongs to the sessions' account, then copies it into a folder of yours, `~/wideawake-<version>`, that only you can open. The copy goes through `tar` run as the sessions' account, so root never reads their files.
2. It refuses the copy if it holds a link, a special file or a file name outside the plain set. It then hashes the copy with the Mac's own tools, and compares the copy's installer, byte for byte, with the one you read in step 1. Nothing from the copy runs until all of that passes and its hash is the change log's.
3. It runs the installer's read-only pass, which prints the hash and, for each project already installed, the paths that changed since that project's version. On a first install it prints only the hash. It writes nothing. You read it and press Return, or close the window to stop.
4. It runs the installer. The installer checks again that the sessions' account can write nothing on the way, copies the version into `/usr/local/lib/wideawake/<version>/` owned by root, checks that copy's hash, and writes the install record with the Node path, your account's id and the project's line. It notes the version in `/usr/local/lib/wideawake/projects/<id>`, and prints the record. The record also has a place for a guard folder; the guard is not in this version, so the block writes `none`.
5. It checks the result: the installed folder hashes to the change log's hash, the record names the project as typed, root owns the folder, and the sessions' account cannot write it. Then it removes its temporary copy. Your release folder from step 1 stays; remove it when you like.

## A second project, or the same version again

Run the block again with the other project's values. For a version already installed, it adds or replaces that project's line in the record and keeps the other projects' lines. The record's Node path and administrator become those of this run, for all of them. If you removed your release folder, do step 1 again first.

## What happens next

Installing a version moves no project onto it. A project already in the `system` form moves by `land upgrade`, which always needs your dated words. In this version no command puts a project on the `system` form, so for a project in the `user` form this install changes nothing it runs.

## Going back

At your administrator login, first list the projects whose last installed version is the one you are removing. The last part of each path it prints is a project's id:

```sh
grep -lFx '<version>' /usr/local/lib/wideawake/projects/*
```

Then remove the version and its record:

```sh
sudo rm -rf /usr/local/lib/wideawake/<version> /usr/local/lib/wideawake/records/<version>
```

Then remove the file of each project it listed. One left behind makes the next install refuse:

```sh
sudo rm -f /usr/local/lib/wideawake/projects/<id>
```

A project whose `wideawake.yaml` says `core_from: system` and names that version then refuses `scripts/land`, `scripts/check` and `scripts/status` until the version is installed again.
