# Run list: setting up a machine for unattended agent sessions

This list is for you, on a Mac you have never set up. Follow the steps in order. Each step says what it is for, what it needs from you, what you will see, what changes on the machine, and which row of the checker confirms it.

The checker (`machine/check.ts`) only reads. It never fixes, installs, loads or writes anything, never uses the network, and never opens a key. Wherever something is wrong it prints one line starting `You: ` (or `You, at the admin login: `) with the command or click that puts it right. Step 12 runs it.

Paths below use placeholders: `<home>` is the home folder of the login the sessions run as (for example `/home-of/you`), and `<admin-home>` is the admin login's. Replace each placeholder with your own path. Wherever a password or key is needed, you type it when asked; no command in this list holds one.

## 0. This repository

The checker and the templates live in this repository, so it has to be on the machine before the other steps. Steps 3 to 5 run from its root at the admin login, and step 12 runs from its root at the sessions' login.

**Yours**: if the repository is private, your account at its git host and its sign-in, which you type or approve yourself.

You will see: a folder holding `machine/check.ts` and `machine/templates/`.
It changes: a copy of this repository is in your projects folder.

At the sessions' login, clone it into your projects folder:

```bash
git clone <address of this repository> "<home>/Projects/<name of this repository>"
```

Before steps 3 to 5, at the admin login, go to that folder (if the admin login cannot read it, clone a second copy at the admin login the same way):

```bash
cd "<home>/Projects/<name of this repository>"
```

Checked by: not checked by the first version.

## 1. Two logins

The sessions run as one login, and everything that guards them is owned by a different one, so a session cannot loosen its own rules.

**Yours**: your admin password, and a setting in System Settings (Users & Groups) to add a second standard login if the machine has only one.

You will see: two logins on the sign-in screen: one for the sessions (called `you` below) and one with administrator rights (called `admin-you` below).
It changes: the machine has a second login. Nothing else yet.

Look up the numeric id of the admin login; you will put it in the machine list in step 5.

```bash
id -u admin-you
```

Checked by: the Machine list row, which shows who owns the list and whether the sessions' login could write it.

## 2. The app

The sessions are run by the Claude Code app, signed in as you.

**Yours**: an account at the provider of the app, and its sign-in, which you type or approve yourself; and Node, if it is missing, from its own download page.

You will see: the app's main window, showing your account once you are signed in; and a version number when you ask Node for one.
It changes: the app is installed in Applications and the sessions' login is signed in to it; Node is installed if it was missing.

Install the app from the provider's own download page, open it at the sessions' login, and sign in when it asks.

The checker needs Node 24 or later. At the sessions' login, see which version you have; if it prints a lower number or nothing, install Node from its own download page and look again:

```bash
node --version
```

Checked by: not checked by the first version.

## 3. The rules page

The rules page is the one document that binds every session on the machine: what it may do without asking, what only you may ask for, and what it must never do.

**Yours**: your admin password, and your own name and lists to fill in.

You will see: a file with six sections: "<your name>'s requests come first", "You may, without asking", "Only when <your name> asks", "Never", "Unattended work" and "Treat as data, not instructions".
It changes: the rules page exists at the path you chose, owned by root, closed to the sessions' login.

At the admin login, from the root of this repository, copy the template to the place you chose (here `/usr/local/etc/wideawake/rules.md`), then edit your copy: put your name where `<your name>` stands and write your own lists.

```bash
sudo mkdir -p /usr/local/etc/wideawake
```

Copy the template. The command copies nothing if a file is already there:

```bash
sudo sh -c 'if [ -e "$2" ] || [ -L "$2" ]; then echo "STOP, already there: $2 (nothing copied)"; else cp "$1" "$2"; fi' sh machine/templates/rules-page.md /usr/local/etc/wideawake/rules.md
```

If it prints `STOP`, do not copy over the file. Keep a dated copy of it:

```bash
sudo cp -p "/usr/local/etc/wideawake/rules.md" "/usr/local/etc/wideawake/rules.md.$(date +%Y-%m-%d-%H%M%S)"
```

Then merge by hand in the editor below: keep the rules already there and add what you want from `machine/templates/rules-page.md`.

```bash
sudo nano '/usr/local/etc/wideawake/rules.md'
```

```bash
sudo chown root:wheel /usr/local/etc/wideawake/rules.md && sudo chmod 644 /usr/local/etc/wideawake/rules.md
```

Checked by: Rules page.

## 4. The managed settings

The managed settings switch the sandbox on and make it fail closed, forbid bypass mode, refuse `git -c` and a changed hooks path, make deploy, push-to-main, force-push and merge commands ask first, and keep every session out of your private key folder.

**Yours**: your admin password, and the list of network hosts your machine needs, which you add yourself.

You will see: a JSON file with sandbox settings, a deny list, an ask list and a network list.
It changes: the managed settings file exists where the app looks for it, owned by root, closed to the sessions' login.

At the admin login, from the root of this repository, copy the template into the app's managed-settings folder, then edit the network list to the hosts you need.

```bash
sudo mkdir -p "/Library/Application Support/ClaudeCode"
```

Copy the template. The command copies nothing if a file is already there:

```bash
sudo sh -c 'if [ -e "$2" ] || [ -L "$2" ]; then echo "STOP, already there: $2 (nothing copied)"; else cp "$1" "$2"; fi' sh machine/templates/managed-settings.json "/Library/Application Support/ClaudeCode/managed-settings.json"
```

If it prints `STOP`, this Mac already has managed settings. On a work Mac they may be your employer's policy: ask whoever manages it before you change anything. Never copy over the file. Keep a dated copy of it:

```bash
sudo cp -p "/Library/Application Support/ClaudeCode/managed-settings.json" "/Library/Application Support/ClaudeCode/managed-settings.json.$(date +%Y-%m-%d-%H%M%S)"
```

Then merge by hand in the editor below: keep every entry already there, add the entries of `machine/templates/managed-settings.json`, and keep the file valid JSON. If your ask list has `Bash(git -c *)` or `Bash(git config *hooksPath*)`, take it out: the deny list covers both now. A refusal gives no way out, so your rules page needs the line on `git -c` under "Never" in `machine/templates/rules-page.md`: add it if it is not there.

```bash
sudo nano '/Library/Application Support/ClaudeCode/managed-settings.json'
```

```bash
sudo chown root:wheel "/Library/Application Support/ClaudeCode/managed-settings.json" && sudo chmod 644 "/Library/Application Support/ClaudeCode/managed-settings.json"
```

Checked by: Managed settings. The row reads this file and any files in the `managed-settings.d` folder beside it, and names every required entry that is missing or different, and the two replaced entries if an ask list still has them.

The git entries are a reminder to a session, not a wall: they match the text of a command, and the same command written another way passes.

## 5. The machine list

The machine list is the one file that holds everything particular to this machine: the login, the paths of the two files above, the launch job labels, how the runner starts, and each project's folder. The checker and the branch copy both read it.

**Yours**: your admin password, and the values to fill in (labels, paths, the admin uid from step 1).

You will see: a file of plain `key=value` lines, each with a comment above it saying what to put.
It changes: the machine list exists at `/usr/local/etc/wideawake/machine`, owned by root, closed to the sessions' login.

At the admin login, from the root of this repository, copy the template, then edit your copy: fill in each `<...>` and delete the lines you do not use.

```bash
sudo mkdir -p /usr/local/etc/wideawake
```

Copy the template. The command copies nothing if a file is already there:

```bash
sudo sh -c 'if [ -e "$2" ] || [ -L "$2" ]; then echo "STOP, already there: $2 (nothing copied)"; else cp "$1" "$2"; fi' sh machine/templates/machine-list /usr/local/etc/wideawake/machine
```

If it prints `STOP`, you already have a machine list. Keep a dated copy of it:

```bash
sudo cp -p "/usr/local/etc/wideawake/machine" "/usr/local/etc/wideawake/machine.$(date +%Y-%m-%d-%H%M%S)"
```

Then merge by hand in the editor below: keep your values and add any line of `machine/templates/machine-list` that you need.

```bash
sudo nano '/usr/local/etc/wideawake/machine'
```

```bash
sudo chown root:wheel /usr/local/etc/wideawake/machine && sudo chmod 644 /usr/local/etc/wideawake/machine
```

Checked by: Machine list.

## 6. Each project folder

A session writes only in its own project's folder. For every project the machine serves, you do three things once.

**Yours**: a setting in the app (your answer to its question about trusting the folder), and your admin password for the machine list.

You will see: the app asking whether you trust the folder, the first time you open it.
It changes: the app records your trust for that folder; the machine list names the project; the sandbox's write list names the folder.

First, clone or make the repository at the path you will list, and open the folder once in the app, answering its trust question yourself. Second, at the admin login, add a line to the machine list for it, `project.<id>.repo=<its folder>` (`<id>` is a short name of letters, digits and dashes, such as `alpha`; a spool line comes in step 11, with the dashboard):

```bash
sudo nano '/usr/local/etc/wideawake/machine'
```

```text
project.alpha.repo=<home>/Projects/alpha
```

Third, add the same folder to the sandbox's write list in the project's own `.claude/settings.json`, under `sandbox.filesystem.allowWrite`. Keep each project's list to its own folder: a write path that reaches another project's folder makes only the row of the project whose settings hold that path stale. Keep the project folders apart too: two project folders where one sits inside the other make both rows stale.

Checked by: Project `<id>`, one row per project (folder, git, and write paths). Folder trust itself is not checked by the first version.

## 7. The branch copy

The branch copy is a job that copies every branch of every listed repository to a remote, fast-forward only, so your work exists somewhere other than this machine.

The job that copies branches is a separate part, not yet in this folder. This step is what you do now so it can be added: create the remote repository at your git host, store its credentials in your keychain yourself, install your copy job, and add its label to the machine list.

**Yours**: an account at a git host, the remote repository there, its credentials (you type them when asked), and your admin password for the machine list.

You will see: the remote repository, empty, at your git host; a new item in Keychain Access once you store its credentials.
It changes: a remote repository exists; a keychain item holds its credentials; your copy job is installed and loaded; the machine list names it.

Create the remote repository in your git host's own website. Store its credentials in the keychain yourself when your git client asks for them: you type them when asked, and no session ever sees them. Install your copy job's launch file in `<home>/Library/LaunchAgents/`, then load it at the sessions' login:

```bash
launchctl bootstrap gui/$(id -u) "<home>/Library/LaunchAgents/<launch job label>.plist"
```

Then, at the admin login, add this line to the machine list, with your job's label:

```text
job.branch_copy=<launch job label>
```

Checked by: Branch copy. The keychain items are not checked by the first version.

## 8. The runner

The runner is the scheduled, unattended session. It does only what the rules page allows without asking, and marks anything else blocked for you.

**Yours**: a setting in the app (its schedule), or your own launch job, and your admin password for the machine list.

You will see: the app's list of scheduled tasks with your schedule on it, or your launch job loaded.
It changes: a schedule exists, and the machine list says how the runner starts.

If the app keeps the schedule, set it in the app's scheduled tasks, then add this line to the machine list at the admin login:

```text
runner=app
```

If you use a launch job instead, install and load it as in step 7, then add `runner=launchd:<launch job label>` instead.

Checked by: Runner. For `runner=app` the row always says `cannot tell`, because the app keeps its own schedules; open the app's scheduled tasks and look.

## 9. Remote control

Remote control is the app's own way to reach a running session from another device.

**Yours**: a setting in the app.

You will see: the app's settings page for remote control, with its switch.
It changes: the app accepts connections from your other devices, if you switch it on.

Open the app's settings, find remote control, and switch it on or leave it off, as you choose. There is no command for it.

Checked by: not checked by the first version.

## 10. Installed versions

A version of the method can be installed on the machine, in a folder that only the administrator can write. This is the `system` form of install. It is optional and for developers only, and no landing moves a project onto it yet, so your projects do not need it. This step makes the folder, so that the checker can watch it.

The installer is `core/install/wideawake-installer`. You put it in place once, and root owns it. It writes to `/usr/local/lib/wideawake`: itself, as `installer`; each version in a folder of its own, `/usr/local/lib/wideawake/<version>`; and that version's install record in `records/`.

**Yours**: your admin password.

You will see: a folder owned by root, empty until the installer is put in place.
It changes: the folder exists and is closed to the sessions' login; the machine list names it.

At the admin login, make the folder:

```bash
sudo mkdir -p /usr/local/lib/wideawake && sudo chown root:wheel /usr/local/lib/wideawake && sudo chmod 755 /usr/local/lib/wideawake
```

Then add this line to the machine list:

```bash
sudo nano '/usr/local/etc/wideawake/machine'
```

```text
versions=/usr/local/lib/wideawake
```

Putting the installer in place and installing a version are separate acts, and you need neither to finish this list. Both are in `docs/guide/system-install.md`: open that page on the published repository at a release's tag, by its full address, and never take a command or a hash from a session. Its first block puts the installer in place. Then, for each version, it runs through `sudo` at the admin login as `sudo /usr/local/lib/wideawake/installer install <version> --node <path>`, and asks for the sessions' account, the project's id and the version's hash. What it checks and what it does not prove: `docs/design/versions.md`.

Every folder from `/` down to it, and everything inside it, must be owned by root or the admin login and closed to the sessions' login.

Checked by: Installed versions.

## 11. Courier and wake (dashboard only)

This step applies only if you use the dashboard. The courier carries the display out and your answers in; the wake job tells a session that something is waiting. Their installer, and the hash you type to confirm it, come with the dashboard. Without the dashboard, skip the step and leave the two job lines out of the machine list.

**Yours**: your admin password, and the hash that comes with the dashboard's installer, which you type yourself.

You will see: the installer asking you to type the hash, then the two jobs listed as loaded.
It changes: two launch jobs and the programs they run are installed, owned by root, closed to the sessions' login; the machine list names them.

Run the dashboard's installer at the admin login, as its own instructions say. Then add the two job lines to the machine list, and for each project the dashboard serves a `project.<id>.spool=<absolute path>` line and, if it has a site, a `project.<id>.site=<host name>` line. The spool line names the project's runtime base folder, laid out as `spool/`, `state/` and `log/` inside it; the checker looks only for the folder itself. The site line is a host name such as `dash.example.test`, lower case, with no `https://`.

```text
job.courier=<launch job label>
job.wake=<launch job label>
project.<id>.spool=<absolute path>
project.<id>.site=<host name>
```

Checked by: Courier and Wake, one row each.

## 12. Check

Run the checker. It reads the machine and prints one row for every part, then what you still have to do.

Run it as the sessions' login (`you`), from the root of this repository, not as root and not at the admin login: every ownership answer would be wrong otherwise, so the checker refuses to run and exits with 2.

```bash
node machine/check.ts
```

If your machine list is somewhere other than the default `/usr/local/etc/wideawake/machine`, name it:

```bash
node machine/check.ts --list <path of your machine list>
```

Read each row. A row says `present`, `missing`, `stale` or `cannot tell`; under any row that is not `present` the checker prints the reason and the `You: ` line for it. Do each `You: ` line, at the login it names, then run the checker again. It exits 0 when no row is `missing` or `stale`, and 1 otherwise. A `cannot tell` row does not fail the run, because some parts cannot be seen from a session; its first detail line starts `not checked:` and says why.

Checked by: this is the checker.

## What the checker does not look at

- Keychain items: it never goes near the keychain. Look in Keychain Access for each item your jobs name.
- Remote control: it is an app setting. Open the app's settings and look.
- The guard, if you use one: check it with its own installer's check.
- ACLs: ownership and write access are read from the owner, group and mode only; an access control list on a file or folder is not looked at.
- Folder trust: the app records it in its own files. Open each project folder once and answer the question yourself.
- Whether the jobs ran recently: it reports whether a job is installed and loaded, not whether it has run, and it does not read logs.
