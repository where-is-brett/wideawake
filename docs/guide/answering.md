# Answering from your phone

For Wideawake 0.2.0, **which is not released yet.** You start with an open page that you can read. At the end you have answered one question on your phone, and a landing has put the answer on `main`: the one commit that takes it into your records. On Wideawake's records it is checked before that commit; with your own, after it.

**The signature is safe.** It is checked against a list of keys on your Mac that only the administrator can write. **The program that reads it and the landing that uses it are not yet.** Both run as your agent sessions' user, so a session can change them. Treat an answer from the phone as better than a note, and not as more than that. [Step 11](#11-what-it-does-not-hold-against) says what that leaves open.

**Nobody has walked steps 2 to 7 for real.** The steps are written and not walked on a real Mac, and answering from the phone is not offered yet. They follow the code and Cloudflare's documentation. The installers are tested on made-up folders. If a screen differs from this page, stop and find out why.

A step marked **[account]** acts on your Cloudflare account. A step marked **[admin]** is done in your administrator login. Do both yourself. Give neither to an agent session.

## 1. What you need

- A page that is online and shows your questions: steps 1 to 11 of [a dashboard of your own](dashboard.md).
- Two accounts on the Mac. One is where your sessions run: here it is `owner`. The other is an administrator account that no session runs in.
- Claude Code in the account `owner`, for the job that wakes your lead.
- Records that the answers can be written into: [Wideawake's records](records.md), or your own with a part of your adapter (step 8).

These jobs serve one project for each Mac. Setting up a second one here replaces the first: its lists are no longer sent and its answers no longer fetched.

**With one account for everything, this is not a protection.** A session could change the shell that you type into, and so the installer of step 6.

**`owner` must be a standard account, not an administrator.** An administrator's sessions could get at what only the administrator should change, and what this page says about the list would not be true. `id -Gn owner` prints the account's groups, and the word `admin` must not be among them. If it is, take away its right to administer the Mac, in System Settings, **Users & Groups**, from the other account. Then restart.

As in the dashboard guide, `shop` is the project, `dash.shop.example` the page, `example-team` the team name. Every command is run in your project's folder, here `/Users/owner/dashboard`, unless a step says that it is run in the administrator login. If your records are in another repository, step 9 says what is run there.

Use one time zone everywhere. This page writes `Europe/Paris`. It stands in your adapter, in `DAY_TIME_ZONE` of `deploy/wrangler.toml`, in the settings file of step 4, after `--zone` in step 6, and in `time_zone` of your project file if it has one.

**It worked when** your page shows a question, and you can sign in to the administrator account.

## 2. Make the answer tables **[account]**

In your sessions' account. From here on you run the deploy tool from your project's folder, so first look.

**The look before a deploy.** Do it before every use of the deploy tool. Sessions can write this folder, and the tool runs what lies in it. Look at the folder itself: git can be told to hide a change.

- What is there:

```bash
ls -A . deploy
```

It may show only `.git`, `.gitignore`, `.wrangler`, `adapters`, `deploy`, `node_modules`, `package.json`, `package-lock.json`, `tsconfig.json` and `work.json`, and in `deploy` only `.wrangler`, `mac` and `wrangler.toml`; beside these only files of your own that you know. Never `.env`, `.env.` with anything after it, or `npm-shrinkwrap.json`: the deploy tool reads the first two, and npm puts the third before the lock file.

- Two files, whole, and `cat -v .npmrc` too if there is one (these guides make none):

```bash
cat -v package.json deploy/wrangler.toml
```

`package.json` holds only `name`, `private`, `type`, `dependencies` and `devDependencies`: `wideawake` at the release address, `wrangler`, `typescript` and `@types/node`, and no `scripts`, `bin`, `workspaces` or `overrides`. `deploy/wrangler.toml` holds only the lines of the dashboard guide and of these steps.

- The lock file is long. This prints each entry from elsewhere than npm's registry, and `wideawake` if it is not the release. It must print nothing, and no error:

```bash
node -e 'const p = require("./package-lock.json").packages; for (const k of Object.keys(p)) { const r = String(p[k].resolved); if (k && (k === "node_modules/wideawake" ? r !== "https://github.com/where-is-brett/wideawake/releases/download/v0.2.0/wideawake-0.2.0.tgz" : !r.startsWith("https://registry.npmjs.org/"))) console.log(k, r); }' | cat -v
```

- Its sum:

```bash
shasum -a 256 package-lock.json
```

Note it on paper (its first and last eight characters are enough) or in the administrator account. From the second time on it must be the same, unless you changed a package. If anything is not as said here, stop.

Then put back the packages that the lock file names, and sign in: **[account]**

```bash
npm ci
```

```bash
npx --no-install wrangler login
```

```bash
npx --no-install wrangler d1 execute wideawake-shop --remote --file node_modules/wideawake/site/schema-answers.sql --config deploy/wrangler.toml --yes
```

It adds tables beside those of the dashboard guide's step 7. It is safe to run again.

**It worked when** this prints a table that names `pending_key`:

```bash
npx --no-install wrangler d1 execute wideawake-shop --remote --command "select name from sqlite_master where name = 'pending_key'" --config deploy/wrangler.toml --yes
```

Sign out, also if you were signed in from before: **[account]**

```bash
npx --no-install wrangler logout
```

**The deploy tool stays signed in** until you sign it out, and any program of `owner`'s can use it, to deploy a page of its own. So in every step: the look, `npm ci`, sign in, the work, sign out, with nothing in between that takes your attention elsewhere.

## 3. Give the Mac its token **[account]**

The Mac's jobs sign in to your page with a token of their own.

**What the token can do:** replace what the page shows, read messages, answers and waiting approvals, post replies, settle items, and tell the page what became of an answer, truly or not. **What it cannot do:** give an answer, register a passkey, or make anything count. Any program that runs as `owner` can use it: [the threat model](../design/threat-model.md#what-the-gate-does-not-stop). If it may have been seen, see [replacing keys](replacing-keys.md#the-macs-token-for-the-dashboard).

First make your own copy of the release, in the administrator login: step 4, first part. Sessions cannot write that copy.

1. In a browser that no session drives, open Cloudflare's **Zero Trust**, **Access controls**, **Service credentials**, **Service Tokens**, and **Create Service Token**. Name it `shop-mac` and choose how long it lasts. After that time it stops working.
2. Cloudflare shows a **Client ID** and a **Client Secret**. **It shows the secret only this once.** Keep the page open.
3. In a Terminal window of the account `owner` that no session drives:

```bash
/bin/zsh -f <your admin home>/wideawake-release-0.2.0/mac/keychain-prompt
```

It begins with this line, and then asks. If it asks for anything else, stop and type nothing.

```text
This asks for exactly two values: "Key id" and "Key secret".
```

Paste the Client ID, then the Client Secret. Then copy some other word, so the secret leaves the clipboard. Close the Cloudflare page.

| It says | Do this |
|---|---|
| `<item>: stored`, twice | Go on |
| `not stored: a value is not the right shape` | Delete the token at Cloudflare and begin again |
| `<item>: not stored` | Nothing was kept for that item. Run it again |

If the account `owner` cannot read your administrator's copy, run `node_modules/wideawake/mac/keychain-prompt`, but first compare the two with `/usr/bin/shasum -a 256`. If they differ, stop.

Which command depends on the courier's settings file (step 4). With a `host=` line, the courier reads the two items that the command above stores, also where the project stands in a machine list for another reason. With a `list=` line, it reads two items of each project's own: run this in place of the command above, with the project's id and the path that the `list=` line names:

```bash
/bin/zsh -f <your admin home>/wideawake-release-0.2.0/mac/keychain-prompt --project shop --list /usr/local/etc/wideawake/machine
```

**The list decides where the key is sent.** The programs send it to the site the list names. So a list that sessions can write lets a session send the key to another site; a list owned by root, in a folder sessions cannot write, and neither can they write any folder above it, does not. Any program of `owner`'s can read the keychain item itself anyway, as [the threat model](../design/threat-model.md#what-the-gate-does-not-stop) says. Before it asks, the command names the project's page. If that is not your page, type nothing.

With a project's id the command can also say this:

| It says | Do this |
|---|---|
| `not stored: the machine list is refused` | Check the path, and that the list is a plain file, of root or of `owner`, that no other account can write. Run it again |
| `not stored: the project is not in the list once, with one repo line and one site line` | Check the id, and mend the list. Run it again |
| `not stored: the keychain shows no key for the project <id> now. Run this command again.` | Run it again |
| `not stored: part of a key for <id> may still be in the keychain. Run this command again.` | Run it again |

4. In Zero Trust, **Access controls**, **Applications**, make a second **Self-hosted and private** application, name it `shop-mac-routes`, and give it the public hostname `dash.shop.example` with the path `mac`. Cloudflare applies the more specific application to the addresses under that path.
5. Give it one policy. Action: **Service Auth**. Under **Include**, the selector **Service Token**, the value `shop-mac`. Add no other policy.
6. Open it with **Edit**, and under **Additional settings** copy the **Application Audience (AUD) Tag**. It is not a secret.
7. Under `[vars]` in `deploy/wrangler.toml`, add the first two lines, with your tag between the quotes, and change the third, which is there:

```toml
MAC_ROUTES = "on"
ACCESS_AUD_MAC = ""
DAY_TIME_ZONE = "Europe/Paris"
```

The dashboard guide left the zone at UTC, and the site counts days by it. With a zone unlike your Mac's, the Mac can refuse an answer: near midnight, or all evening west of UTC. `MAC_ROUTES` opens the addresses that the Mac's jobs use, and `ACCESS_AUD_MAC` is the tag. Settings go into this file, not on the deploy line: a later plain deploy would drop a setting that only a deploy line gave. A secret stays.

Your adapter takes the same zone. In `adapters/shop/index.ts`, set `timeZone = 'Europe/Paris'`.

8. Commit both files, and do [the look before a deploy](#2-make-the-answer-tables-account). Copy the Client ID now.
9. Put back the packages, sign in, give the site the Client ID, which Cloudflare still shows in its list of service tokens, deploy, and sign out, one straight after the other. **[account]**

```bash
npm ci
```

```bash
npx --no-install wrangler login
```

```bash
npx --no-install wrangler secret put MAC_KEY_ID --config deploy/wrangler.toml
```

```bash
npx --no-install wrangler deploy --config deploy/wrangler.toml
```

```bash
npx --no-install wrangler logout
```

**It worked when** no line of this begins with FAIL or UNCHECKED. Put your `/mac` tag in the place of `<mac-aud>`:

```bash
bash node_modules/wideawake/deploy/h2-machine.sh --mac-aud <mac-aud> dash.shop.example example-team.cloudflareaccess.com
```

The line for the address that ends in /mac/waiting passes in two ways. One that says `403 from Access` shows that your new application answers there. One with `(302)` shows only that something of Cloudflare's stands in front, and step 4 then shows whether the token gets through. If a line begins with FAIL, stop and go through 4 to 9 again. If that line says status 401, look in the new application for an option that answers 401, and turn it off.

## 4. Put the jobs on your Mac **[admin]**

Two jobs run by themselves: the courier carries lists and answers, and the wake tells your lead that something waits.

**Your own copy of the release.** In the administrator login, paste this. It names the release's tag in full, because a branch with the same name would otherwise win:

```bash
cd ~ && /usr/bin/git init -q wideawake-release-0.2.0 && cd wideawake-release-0.2.0 && /usr/bin/git fetch -q https://github.com/where-is-brett/wideawake.git refs/tags/v0.2.0:refs/tags/v0.2.0 && /usr/bin/git checkout -q refs/tags/v0.2.0
```

You now have `~/wideawake-release-0.2.0`, which sessions cannot write.

**Your three files.** In your sessions' account, write them into your project's folder. Put your own numbers and names in: `id -u` in that account prints the `uid`.

**`deploy/mac/settings`**

```
uid=501
user=owner
home=/Users/owner
base=/Users/owner/wideawake/shop
host=dash.shop.example
claude=/Users/owner/.local/bin/claude
zone=Europe/Paris
```

`base` ends in `wideawake/` and your project's name. `claude` is always that file under `home`.

The other two, then commit all three:

**`deploy/mac/courier.plist`**

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.wideawake.courier</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string><string>-i</string><string>PATH=/usr/bin:/bin:/usr/sbin:/sbin</string>
    <string>HOME=/usr/local/libexec/wideawake/empty</string>
    <string>/bin/zsh</string><string>-f</string><string>/usr/local/libexec/wideawake/courier</string>
  </array>
  <key>WorkingDirectory</key><string>/usr/local/libexec/wideawake/empty</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
```

**`deploy/mac/wake.plist`**

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.wideawake.wake</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string><string>-i</string><string>PATH=/usr/bin:/bin:/usr/sbin:/sbin</string>
    <string>HOME=/usr/local/libexec/wideawake/empty</string>
    <string>/bin/zsh</string><string>-f</string><string>/usr/local/libexec/wideawake/wake</string>
  </array>
  <key>WorkingDirectory</key><string>/usr/local/libexec/wideawake/empty</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
  <key>WatchPaths</key><array><string>/Users/owner/wideawake/shop/spool/flag</string></array>
</dict>
</plist>
```

```bash
git add deploy/mac/settings deploy/mac/courier.plist deploy/mac/wake.plist
```

```bash
git commit -m "Wideawake: the Mac's three files"
```

**Read the hashes.** In the administrator login:

```bash
/bin/zsh -f ~/wideawake-release-0.2.0/mac/install/wideawake-install --hash-only /Users/owner/dashboard
```

It prints six lines, each a hash and the place the file goes to, and then `overall <hash>`. Nothing is installed.

The first three lines are the courier, the wake and `empty-mcp.json`. **For a project like this they are read from `node_modules` in your project's folder, which a session could have changed.** Compare them with your own copy:

```bash
/usr/bin/shasum -a 256 ~/wideawake-release-0.2.0/mac/courier/courier ~/wideawake-release-0.2.0/mac/courier/wake ~/wideawake-release-0.2.0/mac/courier/empty-mcp.json
```

**If one of the three hashes differs, stop. Do not install.** Something changed a program that will run by itself. Find out what and when before you go on.

**Copy your own three files** into a folder that sessions cannot write. A session could change them while you read them where they are.

```bash
mkdir -m 700 ~/wideawake-three
```

```bash
cp /Users/owner/dashboard/deploy/mac/settings /Users/owner/dashboard/deploy/mac/courier.plist /Users/owner/dashboard/deploy/mac/wake.plist ~/wideawake-three
```

**Read the copies** by eye. Sessions wrote them, so `-v` shows any hidden control character instead of letting it act. They must be what you wrote above, and nothing more.

```bash
cat -v ~/wideawake-three/settings ~/wideawake-three/courier.plist ~/wideawake-three/wake.plist
```

**Compare them with lines 4, 5 and 6** that `--hash-only` printed, in this order:

```bash
/usr/bin/shasum -a 256 ~/wideawake-three/settings ~/wideawake-three/courier.plist ~/wideawake-three/wake.plist
```

**If one differs, stop.** Find out why, then remove `~/wideawake-three` and begin again at the hashes, the copies too.

**Install,** with the `overall` of the same printout: do not print a new one. Type its first 32 characters, or more, in the place of `<hash>`. It asks for your password.

```bash
/bin/zsh -f ~/wideawake-release-0.2.0/mac/install/wideawake-install /Users/owner/dashboard <hash>
```

| It says | Do this |
|---|---|
| `in place` | The files are installed |
| MISMATCH, then that nothing was put in place | A file changed since you read the hashes, or you mistyped. Remove `~/wideawake-three` and begin again at the hashes, the copies too |
| `refused: not a plain file: <path>` | A file is missing. Write it, and begin again at the hashes |
| `refused: a link at <path>` | A link stands where a file or folder must be. Install the package with npm, not pnpm |
| `will load at that account's next login` | Log in to the account `owner` |
| `disabled: <label> is disabled in launchd for uid <uid>…` | The job was switched off before, in launchd, the part of macOS that runs jobs. Run the line it prints under this one, in the account `owner` |

**Name your lead.** In your sessions' account, with the lead's name exactly as the app shows it. It can be up to 40 characters, in at most four words of letters, digits and hyphens, each beginning with a letter or digit, with one space between:

```bash
npx --no-install wideawake lead "Shop lead"
```

It prints nothing when it worked. A name that it refuses gets only the usage.

```bash
npx --no-install wideawake build
```

Build the list like this after every later install of the courier too: a list that the older courier had refused is then looked at again.

**It worked when**, a minute or two later, the courier's log has a line with `key=ok` and `display=sent`:

```bash
grep display=sent /Users/owner/wideawake/shop/log/courier.log
```

A run says `display=sent` once, when it sends. Later ones say `display=same`, which counts only after a `sent`. `display=status:` with any number but 000 is a refusal (000 means that the site was not reached, and the next run tries again): `display=status:403` or `waiting=error:403` when the Mac is not let in, 302 when the `/mac` application does not stand in front. Look at step 3, items 4 to 9. After 400, 404, 409, 413 or 422 that list is not sent again: mend what is wrong, then run `wideawake build` again. `display=refused:` with `:late` at its end means that the Mac was too busy to check the list in time. The courier tries it again at the next two runs, then after pauses of 2, 4, 8, 16 and 30 minutes, and every 30 minutes from there on; in a pause it says `display=late:` and how often it was late. Every new `wideawake build` ends the pause, also when the questions are the same, because the time of the build is in the list. `key=missing` means the token is not in the keychain. No line at all: the `uid=` of your settings file must be what `id -u` prints for `owner`; `/bin/zsh -f /usr/local/libexec/wideawake/courier --check-settings /usr/local/libexec/wideawake/settings` must say `ok`; then log in to `owner` once.

From now on the courier sends the list, so the dashboard guide's `push` line is no longer needed.

## 5. Make your passkey **[account]**

1. In `deploy/wrangler.toml`, under `[vars]`: Add or change these five lines. Leave every other line under `[vars]` as it is. Keep your tag from step 3.

```toml
MAC_ROUTES = "on"
ACCESS_AUD_MAC = ""
SITE_HOST = "dash.shop.example"
REGISTRATION = "on"
ANSWERS = "off"
```

`SITE_HOST` is your page's name, the same as `host=` in step 4. With `REGISTRATION` and `ANSWERS` both `on`, the site does neither.

2. Commit, do [the look before a deploy](#2-make-the-answer-tables-account), and deploy, signing out at once: **[account]**

```bash
npm ci
```

```bash
npx --no-install wrangler login
```

```bash
npx --no-install wrangler deploy --config deploy/wrangler.toml
```

```bash
npx --no-install wrangler logout
```

3. On your phone, open the page. Sign in. Press **Register this phone**, then **Register**, and confirm with your face, finger or code.

The phone shows `Registered. Your key's fingerprint:` and 20 characters. **This is the code that the installer of step 6 asks for. Keep the screen open.** If you close it, register again.

Under it the phone says "If the installer on the Mac asks for the code your phone shows, type this one in by hand." **Do not compare it with something on the Mac instead.** A session may have written what the Mac shows, so two screens that agree tell you nothing. The installer works out the key's code itself and holds yours against it.

The code comes from the page that was deployed. If that page was ever not yours, replace the key too ([step 12](#12-replace-a-key-or-a-lost-phone-account-admin)).

**It worked when** the phone shows the code, and two minutes later the courier's log line holds `pending=1`.

## 6. Put the key on your Mac **[admin]**

In your sessions' account, save what the command prints where the administrator can read it:

```bash
npx --no-install wideawake answer-key > /Users/Shared/answer-key.txt
```

If it says `no pending key: register first, then wait for the courier`, wait a minute and run it again. After a second registration, the old key can still be there: wait two minutes after the last one before you save the file.

Now switch to the administrator login, and show the file. A session wrote it, so `-v` shows any hidden control character instead of letting it act in your terminal:

```bash
cat -v /Users/Shared/answer-key.txt
```

You need one thing from it: the 122 characters between the quotes after `"spki":`. Copy them.

**Run the installer by its own path, with `sudo`, from the unpacked release file or a clean checkout**, here your own copy of step 4. **Never from a folder that a session works in, and never from `node_modules`.** It runs as root and writes the list that every check rests on.

```bash
sudo ~/wideawake-release-0.2.0/mac/install/answer-keys-install --project shop --zone Europe/Paris --sessions-user owner
```

`--sessions-user` is the account that your sessions run in. Before it asks anything, it shows the project, the file, the keys there are, and this line:

```text
zone: <zone>, where today is <day>
```

If that is not your project's zone, stop it with Ctrl-C and give yours after `--zone`.

Then it asks two questions. First:

```text
The code your phone shows, typed by hand:
```

**Type the code from the phone. Never read it off the Mac's screen.** The saved file holds the same 20 characters, and a session can write that file. Press Return. Then:

```text
The public key, the 122 characters after "spki": that "wideawake answer-key" prints:
```

Paste the 122 characters, and press Return.

| It says | Do this |
|---|---|
| `refused: this is not the key your phone made` | The key you pasted is not your phone's. If you registered twice, save the file again after two minutes and run it once more. If it still says so, **stop**: something on the Mac changed what you copied |
| `refused: that is not a code of 20 characters` | Run it again and type the code once more |
| `refused: that is not a public key` | Copy the 122 characters only, without the quotes |
| `refused: more than one line was pasted` | Answer one question at a time |
| `refused: this is answered by hand, in a terminal` | Run it in Terminal itself, not through another program |
| `refused: the sessions' user is the one who runs this` | Run it in the administrator login, and name your sessions' account |
| `refused: the sessions' user is not a user of this Mac` | Give the account's short name |
| `refused: <path> can be changed by others` | Run your own copy, in a folder that only you and root can write |
| `refused: this installer does not run from a project's node_modules` | Run your own copy |
| `refused: <path> lies on another disk` | Your home folder is not on the Mac's own disk. See the end of this step |
| `refused: this key is already in the list` | It is in already. If you ended it, make a new passkey: step 5 |
| `refused: the present key already has a last day` | That day has not come yet. Wait for it |
| `refused: the last key begins after today` | The zone or the Mac's date is wrong |

**It worked when** it ends with these lines:

```text
today: <day> (<zone>)
key <code>  from <day>
in force: <code>
ANSWER_KEY, to put as a secret (one line):
```

The code must be the one on your phone. The line under the last one is what the site needs. You copy nothing: step 7 takes the same thing from the list itself.

**A home folder on another disk.** `sudo /usr/bin/install -d -o <your admin name> -m 755 /Library/wideawake-release` makes a folder of yours on the Mac's own disk. Put the copy of step 4 there and run the installer from it.

## 7. Switch answering on **[account]**

1. In `deploy/wrangler.toml`, under `[vars]`: Add or change these five lines. Leave every other line under `[vars]` as it is. Keep your tag.

```toml
MAC_ROUTES = "on"
ACCESS_AUD_MAC = ""
SITE_HOST = "dash.shop.example"
REGISTRATION = "off"
ANSWERS = "on"
```

2. Commit, and do [the look before a deploy](#2-make-the-answer-tables-account). Then check that the list of step 6 is there:

```bash
ls -l /Library/Wideawake/shop/answer-keys.json
```

The line it prints must show `root` as the owner. If it says `No such file or directory`, or shows another owner, stop: go back to step 6. Without the file, the line below would give the site an empty list. `ls -l` does not show whether the last key has ended, so run step 7 right after step 6.

3. In your sessions' account, one straight after the other: put the packages back, sign in, give the site the key that is now last in your list, deploy, and sign out. **[account]**

```bash
npm ci
```

```bash
npx --no-install wrangler login
```

```bash
printf '[%s]' "$(tail -n 2 /Library/Wideawake/shop/answer-keys.json | head -n 1)" | npx --no-install wrangler secret put ANSWER_KEY --config deploy/wrangler.toml
```

```bash
npx --no-install wrangler deploy --config deploy/wrangler.toml
```

```bash
npx --no-install wrangler logout
```

The `printf` line takes the key from the list itself, which only the administrator can write and everyone can read, so nothing passes through a shared folder. It is the same thing as the line the installer printed. It is your public key, not a secret value. It asks nothing, and says `Success! Uploaded secret ANSWER_KEY`.

4. Remove the file of step 6:

```bash
rm /Users/Shared/answer-key.txt
```

**It worked when** your page, opened again, shows **Open with Face ID**, and opens.

## 8. Say which questions the phone may answer

The phone answers only what your adapter says it may, and the Mac reads each question again from `main`.

Take one of the two paths.

### On Wideawake's records

This is the whole adapter. It replaces the one of the dashboard guide:

**`adapters/shop/index.ts`**

```ts
import { join } from 'node:path';
import { recordsAdapter } from 'wideawake/records';

export const { timeZone, build, answers, defaultRepo } = recordsAdapter({
  id: 'shop',
  timeZone: 'Europe/Paris',
  // The repository that holds the records. Without this line `wideawake answers` does not know where to read.
  defaultRepo: join(import.meta.dirname, '..', '..'),
});
```

If your records are in another repository, `defaultRepo` names it, such as `'/Users/owner/shop'`. The `id` is the project's `project:` in `wideawake.yaml`.

Run `npx --no-install tsc`, which says nothing when the types fit. Then build, and commit the adapter:

```bash
npx --no-install wideawake build
```

| It says | Do this |
|---|---|
| `the project file's id is "<id>", and this adapter's is "<id>"` | Give both the same id |
| `the project file's time_zone is "<zone>", and this adapter's is "<zone>"` | Give both the same zone |
| `not a project on the core at main: <problem>` | With `wideawake.yaml: is missing` as the problem, there are no records on `main` yet: set them up as [set-up](set-up.md) says |

**It worked when** the build prints `display.json sha256`, and a few minutes later the phone shows a question with answers to tap. Read what stands after the sha256 line. What the list could not show is named there, as `<id>: left out: <reason>`, or with `a question whose name cannot be shown` for the id. Problems in the records are only counted, first: `1 problem in the records: …`. Of more than 20 lines you see 20, then `20 of <n> shown`.

### With records of your own

This is a whole adapter for the shop of the dashboard guide and its `work.json`. It offers each question for a tap, with the field `by`, and has the part `answers`. An answered question gets an `answer` in `work.json`, and then it no longer waits: `build` and `entryAt` both ask `waits`.

**`adapters/shop/index.ts`**

```ts
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { commitOfMain, type Adapter, type Field } from 'wideawake/adapter';

// work.json, as this adapter reads it.
interface Work {
  areas: { id: string; name: string; stages: string[]; stage: number; working: string; waitsOn: string }[];
  questions: { id: string; area: string; question: string; proposal: string; options: string[]; why: string; otherwise: string; asked: string; answer?: string }[];
}
type Question = Work['questions'][number];

export const timeZone = 'Europe/Paris';
export const defaultRepo = join(import.meta.dirname, '..', '..');

const git = (repo: string, args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const workAt = (repo: string, commit: string) => JSON.parse(git(repo, ['show', `${commit}:work.json`])) as Work;
const waits = (q: Question) => q.answer === undefined;
// The one question with this id, answered ones counted; none when the id stands twice.
const one = (work: Work, id: string) => {
  const [q, ...others] = work.questions.filter((x) => x.id === id);
  return others.length === 0 ? q : undefined;
};
// What the record holds once a question is answered.
const written = (text: string, day: string) => `${day}: ${text}`;

const fields = (q: Question): Field[] => [
  { name: 'question', text: q.question },
  { name: 'proposal', text: q.proposal },
  ...q.options.map((text): Field => ({ name: 'option', text })),
  { name: 'why', text: q.why },
  { name: 'otherwise', text: q.otherwise },
  { name: 'meanwhile', text: '' },
  { name: 'context', text: '' },
  { name: 'purpose', text: '' },
  { name: 'asked', text: q.asked },
  { name: 'by', text: 'tap' },
];

export const build: Adapter['build'] = ({ repo, now }) => {
  const commit = commitOfMain((args) => git(repo, args));
  const work = workAt(repo, commit);
  const twice = work.questions.find((q) => one(work, q.id) === undefined);
  if (twice) throw new Error(`more than one question in work.json has the id ${twice.id}`);
  return {
    display: {
      format: 2,
      project: { id: 'shop', name: 'Shop' },
      built: { commit, at: now.toISOString() },
      vocab: { group: 'area', groups: 'areas', coordinator: 'the manager', answerPlace: 'the shop', looseGroup: 'Elsewhere' },
      groups: work.areas.map((a) => ({
        id: a.id, name: a.name, track: { stages: a.stages, current: a.stage }, working: a.working, waitsOn: a.waitsOn, news: [],
      })),
      items: work.questions.filter(waits).map((q, i) => ({ id: q.id, group: q.area, order: i + 1, answerAt: 'the shop', fields: fields(q), waiting: 0 })),
      decided: [],
      usage: null,
    },
  };
};

export const answers: Adapter['answers'] = {
  entryAt: ({ repo, commit, item }) => {
    const q = one(workAt(repo, commit), item);
    return q !== undefined && waits(q) ? { item, fields: fields(q), place: q.area } : null;
  },
  wordsFor: ({ answer: { text, day } }) => ({ answer: written(text, day), before: [] }),
  recorded: ({ repo, commit, answer: { item, text, day }, entry }) => {
    const q = one(workAt(repo, commit), item);
    return q !== undefined && q.answer === written(text, day) && JSON.stringify(fields(q)) === JSON.stringify(entry.fields);
  },
  restsOn: ({ repo, parent, commit, items }) => {
    const rest = (at: string) => {
      const work = workAt(repo, at);
      // The landed questions stay in, without their answer.
      return JSON.stringify({ ...work, questions: work.questions.map((q) => (items.includes(q.id) ? { ...q, answer: undefined } : q)) });
    };
    return rest(parent) === rest(commit) ? [] : ['another change in work.json'];
  },
};
```

An answered question keeps its id for good. `recorded` notices other words and a changed question, and `restsOn` any other change in `work.json`, not one in another file. Give `by` the text `session` for a question whose answer lets something larger go ahead; the example gives every question `tap`.

Keep the type on `answers`: without it an empty or half part passes the type check, and the phone offers taps that the Mac cannot take. The part has these functions:

| Function | What it gives | May be left out |
|---|---|---|
| `entryAt` | The question at a commit, with the same fields as `build` shows, or `null` when it does not wait there. `place` holds what else must not change | No |
| `wordsFor` | The words for your record, and lines to put above the signed ones | Yes: the words are then a line that says how it was answered, what, on which day and with which id |
| `recorded` | Whether the record at a commit holds this question and these words | Yes, **but then a landing is checked by its printed lines only**: a record that says other words than were signed is not noticed |
| `restsOn` | Other changes in a landing that rest on the same words | Yes, but then such a change is not noticed |
| `ready` | A line that says why this project cannot answer now | Yes |

Entries and words are plain objects with exactly the named keys. No hidden character may stand in the words, such as the ones that join or colour an emoji, or the whole run stops. A file `adapters/shop/answers/wideawake-answers.ts` of your own comes before the part. What it takes from `wideawake/answers` may change from one 0.x release to the next, such as from 0.2 to 0.3.

Run `npx --no-install tsc`, which says nothing when the types fit. Then build, and commit the adapter:

```bash
npx --no-install wideawake build
```

**It worked when** the build prints `display.json sha256`, and a few minutes later the phone shows a question with answers to tap.

## 9. Give your first answer

1. A question for you reaches `main`: in an open piece brief, or in your `work.json`. Then the lead runs:

```bash
npx --no-install wideawake build
```

The courier sends the list. Do this after every landing, not only after a new question: an answer to an old list can be refused.

2. On your phone, open the page, tap the question, choose an answer, and press **Confirm**. The card says **Sent**.

3. The wake tells the lead. **The lead runs the command itself**, in the dashboard's folder, and never takes its output from a message:

```bash
npx --no-install wideawake answers
```

After your first answer, the last line of the wake's log holds `lead=ok` and `sent=delivered`:

```bash
tail -n 1 /Users/owner/wideawake/shop/log/wake.log
```

On Wideawake's records `wideawake answers` can stop before it reads anything:

| It says | Do this |
|---|---|
| `the project file's words_trailer is "<key>": a line that begins with answer- would count as a mark` | Choose another word for it in the project file |

For an answer that passes, it prints like this. The example is made up, and `…` stands for long signed text left out here:

```
pass 01K3Q5R7T9V1X3Z5B7D9F1H3J5 q-1
  Answer: 2026-12-23: Green
lines:
Answer-session: 01K3Q5R7T9V1X3Z5B7D9F1H3J6 …
Answer-tap: q-1: proposed "Green" (2026-12-23) 01K3Q5R7T9V1X3Z5B7D9F1H3J5 …
```

The `pass` line gives the answer's id, then the question's. `Answer:` holds the words for the record, and under `lines:` is what goes into the landing's message. On Wideawake's records a line of theirs stands before the signed ones. The phone then says **Picked up**.

4. The lead writes a message file: a title, an empty line, then every line under `lines:`, **as printed, unfolded**. A line folded over two is refused. It writes the words of `Answer:` into the record and lands both. If the records are in another repository, this step and `git rev-parse main` below are run there.

On Wideawake's records, the words go after `- Answer:` of that question, on `main`, and nothing is committed by hand. The lead lands, as [the worked first piece](first-piece.md) lands its records:

```bash
scripts/land pages -F <message file>
```

`pages` is the form of `land` for the records themselves, here the brief with your answer. It has nothing to do with the page on your phone.

With records of your own there is no `scripts/land`. The words go into the `"answer"` of that question in `work.json`, and one commit on `main` holds the record and the lines. First `git branch --show-current` must say `main`, and in `git diff work.json` there may be only the answers that you land. The example refuses any other change in `work.json` in that commit, such as a new stage or an answer typed in a session, and for good, since the commit is on `main`. So do not let a tool rewrite the file. Then:

```bash
git commit -F <message file> -- work.json
```

**One landing, on the same day.** It holds the record and the printed lines, and nothing else that rests on those words. An answer more than seven days old at its landing is refused though it is real, and so is one split over two commits. A new rule in the same words as your tap lands in a commit of its own.

5. The lead takes the commit, and tells the command:

```bash
git rev-parse main
```

```bash
npx --no-install wideawake answers landed <commit> <id>
```

The id is the answer's, from the `pass` line, not the question's. `answers landed` is run in the dashboard's folder.

**It worked when** that prints nothing, and the phone says **Done**.

### When `wideawake answers` says something else

For a refusal the phone says **Not delivered**, and why.

| It says | What it means, and what to do |
|---|---|
| `not-recorded <id> changed` | The question on `main` is not the one you were shown. Answer the new one |
| `not-recorded <id> not-waiting` | The question no longer waits there |
| `not-recorded <id> kind` | The question no longer takes a tap. Answer it in a session |
| `not-recorded <id> signature` or `not-recorded <id> answer-signature` | A signature does not check out. Answer again |
| `not-recorded <id> session` | What you signed in with does not check out. Open the page again and answer |
| `not-recorded <id> retired-key` | No key on this Mac is in force for that day, or the site still holds the old one because step 7 was not done again. See step 12 |
| `not-recorded <id> not-on-main` | The page was built from a commit that is not on `main`. Build again, and answer again |
| `not-recorded <id> before-display` | The answer's day is before the page's. Check the Mac's clock and the zone |
| `not-recorded <id> behind` | The answer was given too long after the list it was made from. Build again, and answer again. The phone says so once `main` has a later commit, and not while another answer to the same question passes. With no later commit on `main`, check the Mac's clock and the zone |
| `not-recorded <id> too-old` | More than seven days passed, or the answer's day is after the Mac's: check the clock and the zone. Answer again |
| `not-recorded <id> outside-session` | The answer's day is outside the session it was signed in. Answer again |
| `not-recorded <id> text` | The words are not one of the question's answers |
| `not-recorded <id> barred` | The words cannot be recorded. Answer in a session |
| `not-recorded <id> answered` | The question has an answer already |
| `not-recorded <id> check-off` | Answers given with the check off do not count |
| `no answer keys on this Mac: <path>` | Step 6 has not been done for this project |
| `answer keys refused: <path> can be changed by others` | Someone changed who may write it. Stop, and find out who |
| `answer keys refused: not a key list` | The file was edited by hand. Stop, and find out how |
| `no host setting` | `deploy/mac/settings` has no `host=` line |
| `wideawake: which repository? Give --repo, or defaultRepo in the adapter` | Add `defaultRepo`, as in step 8 |
| `wideawake: which repository? Set defaultRepo in the adapter` | The same, for `answers landed`, which takes no `--repo` |
| `another wideawake answers run holds the lock; a lock left by a crash is removed by hand by the lead` | Wait. If no run is on, remove the folder `answers.lock` in the spool |
| `cannot read the repository` | The folder is not a git repository with a `main`, or is a linked worktree: name the main checkout in `defaultRepo` |
| `no answers command for this project` | Your adapter exports no `answers`, or its part has no `entryAt`: step 8. Run it in your project's folder |
| `cannot read the repository: it is shallow, run git fetch --unshallow` | Do as it says |
| `refused the landing lines` | The words cannot stand in a message. Answer in a session |
| `wideawake answers failed` | Run it again. If it stays, your adapter throws. On Wideawake's records it also does when `defaultRepo` is no git repository or has no `main` |

A refusal that the lead will not try again is sent to the phone with `npx --no-install wideawake answers refuse <id>`, with the answer's id. It refuses only an answer that fails its check.

| It says | What it means |
|---|---|
| `refused: that answer passes its check now` | Land it, or leave it |
| `refused: that answer has landed` | It is on `main` |

### When `answers landed` says something else

Except where the table says that it is not, the commit is on `main` by then, and the command cannot undo it. It names what it found and sends no "done" to the phone. **The person answers again, on a new question.** Once an answer was refused, a later landing of it is refused too.

| It says | What it means |
|---|---|
| `refused <id>` | The commit's message does not carry that answer's line. Was it folded? |
| `refused <commit>` | The commit is not on `main` |
| `refused <id> words missing` | A line that stood above the signed ones is not in the message |
| `refused <id> not as signed` | The record does not hold the question and the words that were signed |
| `refused <id> <reason>` | The reason of the table above. An id you did not name: the commit carries an answer line that does not check out. Look at what it changed |
| `refused <commit> also rests on these words: <what>` | The landing changed something else on the strength of your answer. Look at it |
| `not confirmed <id> <commit>` | Said by the next `wideawake answers`: the answer is on `main`, and no `answers landed` accepted it. Run `answers landed` for that commit and id now |

`not confirmed` is said once. If that run is stopped, it is lost. An answer that landed before any run had seen it is not named at all. A run may still owe the phone a refusal. Once that answer is on `main`, it is never sent. Then the line that `answers landed` printed is the only word of it.

## 10. What the phone does not take

On Wideawake's records a tap is offered only for a question that is all of these:

- in an open brief of kind `piece`, whose own file has no fault in its form (`scripts/status --check` shows each one);
- without a `Protected:` or a `Settles:` line;
- in a brief whose title is its name and nothing more, such as `# opening-hours` or `# Opening hours`, and whose `stream` and `feature` are names with no other words;
- in a brief with no other text outside its questions that the card does not show;
- with an `Asked:` that is a real day.

All others show on the page and are answered in a session. The reason: in the records, the words of one answer can carry other changes in the same landing, such as an agreed scope or a protected file, and the card does not show that yet.

**These rules go by a brief's kind and lines, not by its meaning.** "Go live?" as a question in a brief of kind `piece` gets a tap.

**They read only the brief itself, and not its other questions.** A sentence in another question, also one that your lead answered, or on a stream's page can say what your yes shall mean, and the card does not show it. Nor do they see a fault that only `scripts/status --check` finds, such as a feature that is not on the stream's page.

A question dated a day that has not begun where you are can be tapped, but the tap is refused. Set `time_zone` in the project file.

**It worked when** a scope or plan question on your phone shows no answers to tap.

## 11. What it does not hold against

This is the list for one Mac where your sessions run as `owner`. It is not a list of faults that a setting would fix. A session can still do these. Where it says "seen", `wideawake answers landed` or a later run names it, if the lead runs them honestly. With a part of your own, a reworded record is seen only with `recorded`, and another change only with `restsOn`.

- Deploy a page of its own while the deploy tool is signed in. Not seen.
- Change the question on `main` by a direct commit after the command said `pass`. Seen.
- Reword the question, or write other words than you signed, in the landing that answers it. Seen.
- Put another change under the words of a real answer: a new rule, a removed line. Seen.
- Say in another question or on another page what a yes shall mean. Not seen, and not on the card.
- Land a truly signed answer late, by giving the commit an earlier date than the day it was made. Not seen.
- Leave out `answers landed`, or say nothing of what it said. Seen once, for an answer that a run had picked up.
- Use an answer to a small question as your go-ahead for a piece's design. Not seen.
- Change the command itself, in `node_modules` or in your adapter. Not seen. The signed lines stay on `main`, so a clean copy with the same key list shows later which answers are real.
- Send your lead made-up output of the command. So the lead runs it itself.
- Write that you said yes, with no signature at all. Records are words, and words can be written.
- Change the page's code before you deploy it, so that it shows one thing and signs another. [The look before a deploy](#2-make-the-answer-tables-account) reads the files that decide what is sent, and `npm ci` puts the package back. It does not see a change made between the look and the deploy, nor what stands outside the folder: a changed shell start file or `~/.npmrc` of `owner`'s, or the `node`, `npm` or `npx` that the shell finds, any of which can change what is run and what the look prints. And the first look takes the lock file's names and versions as they stand. If the page was ever not yours, replace the key too.
- Hold back or delete an answer, or tell the phone a false result. This makes nothing count.

The installer does not check that `owner` is a standard account. If `owner` is an administrator, it installs all the same, and what this page says about the list does not hold.

One more thing goes the other way. **Any line on `main` that reads as the signed mark of a question ends every other answer to it**, also when that landing was refused or its signature is false. Nothing false is let in by it. A true answer is held up, and the person answers a new question.

The one who can add a key to the list is the one with your administrator password. Why the rest is open: [the threat model](../design/threat-model.md#what-the-gate-does-not-stop).

**It worked when** your lead's rules say that it runs `wideawake answers` itself.

## 12. Replace a key, or a lost phone **[account]** **[admin]**

**A lost phone.** First switch answers off at the site: set `ANSWERS = "off"` in `deploy/wrangler.toml`, commit, do [the look before a deploy](#2-make-the-answer-tables-account), and run `npm ci`, `npx --no-install wrangler login`, the deploy line of step 7 and `npx --no-install wrangler logout`. **[account]** End the phone's sign-in too. First sign the lost phone out of your mail, since the sign-in code goes there. Then, in **Zero Trust**, **Team & Resources**, **Users**, choose your user, then **Action**, **Revoke**. A session begun before may still count on the Mac for up to twelve hours, so keep the site off. Then, in the administrator login: **[admin]**

```bash
sudo ~/wideawake-release-0.2.0/mac/install/answer-keys-install --project shop --zone Europe/Paris --sessions-user owner --end
```

It asks nothing. It ends the key that is in force. A key put in that same day is taken out whole:

| It says | What it means |
|---|---|
| `The key put in today is taken out. Nothing signed with it counts.` | As it says |
| `no key is in force` | With no day after it: there was none to end |
| `no key is in force` | With a day after it: no new session counts from then. One begun before may count for up to twelve hours |
| `no key is in force` | With a day, after a key put in that day was taken out: nothing signed with that key counts |

Remove the old passkey in your password manager, on another device.

**A new key**, after a loss or by plan:

1. Do step 5 again. **[account]** Answers are off while the site is registering.
2. Do step 6 again. The installer ends the old key on the day the new one begins.
3. Do step 7 again. **[account]**
4. Remove the old passkey.

**It worked when** `--end` says that no key is in force, or the installer says that the new code is in force and a new question takes your tap.

The token of the Mac is replaced as [replacing keys](replacing-keys.md#the-macs-token-for-the-dashboard) says.
