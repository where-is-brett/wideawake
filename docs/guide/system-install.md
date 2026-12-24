# Installing a version in the system form

> **Start here.** Wideawake lets Claude Code sessions work on your project unattended, and wait for your yes before anything lands.
>
> **Stop here** if you are not a developer, if you want this for a real project, or if you have an Intel Mac with Homebrew ([why](#on-an-intel-mac-with-homebrew)).
>
> The steps, each with the Mac account you do it in:
>
> 1. [Open this page by its full address](#open-this-page-by-its-full-address). Administrator account.
> 2. [Make a new account for your sessions](#a-new-account-for-your-sessions). Administrator account.
> 3. [Get the tools](#the-tools). Administrator account.
> 4. [Set up your project there, and write down two names](#set-up-your-project-in-the-new-account). Sessions' account.
> 5. [Block 1: put the installer in place](#block-1-put-the-installer-in-place-once). Administrator account.
> 6. Ask for the version to be fetched. Sessions' account.
> 7. [Block 2: install the version](#block-2-install-a-version-each-version). Administrator account.

For Wideawake 0.2.0.

Wideawake's code can sit where your sessions cannot change it. This is called the **`system` form**: the code is in `/usr/local/lib/wideawake/`, and only an administrator can change it there. In the usual `user` form it sits in the sessions' own home folder. A small program, the **installer**, puts each version in place. It only copies the version's files and never runs them.

> **Not yet run whole.** The two blocks below have never been run from start to end on a real Mac. The installer has been tested on made-up folders, and with an administrator's rights only on a Mac that GitHub lends, where no password is asked.

> **Optional, and for developers only.** Nobody has installed with these steps yet. Do not use the system form for a real project yet: [the threat model](../design/threat-model.md#what-the-gate-does-not-stop) says what must be true first.
>
> Wideawake's files are published in a **repository** on GitHub, by its owner, the **publisher**. A **tag** is a fixed label on one release there; a branch is a line of work that changes. Block 1 is only as safe as the rule that nobody but the publisher can make a tag there, or a branch whose name starts with `v`; you cannot fully check that yourself.

**Installing changes nothing your project runs yet.** No command today moves a project from the `user` form onto this one.

## Open this page by its full address

In your administrator account (the one that may change the whole Mac), type this into the browser yourself, and read the page there:

```text
https://github.com/where-is-brett/wideawake/blob/refs/tags/v0.2.0/docs/guide/system-install.md
```

For a later release, put its number where `0.2.0` stands. The part `refs/tags` shows the page as it was released. A shorter address shows a branch of that name instead, if there is one, and GitHub's own menus lead to the shorter address.

**Never take a command, a link or a hash from a session,** or from a line a project's script prints. A **hash** is a long code that is the fingerprint of some files. A session could give you one that matches files it changed.

**0.1.0 has no such installer.** Its guide has another block, which runs a program from inside the version with full rights over your Mac. Do not use it. The installer on this page can install 0.1.0 as well as later versions.

**If a project's script says that a version `is not installed in the system form on this machine`,** use this page, at your administrator login. The scripts of 0.1.0 also print a line that starts `install it at the admin login:`. Use neither the command in that line nor the hash in it. The command names the old program, and sessions can change where that hash comes from.

## A new account for your sessions

A **session** is one running Claude Code agent. You will use two Mac accounts:

- the **sessions' account**, where your sessions run;
- the **administrator account**, where no session runs. You paste the blocks there.

**Which account am I in?** The Apple menu shows your name after "Log Out". Open System Settings, then Users & Groups: an administrator account has `Admin` under its name.

Make a **new** account for your sessions, of the kind macOS calls **Standard**. A standard account cannot change the whole Mac. Why a new one: while sessions ran in an account that had an administrator's rights, they could have left a program behind that still runs with those rights. Making that account standard later does not take it away. If sessions ever ran with those rights on this Mac, the Mac is only as clean as that history.

1. In your administrator account, open System Settings, then Users & Groups.
2. Choose to add a user. For the kind of user, pick **Standard**, and choose a password for it.

Stay in your administrator account for the tools.

## The tools

You are now in your administrator account. You need a current macOS and two tools. Install them here, so that you never need your administrator password in the sessions' account.

Terminal is the Mac app where you type commands (in Applications, in Utilities). To paste, hold Command and press V, then press Return.

**Apple's command-line developer tools.** Paste this:

```sh
xcode-select -p
```

You should see one line that starts with `/`. If you see an error, paste this, press Install in the window that opens, and wait until it says the tools are installed. Then check again.

```sh
xcode-select --install
```

**Node 26,** the program that runs Wideawake. Download its macOS Installer (a `.pkg` file) from nodejs.org and open it. Then open a new Terminal window and paste this:

```sh
node --version
```

You should see a number that starts with `v26`.

## Set up your project in the new account

1. Log out from the Apple menu, and log in to the new account.
2. Set up your project and your sessions there, as in [the set-up guide](set-up.md).

In the new account, write down two names. First the account's own. Open Terminal and paste this:

```sh
whoami
```

You should see one word, such as `agent`. Second, your **project's id**: open the file `wideawake.yaml` in your project's folder yourself. In the line `project: tea-stand`, the id is `tea-stand`. Then log out, and log in to your administrator account again.

## On an Intel Mac with Homebrew

Apple menu, About This Mac, names the processor. On an Intel Mac with Homebrew, the folder `/usr/local/lib` often belongs to your own account, and the installer cannot be used: it stops with a line such as `installer: /usr/local/lib is not owned by root`. Do not change Homebrew's folders to get past it.

## Block 1: put the installer in place (once)

You are now in your administrator account.

The block downloads the installer, checks it against its hash, and puts it in place. `sudo` is how a command gets an administrator's rights. The installer is one file of shell script. You can [read it at the release's tag](https://github.com/where-is-brett/wideawake/blob/refs/tags/v0.2.0/core/install/wideawake-installer) first. If you do not read it, you are trusting the publisher.

Copy the whole block with the button at its corner, paste it into Terminal and press Return.

```sh
/bin/sh <<'BLOCK'
set -eu
d=$(/usr/bin/mktemp -d)
cd "$d"
/usr/bin/curl -fsS -o installer https://raw.githubusercontent.com/where-is-brett/wideawake/refs/tags/v0.2.0/core/install/wideawake-installer
echo '2c418f8e219a7b9b279ecc6896cee5d66ed1d06b7f769e2b216d2e91768cac10  installer' | /usr/bin/shasum -a 256 -c
/usr/bin/sudo /bin/sh -p ./installer adopt
BLOCK
```

You should see:

1. `installer: OK`. The download matches the hash.
2. `Password:`, if `sudo` asks. Type your administrator password and press Return. Nothing shows while you type.
3. A line that starts `Installer 1 is in place`:

```text
Installer 1 is in place: /usr/local/lib/wideawake/installer
```

If you see nothing at all after pasting, press Return once. If you see `installer: FAILED`, paste the block once more; if it fails a second time, stop. Any other line that says what is wrong: put that right, then paste block 1 again. A run that fails never leaves half an installer.

## Block 2: install a version (each version)

**First,** in your sessions' account, tell your **lead**, the session that runs your project ([how to open it](set-up.md#9-land-a-first-piece)): "Fetch Wideawake 0.2.0". This puts a copy of the version where the installer looks for it. Asking a session is safe here: the hash you type later catches a wrong copy.

**Then** log out and log in again. You are now in your administrator account. Paste this:

```sh
sudo /usr/local/lib/wideawake/installer install 0.2.0 --node "$(command -v node)"
```

The part after `--node` finds your Node for you. `sudo` may ask for your password first. The installer asks three things. Type each answer and press Return.

1. `The account your sessions run in:` Type the name that `whoami` showed.
2. `The project's id (project: in its wideawake.yaml):` Type the id you wrote down.
3. `The hash:` The installer first shows an address. It should be this one:

```text
https://github.com/where-is-brett/wideawake/blob/refs/tags/v0.2.0/CHANGELOG.md
```

Open it in your browser yourself. Find the part headed `0.2.0`. After `Hash:` comes `sha256:` and 64 characters. Copy from `sha256:` to the last of those characters, and paste it. Do not copy the word `Hash:`. The installer never shows you the hash it works out: you bring it from the page.

This line means it worked:

```text
Installed Wideawake 0.2.0 for tea-stand. Your sessions' account can run it and cannot change it.
```

To stop at a question, hold Control and press C. Right after a question appears, you may need to press it twice. Then nothing is installed.

## Four things that can be wrong

A line that starts `installer:` and is not `installer: OK` or `installer: FAILED` says what stopped the installer. Unless the line says otherwise, no version has been installed or changed. At most an unfinished folder is left, and the next run deals with it. After you put it right, paste the same command again.

### 1. The sessions' account, and your project

| The line says | What to do |
|---|---|
| `there is no account <name> on this Mac` or `not an account name: <name>` | Type the name exactly as `whoami` showed it |
| `sessions must not run in this account: <name>. …` | You named your own account, or the Mac's top account `root`. Make a new standard account, as above |
| `<name> can act as root, so …` | That account has an administrator's rights, or may use `sudo`. Make a new standard account, as above |
| `could not run a command as <name>` | This happens where an administrator has set `requiretty` for `sudo`: ask whoever set it to turn it off for root. macOS does not set it by itself. If nobody set it, stop |
| `not a project id: <text>` | Type the id exactly as you wrote it down |

### 2. Node

| The line says | What to do |
|---|---|
| `no Node was given. …` | Install Node from nodejs.org as above, then use the command with `/usr/local/bin/node` below |
| `Node: not a full path: …` | Use the command with your own path below |
| `Node: <path> is not owned by root or you` or `Node: <path> can be written by <name>` | Install Node from nodejs.org as above, then use the command with `/usr/local/bin/node` below |
| `Node: <name> cannot start <path>`, or any other line that starts `Node:` | Install Node from nodejs.org as above, then use the command with `/usr/local/bin/node` below |

**The command with `/usr/local/bin/node`.** That is where Node's installer from nodejs.org puts it. Use this because `command -v node` may still find the Node that was refused:

```sh
sudo /usr/local/lib/wideawake/installer install 0.2.0 --node "/usr/local/bin/node"
```

If a `Node:` line still appears with this command, stop.

**The command with your own path.** First paste this, and copy the line it prints:

```sh
node -p process.execPath
```

Then paste this command with your line in place of the made-up `/opt/example/bin/node`:

```sh
sudo /usr/local/lib/wideawake/installer install 0.2.0 --node "/opt/example/bin/node"
```

### 3. The fetched copy

| The line says | What to do |
|---|---|
| `<name> has not fetched 0.2.0. …` | Ask your lead to fetch Wideawake 0.2.0, then try again |
| `the fetched copy of 0.2.0 could not be read whole` or `… holds a file that does not belong in a version` | Ask your lead to delete its copy and fetch again. If it happens twice, stop |

### 4. The hash

| The line says | What to do |
|---|---|
| `that is not a whole hash: sha256: and 64 characters` | Copy `sha256:` and all 64 characters, without the word `Hash:` |
| `the fetched copy of 0.2.0 is not the published one, or the hash was not copied whole. …` | Compare the hash with the page again. If it is right, ask your lead to delete its copy and fetch again. If it differs a second time, stop |

### Other lines

Most other lines say what to do in their own words. Do that. A line such as `<path> is not owned by root` names a folder or file the installer does not trust. Find out why it is so before you change anything.

**A damaged version:** a line says the installed version is not what its record says. The **record** is the installer's own note of what it installed, and for which projects. [Remove the version](#removing-a-version), then do block 2 once for each project it named.

`another run is going, or one was cut off`: first make sure no other Terminal window is still running the installer. Then paste this and try again. It takes only the installer's own temporary work folder.

```sh
sudo rm -rf /usr/local/lib/wideawake/.work
```

You should see nothing, or be asked for your password.

`this macOS is too old: it has no /sbin/sha256`: the installer cannot work on this Mac as it is. Open System Settings, General, Software Update, install the newer macOS, then try again.

`the published hash of 0.2.0 has changed since you installed it`: stop. Keep what you have and ask the publisher why.

## A second project on one version

Paste the command of block 2 again, and give the other project's id. You should see `Installed Wideawake 0.2.0 for` and that id. The version has one Node and one administrator. **The other projects of that version take the Node and the administrator of this last run.**

## A second version

Open the guide of the newest release by its full address, ask for that version to be fetched, and do its block 2. The versions sit side by side. No project moves to the new one by itself. If the installer says a version `needs installer` with a higher number, do block 1 from the newest guide first.

## Going back to an older version

This is for a project that is already in the system form. Write to your lead, for example: "I want to go back to Wideawake 0.1.0." Your lead prints a question with `plan-upgrade` and asks it. Compare the hash in it with the published page of that version, as in [the upgrade guide](upgrade.md), and answer `yes`: no other word moves the project. Your lead then does it with `land upgrade`, which records your answer with its date. It may also wait until work in progress has landed.

While the older version is still installed, you do nothing at your administrator account. If you removed it, do block 2 first, with the older number in place of `0.2.0`. Use the newest installer and the newest guide. Only the hash comes from the older version: the installer shows you the address.

## Checking that a project uses the installed version

A session can say that your project uses the administrator's copy of Wideawake. The installer can look for itself. It only reads: it changes nothing. A project in the usual `user` form does not use the administrator's copy. For such a project it says `main of <project> says core_from: user`, or that the version is not installed. No command today moves a project to the `system` form.

**First,** find the full address of your project's folder yourself. In your sessions' account, open Finder, hold Control and click the folder, then hold Option and choose "Copy … as Pathname". Paste it into a note and write it down: it starts with `/`.

**If the address itself holds a quotation mark, `'` or `"`, stop.** A session can choose a folder's name, and with such a mark in it a part of the name could run as a command with your rights.

**Then,** in your administrator account, paste this with your own folder in place of the made-up `/opt/example/tea-stand`. Keep the two single quotation marks around it.

```sh
sudo /usr/local/lib/wideawake/installer check '/opt/example/tea-stand'
```

`sudo` may ask for your password. The installer asks `The account your sessions run in:`; type the name that `whoami` showed. When all is as it should be, you see one line:

```text
At this moment /opt/example/tea-stand (project tea-stand) uses Wideawake 0.2.0 from the administrator's folder, and its three scripts are that version's.
```

See that it names the folder you mean. The project's id after it is a word that a session can write.

**This yes is about this moment only.** A session can change the project back a second later, and the installer does not tell you. Ask again whenever you need to know.

The three scripts are `land`, `check` and `status` in your project's `scripts` folder. `main` is your project's main line of saved work. The installer does not look at your project's page of rules.

**If something differs,** you see one line for each difference, each starting `installer:`. Do not take a hash or a command from a session to make a line go away.

| The line says | What to do |
|---|---|
| `main of <project> says core_from: user` | The project runs the copy in the sessions' own account, not the administrator's. If you thought it had been moved, stop and find out why |
| `main of <project> names another hash than the installed <version>` | The project and the installed version do not agree. Ask your lead what changed. If nobody can explain it, stop |
| `the record of <version> does not name <project>` | Do [block 2](#block-2-install-a-version-each-version) with this version and this project's id |
| `scripts/<name> on main is not the one Wideawake <version> hands over` | Tell your lead: "Settle this project's scripts." It asks you a printed question: compare the hash in it with the published page, as in [the upgrade guide](upgrade.md), and answer `yes`. Find out who changed the script, then check again |
| `scripts/<name> in the folder is not the one Wideawake <version> hands over` | The file in the folder was changed, removed or replaced. Ask your lead to put it back as it is on `main`, then check again |

**If the installer cannot look,** it says why in one line.

| The line says | What to do |
|---|---|
| `not a full path: <text>` | Give the folder's whole address, starting with `/`, as you copied it |
| `not a folder: <path>` | The same. If the address is right, the sessions' account cannot reach the folder: check that you typed the name of the account that holds it |
| `<path> is not a git repository with a main branch` | Give the project's own folder, the one that holds `wideawake.yaml`, not a folder inside it. If it is that folder, its settings may send the project's scripts to another place: stop, and find out who changed them |
| `main of <path> is not one plain branch: …` | Often there is a second branch that is `main` in other letters, such as `Main`. The project's own scripts refuse too. Check once more: a landing at that very moment gives the same line. If it stays, ask your lead which branch it is and who made it, and have it put right before you go on |
| `could not read <path> as <name>` | The sessions' account cannot open it, or the file is far larger than it should be. Ask your lead why |
| `wideawake.yaml on main is missing or cannot be read` | Ask your lead to look at the project's `wideawake.yaml` |
| `Apple's developer tools are not installed: …` | Install them, as in [The tools](#the-tools) |
| A line that starts `git:` | Apple's tools are somewhere the installer does not trust. Find out why before you change anything |
| `Apple's git could not be run. …` | Do what the line says: open System Settings, General, Software Update and install what it offers for the developer tools, or open Xcode once and accept its terms. Then check again |
| `<version> is not installed` | If this project should be in the `system` form, do [block 2](#block-2-install-a-version-each-version) with that number. A project in the `user` form needs nothing |
| The installed version `is not what its record says`, or its record `cannot be read` | See "A damaged version" under [Other lines](#other-lines) |
| `the record of <version> names <name> as its administrator. …` | The account you typed installed this version itself, so it once had an administrator's rights. If your sessions run in it, [make a new account for them](#a-new-account-for-your-sessions). [Remove the version](#removing-a-version), then do [block 2](#block-2-install-a-version-each-version) from your administrator account, once for each project it named |
| A line that starts `Node:` | If this project should be in the `system` form: the Node this version was installed with is gone, or is no longer one the installer accepts, so the project's scripts stop too. Do [block 2](#block-2-install-a-version-each-version) again with this version and this project's id |

A line about a folder or file of the installer's own, such as `<path> can be written by its group or others`, is under [Other lines](#other-lines). A line about the account or its name is in [the first table above](#1-the-sessions-account-and-your-project).

## Removing a version

In your administrator account:

```sh
sudo /usr/local/lib/wideawake/installer remove 0.2.0
```

You should see which projects the version is installed for, then a question:

```text
Wideawake 0.2.0 is installed for tea-stand. A project still pinned to it stops working until it is installed again; the installer cannot see which are.
Type 0.2.0 again to take it away:
```

A project is **pinned** to a version when its `wideawake.yaml` names it. Type the number and press Return. You should see `Removed Wideawake 0.2.0.` Any other answer gives `installer: not removed`, and nothing changes. Once you have typed the number and pressed Return, Control and C no longer stops it.

In a project in the system form that is pinned to a removed version, `scripts/land`, `scripts/check` and `scripts/status` refuse until the version is installed again. For a damaged version, see [Other lines](#other-lines).

## Replacing the installer

Do block 1 from the guide of a newer release. You should see a line such as `Installer 1 is in place. It replaced installer 1.` A newer release may carry the same installer, so the number may be the same twice. Block 1 from an older guide, back to 0.2.0, puts that release's installer back. Never use the block of 0.1.0's guide.

No version can replace the installer by itself. Do not run the copy of it that sits inside a version's folder.

## Removing everything

This takes away the installer and every installed version. It cannot be undone, except by doing both blocks again. Projects in the system form stop working.

```sh
sudo rm -rf /usr/local/lib/wideawake
```

You should see nothing, or be asked for your password.

## What this does not protect against

- **A bad release.** The hash shows that you got what was published, not that it is good. Sessions write most of the code. A bad version runs as your sessions' account, not with an administrator's rights.
- **A bad installer on the first day.** Whoever publishes it, or takes over the publisher's GitHub account, gets full rights on every Mac that pastes block 1.
- **A command, link or hash that a session gave you.** No program can see where you got what you paste. A session can also show a false password prompt in its own account. Never type your administrator password there.
- **Anything that already runs in your administrator account.** It can wait for your next `sudo`.
- **An account that once had an administrator's rights** while sessions ran in it. See above.
- **Node itself.** The installer checks where Node sits, but not the other files Node loads. With Homebrew, your administrator account usually owns those.
- **A session that goes round the method.** It can still commit to `main` by hand, or run something else in place of your project's scripts. It can also put something else in place of Apple's git for those scripts, and `check` does not see that.
- **A session that gets in the way.** By changing files during an install, it can make the install hang or refuse. Control and C stops it.
- **macOS and its tools, GitHub, and whoever holds the Mac.**
