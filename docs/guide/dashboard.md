# A dashboard of your own

For Wideawake 0.2.0, the first version with a package. Steps 1 to 4 and the part "Your own records" were walked on a made-up project, with a package file made ahead of the release. **Steps 5 to 11 have not been walked yet**, apart from the dry run: they need a Cloudflare account.

You start with an empty folder. At the end your phone shows a private page with the questions that wait on you.

**The page you get here is read-only.** It shows what you last sent it, and you answer where you do today. Answering on the phone is not offered yet; [answering from your phone](answering.md) has its steps, which nobody has walked on a real Mac.

A step marked **[account]** acts on your Cloudflare account. Do those yourself; do not give them to an agent session.

## What you need

- A Mac with git and Node 26 or later. `node --version` tells you.
- A Cloudflare account. **[account]**
- **A domain of your own, active on that account.** The page gets a name under it. A domain costs money, unless you have one. **[account]**
- A phone, and an email address you can read on it.

The free plans are enough. Cloudflare still asks for payment details when you first open Zero Trust, its sign-in service, on the Free plan too.

The guide uses a made-up shop. Replace these wherever you see them:

| In this guide | Yours |
|---|---|
| `shop` | A short name for your project: lowercase letters, digits and `-` |
| `dash.shop.example` | The name of your page, under your domain |
| `example-team` | Your team name at Cloudflare, from step 5 |

The project's name must be the same in three places: the folder `adapters/shop/`, `id` in `adapters/shop/index.ts`, and `PROJECT` in `deploy/wrangler.toml`. The folder `~/wideawake/shop/` is then made for you. **No two dashboards on one Mac may have the same name**: the second one is refused, so that they cannot mix their records. And [answering from the phone](answering.md) serves one project for each Mac.

`wideawake-shop` is what Cloudflare calls your site and its store. You may keep it. If you change it, change it in `name` and `database_name` in `deploy/wrangler.toml`, and in the commands of steps 7 and 10. `Shop`, `the shop` and `the manager` in the adapter are only words: write what you like.

## 1. Make the folder

```bash
mkdir dashboard
```

```bash
cd dashboard
```

```bash
git init -b main
```

Every later command is run in this folder.

## 2. Write six files

Make each file with the content shown.

**`package.json`**

```json
{
  "name": "dashboard",
  "private": true,
  "type": "module"
}
```

**`.gitignore`**

```
node_modules/
.wrangler/
```

**`tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "types": ["node"]
  },
  "include": ["adapters"]
}
```

This one holds your records: the areas of your work, and the questions that wait on you.

**`work.json`**

```json
{
  "areas": [
    { "id": "counter", "name": "The counter", "stages": ["Plan", "Build", "Open"], "stage": 1, "working": "Painting the counter", "waitsOn": "The colour" }
  ],
  "questions": [
    {
      "id": "q-1",
      "area": "counter",
      "question": "Which colour for the counter?",
      "proposal": "Green",
      "options": ["Blue", "Leave it as it is"],
      "why": "Green paint is already in the shed.",
      "otherwise": "The counter opens unpainted.",
      "asked": "2026-12-20"
    }
  ]
}
```

`stage` counts from 0: here 1 is `Build`. An `id` starts with a lowercase letter or a digit, and holds only those and `.`, `_`, `#` and `-`.

This one is your **adapter**: the part that reads your records and turns them into the list the page shows. Later you change it to read whatever you really keep.

**`adapters/shop/index.ts`**

```ts
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { commitOfMain, type Adapter, type Field } from 'wideawake/adapter';

interface Work {
  areas: { id: string; name: string; stages: string[]; stage: number; working: string; waitsOn: string }[];
  questions: { id: string; area: string; question: string; proposal: string; options: string[]; why: string; otherwise: string; asked: string }[];
}

// The zone whose midnight ends your day. DAY_TIME_ZONE in deploy/wrangler.toml says the same.
export const timeZone = 'UTC';
// Where the records are: this folder.
export const defaultRepo = join(import.meta.dirname, '..', '..');

export const build: Adapter['build'] = ({ repo, now }) => {
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  // The records as last committed on main, whatever branch a session has checked out here.
  const commit = commitOfMain(git);
  const work = JSON.parse(git(['show', `${commit}:work.json`])) as Work;

  // Every field is there, in this order, with an empty text where there is nothing to say.
  const fields = (q: Work['questions'][number]): Field[] => [
    { name: 'question', text: q.question },
    { name: 'proposal', text: q.proposal },
    ...q.options.map((text): Field => ({ name: 'option', text })),
    { name: 'why', text: q.why },
    { name: 'otherwise', text: q.otherwise },
    { name: 'meanwhile', text: '' },
    { name: 'context', text: '' },
    { name: 'purpose', text: '' },
    { name: 'asked', text: q.asked },
    // Answered where you work, not on the page.
    { name: 'by', text: 'session' },
  ];

  return {
    display: {
      format: 2,
      project: { id: 'shop', name: 'Shop' },
      built: { commit, at: now.toISOString() },
      vocab: { group: 'area', groups: 'areas', coordinator: 'the manager', answerPlace: 'the shop', looseGroup: 'Elsewhere' },
      groups: work.areas.map((a) => ({
        id: a.id, name: a.name, track: { stages: a.stages, current: a.stage }, working: a.working, waitsOn: a.waitsOn, news: [],
      })),
      items: work.questions.map((q, i) => ({ id: q.id, group: q.area, order: i + 1, answerAt: 'the shop', fields: fields(q), waiting: 0 })),
      decided: [],
      usage: null,
    },
  };
};
```

The last one says how the site is put online. Steps 6 and 7 fill in its three empty values.

**`deploy/wrangler.toml`**

```toml
name = "wideawake-shop"
main = "../node_modules/wideawake/site/index.js"
compatibility_date = "2026-11-15"
send_metrics = false

# The page answers at your own name, behind your sign-in, and nowhere else.
workers_dev = false
preview_urls = false
routes = [{ pattern = "dash.shop.example", custom_domain = true }]

[assets]
directory = "../node_modules/wideawake/site/public"
binding = "ASSETS"
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "wideawake-shop"
database_id = ""

[vars]
PROJECT = "shop"
DAY_TIME_ZONE = "UTC"
ACCESS_TEAM_DOMAIN = ""
ACCESS_AUD_SITE = ""

# Once a day the site clears out what is old.
[triggers]
crons = ["17 4 * * *"]
```

`main` and `directory` are the two places in the package that a deploy file names.

## 3. Install the package

Use npm. With pnpm the package is a link, and the installer for the Mac's jobs refuses links.

```bash
npm install https://github.com/where-is-brett/wideawake/releases/download/v0.2.0/wideawake-0.2.0.tgz
```

**Install it only from the address of a release file, as above.** This version is not on npm: what you would get there by name, 0.0.1, is only a placeholder of this project that says where to install from. For the same reason every `npx` here has `--no-install`: in the wrong folder it then stops, and installs and runs nothing.

```bash
npm install --save-dev wrangler typescript @types/node
```

`wrangler` is Cloudflare's deploy tool. npm may warn that some install scripts were not run: nothing here needs them. Wrangler may recommend a newer tool, `cf`: this guide does not use it.

```bash
git add .gitignore package.json package-lock.json tsconfig.json work.json adapters deploy
```

```bash
git commit -m "A dashboard"
```

If git asks who you are, do what it says there, and commit again.

### Is it the file of the release?

For everyone. Download the file once more:

```bash
curl -fL -o ~/Downloads/wideawake-0.2.0.tgz https://github.com/where-is-brett/wideawake/releases/download/v0.2.0/wideawake-0.2.0.tgz
```

```bash
shasum -a 256 ~/Downloads/wideawake-0.2.0.tgz
```

This must print the SHA-256 that the release page shows for this file. If one of the two commands gives an error, stop: there is nothing to compare. Then see whether npm installed the same one, in your dashboard's folder:

```bash
grep -F "\"sha512-$(openssl dgst -sha512 -binary ~/Downloads/wideawake-0.2.0.tgz | openssl base64 -A)\"" package-lock.json
```

It prints one line, `"integrity"`. If it prints nothing, npm installed another file. All this shows that you have the file that the page describes, not that its contents are safe.

For whoever wants to see that the package was made from the source. You do not need this to install. In another, empty folder:

```bash
git clone https://github.com/where-is-brett/wideawake.git
cd wideawake
git checkout v0.2.0
npm ci --ignore-scripts
scripts/release-package v0.2.0 ../made
tar -xzf ../made/wideawake-0.2.0.tgz -C ../made
```

Then compare it with what npm installed, with your own dashboard's folder in the place of `/Users/owner/dashboard`. This must print nothing:

```bash
diff -r ../made/package /Users/owner/dashboard/node_modules/wideawake
```

Go back to your dashboard's folder for step 4.

## 4. Try it on your Mac

```bash
npx --no-install tsc
```

It prints nothing when the adapter fits the package.

```bash
npx --no-install wideawake build
```

It prints `display.json sha256` and 64 characters. The list is now in `~/wideawake/shop/spool/display.json`. Nothing has left your Mac, and no page can be seen yet. Two more files there are the tool's own: `news.json`, and `project-folder.json`, which says which folder's project this is. [The keeper](#keep-the-list-built) adds a third, `keeper.lock`, by which a second keeper is refused.

With [Wideawake's records](records.md), lines after the sha256 line name what the list could not show, as `<id>: left out: <reason>`, or with `a question whose name cannot be shown` for the id. Problems in the records are only counted, first: `1 problem in the records: …`. Of more than 20 lines you see 20, then `20 of <n> shown`.

**Compare `PROJECT` in `deploy/wrangler.toml` with the other two names now.** The command checks that the folder and the `id` are the same, but not `PROJECT`: with another name there all goes well until the page on your phone stays empty.

| It says | Do this |
|---|---|
| `no adapters/<name>/index.ts in this folder`, or npm's `could not determine executable to run`, `404` or `canceled due to missing packages` | Go to the folder of step 1. If you are there, the folder under `adapters/` has a capital or another sign it may not have |
| `refused: items[0].fields[4].text phone` | That text holds a phone number, or with `email` an email address. Any eight digits in a row count as a phone number, unless they are a date. Take it out and commit |
| `display refused (422): items[0].group: refers to no group` | The first question names an area that is not there. Other lines of this form name the place and what is wrong there in the same way. `[0]` is the first in the order your adapter gives them; in `fields` every option counts too |
| `display refused (413): 6103 places, and the script that sends from the Mac takes at most 5000. items takes the most of them: …` | The list is too long to send. Cut where the line says: `items` are the questions. A place is explained under the limits below. `display is too large` in its stead means more than 1 MiB |
| `display refused (413): decided has 1200 entries, …` | One list has more than 1,000 entries. Cut that one |
| `does not match /^[a-z0-9]…` | An `id` has a capital, a space or another sign it may not have. `built.commit` is a full commit: 40 characters |
| `could not read the project's records` | Your adapter stopped. The lines below it, each behind a bar, are what its error says. With `refs/heads/main is not a commit`: commit first, on the branch `main`. With `SyntaxError`: `work.json` is not right JSON. What the error says is shown here only, and sent nowhere |
| `cannot load …/adapters/shop/index.ts` | The file itself has a mistake, or lacks `build` or `timeZone`. The lines below it are what the error says, shown here only |
| `cannot write …` | The folder `~/wideawake/shop/spool/` cannot be made or written. The word at the end says why: `EACCES` is a missing right, `ENOSPC` a full disk |
| `the list's project id is … and its adapter's folder is …` | Give both the same name |
| `the data folder … belongs to the project in …` | Another project on this Mac has this name: choose another one, in all three places. If it is this same project and you moved its folder, remove the file the line names |
| Nothing wrong, but your change is not in the list | Commit it. Without that the old text is built again, and the 64 characters change all the same |

The check catches the usual forms of an address or a number, not every form. Read your texts before you send them.

## 5. Open Zero Trust **[account]**

Cloudflare's menus change. If a name below is not there, look for the nearest one, or in [Cloudflare's own guide](https://developers.cloudflare.com/cloudflare-one/setup/).

1. In the Cloudflare dashboard, open **Zero Trust**. The first time, choose a team name and the **Free** plan.
2. Find the team name under **Settings**. Your **team domain** is that name with `.cloudflareaccess.com` behind it: `example-team.cloudflareaccess.com`.
3. Go to **Integrations**, **Identity providers**, **Add new identity provider**, and choose **One-time PIN**. It sends a code to your email address when you sign in.

## 6. Put a sign-in in front of the page **[account]**

Do this before anything is online, so that the page is never open to others.

1. In Zero Trust go to **Access controls**, **Applications**, **Create new application**, **Self-hosted and private**.
2. Name it `dashboard`.
3. **Add public hostname**: the subdomain `dash`, your domain, and no path. The name does not exist yet: step 8 makes it.
4. Under **Access policies**, create a policy. Name it `only me`. Action: **Allow**. Under **Include**, the selector **Emails**, and as its value your own email address. Add no other rule and no other policy.
5. Of the sign-in methods, leave only **One-time PIN** on.
6. Set the session duration to 24 hours, and create the application.
7. Open it again with **Edit**. Under **Additional settings**, copy the **Application Audience (AUD) Tag**: 64 characters.

In `deploy/wrangler.toml`, fill in two of the empty values. Neither is a secret.

- `ACCESS_TEAM_DOMAIN`: the team domain, in lowercase, without `https://`.
- `ACCESS_AUD_SITE`: the tag.

## 7. Make the store **[account]**

```bash
npx --no-install wrangler login
```

Your browser opens. Allow it.

```bash
npx --no-install wrangler d1 create wideawake-shop
```

It prints a `database_id`. Copy it into `deploy/wrangler.toml`. If the tool offers to write to a file for you, say no: the lines are there already.

```bash
npx --no-install wrangler d1 execute wideawake-shop --remote --file node_modules/wideawake/site/schema.sql --config deploy/wrangler.toml --yes
```

This makes the tables. It says how many commands or queries it executed. It is safe to run again.

```bash
git add deploy/wrangler.toml
```

```bash
git commit -m "The site's settings"
```

## 8. Put the site online **[account]**

First a dry run, which sends nothing:

```bash
npx --no-install wrangler deploy --dry-run --config deploy/wrangler.toml
```

It lists your settings and ends with `--dry-run: exiting now.` No setting may show `("")`. It does not show the `database_id`: look in the file yourself that it is not empty.

**You run the first deploy to a new name yourself, at a terminal. Never let a session do it.** Where the tool cannot ask, as in a session or when its output goes into a file, it takes a name that is in use without a question.

**Your page's name must be one that nothing uses yet.** Look at your domain's **DNS** records at Cloudflare first. If the next command asks `Update them to point to this script instead?`, answer `n`: something else uses the name, and Enter alone means yes. Then choose another name, in `deploy/wrangler.toml` and in step 6.

Then the real one:

```bash
npx --no-install wrangler deploy --config deploy/wrangler.toml
```

It also makes the DNS record and the certificate for your page's name, and ends with a `Current Version ID`.

Now check from outside that the sign-in stands in front:

```bash
bash node_modules/wideawake/deploy/h2-machine.sh dash.shop.example example-team.cloudflareaccess.com
```

You want four lines that begin with `ok`. The line `skipped workers.dev` and the text that begins with `Not shown by this script` are always there. The certificate can take some minutes: if a line says `no answer`, wait and run it again. **If a line still begins with `FAIL`, stop here**, go back to step 6, and send nothing to the site until all four say `ok`.

## 9. Say who may read it **[account]**

The site checks for itself who is asking. **You type this, not a session.**

```bash
npx --no-install wrangler secret put READERS --config deploy/wrangler.toml
```

At the prompt type `owner=` and then your email address, the same one as in step 6. The tool does not show what you type, and then says `Success! Uploaded secret READERS`. If you mistyped, run it again: the new value takes the place of the old. The address is kept at Cloudflare and stands in no file. It works at once, without another deploy.

## 10. Send the list **[account]**

```bash
npx --no-install wideawake push --build --database wideawake-shop --config deploy/wrangler.toml
```

It builds the list again and sends it. At the end it prints `pushed 1 items`, or as many as you have, and the list's hash; lines after that name what was left out, as in step 4. After any other line the page keeps the list it had. `refused: status 422` means that something in the list is wrong; the next line says where and what, as in step 4. Other lines are in the table of step 4, or are the deploy tool's own reason. If the tool says that you are not signed in, run `npx --no-install wrangler login` again.

**Do the same after every change:** commit your records, then run this line. Nothing is sent by itself.

`push` can also send a list from a file, with `--file` and `--sha256` in the place of `--build`. Then the `id` in the file decides which project's list it is, whatever folder you are in. Only when you name the project before the command, with `--list` and `--project`, is a file of another project refused.

## 11. Open it on your phone

1. Open `https://dash.shop.example`.
2. Type your email address, then the code you are sent.
3. The page shows your questions; for the shop there is one, which colour for the counter.
4. On an iPhone, in Safari, tap Share, then **Add to Home Screen**. Other phones have the same in the browser's menu.

| The page says | Why |
|---|---|
| `Not set up.` | A setting is missing or has the wrong form: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD_SITE` or `READERS` |
| `Nothing here yet.` | Nothing was sent, or `PROJECT` is not the `id` in the adapter |
| `Forbidden` | The address in `READERS` is not the one you signed in with. Do step 9 again **[account]** |
| That a code was sent, but none arrives | The address is not the one in the policy of step 6: Cloudflare does not say so. A code works for 10 minutes |

After a change in `deploy/wrangler.toml`, deploy again as in step 8. **[account]**

**[account]** When you are done, you can sign the deploy tool out with `npx --no-install wrangler logout`. You need to sign in again before the next push. While you are signed in, any program that runs as you can use that sign-in, an agent session too.

## Your own records

Change `build` in `adapters/shop/index.ts` to read what you keep. It gets `repo`, the folder of your records, and `now`; it gives the list. It also gets `news`, `allowance` and `projectsDir`, which you can leave alone. It is an ordinary function, not `async`.

The folder of your records must be a git repository with at least one commit on the branch `main`, since the page says which commit it shows. `commitOfMain` gives that commit. You hand it a function that runs git there and gives back what git printed, unchanged. It throws when there is no such branch. Read the files from that commit, as the shop does with `git show <commit>:<file>`; then a branch that a session has checked out never shows on your page. `git ls-tree -r -z --name-only <commit>` lists them, with a `\0` after each name. Without `-z`, git changes names that hold an accent.

What the list holds:

| In the list | What it is |
|---|---|
| `project` | `id`, as above, and a `name`, which this page does not show |
| `built` | `commit`, all 40 characters, and `at`, the time now |
| `vocab` | Your words for things. This page shows two: `looseGroup`, the heading over questions with no area, and `answerPlace`, as in "You answer in the shop." The others must be there too |
| `groups` | The areas. `track` holds the stages and which one is `current`, counted from 0, or -1 for none. `working` and `waitsOn` are one line each, or empty. `news` is a list of `{ day, text }` |
| `items` | The questions that wait on you. `group` is an area's `id`, or `null`. The lowest `order` comes first. `waiting` is how many things wait on the answer: 0 shows nothing. `answerAt` says where you answer this one; this page does not show it |
| `fields` of an item | The names in the shop's adapter, in that order. Each is there once, with an empty text if need be; only `option` may be there any number of times, or not at all. `by` stays `session` as long as you do not answer on the page. There is one more name, `settles`, for what an answer settles: a narrow screen does not show it in full, so do not fill it for now |
| `decided` | What was decided: `{ id, group, text, day }` |
| `usage` | The tokens used this week, or `null` |

A day is written `2026-12-20`, a time as `now.toISOString()` gives it. One text may be 8,000 characters long. An `id` stands once in its list. The page puts `news` and `decided` in order itself, the newest first.

- **The path of your records** comes from `defaultRepo`. Point it at another folder if they are not here. `npx --no-install wideawake build --repo <folder>` uses another one once.
- **The data folder** is `~/wideawake/shop/spool`. `SPOOL` in the adapter names another one.
- `npx --no-install tsc` and `npx --no-install wideawake build` tell you what does not fit, before anything is sent.
- The whole list may be 1 MiB at most, and hold 5,000 places at most. Each value, each list and each group of values is a place, all but `format`: a line of `news` is three, a question is at least 34, and each of its options is three more. The script that sends from the Mac takes no more than that. When there are more, the build refuses the list, and says how many there are and what takes the most of them. It also refuses a single list of more than 1,000 entries, such as `decided` or the `news` of one group.
- An item's `order` and `waiting` are whole numbers from 0 to 9999, and `usedPercent` in `usage.allowance` is below 1000 with at most two decimal places. The script that sends from the Mac takes no more than that, so the build refuses it.

An adapter must export `timeZone` and `build`. Everything else can be left out:

| Part | When you leave it out |
|---|---|
| `defaultRepo` | `build` needs `--repo <folder>`, and `push --build` refuses |
| `SPOOL` | The data folder is `~/wideawake/<name>/spool` |
| `MARKER_FOLDERS` | The self-test of the Mac's jobs tries no folders of your project |
| `HEAVY_ACTIONS`, `heavyOn`, `heavy`, `heavyGroup`, `heavyText`, `heavyPins` | No large action can be approved from the page. They belong together: without any one of them, nothing is approved. If `heavyPins` finds that the repository is a shallow clone, it throws an error whose `name` is `ShallowRepository`: the command then says to run `git fetch --unshallow` |
| `BARRED_TARGETS` | Nothing changes: no command reads it. If you have it, call `checkHeavyActions(HEAVY_ACTIONS, BARRED_TARGETS)` in a test of your own |
| `certificates` | There is no [live chat](live-chat.md) |
| `answers` | `wideawake answers` needs your own `answers/wideawake-answers.ts`, and without either the phone [cannot answer](answering.md#8-say-which-questions-the-phone-may-answer) |

What your code may import:

| Entry | What it has |
|---|---|
| `wideawake/adapter` | The types of an adapter and its list, and the checks on them |
| `wideawake/contract` | The rules of an answer: what is signed, and how it is checked |
| `wideawake/certificate` | The check of the certificate behind an answer |
| `wideawake/proof` | The check of an approval of a large action |
| `wideawake/guard-client` | The client of [the guard](../design/threat-model.md) |
| `wideawake/testing` | Made-up keys and answers, for your tests |
| `wideawake/records` | The adapter part for Wideawake's records |
| `wideawake/answers` | The names for an answers file of your own |

## Keep the list built

**The keeper builds the list and does not send it.** `wideawake push --build` of step 10 makes a list of its own, so if you send by hand with it you do not need the keeper. The keeper's list lies in `~/wideawake/shop/spool/display.json`, for the Mac's jobs that send it, which have [no steps here yet](#not-written-yet). Until then `npx --no-install wideawake push --file <that file> --sha256 <its hash> --database wideawake-shop --config deploy/wrangler.toml` sends it, as step 10 says; `shasum -a 256 <that file>` gives the hash. **[account]**

`wideawake keeper` builds the list when it starts, when `main` has moved, and an hour after the last good build, so that what changes without a commit is in it too. After the Mac wakes, a list that is older than an hour is built again within seconds. Start it in your dashboard's folder:

```bash
npx --no-install wideawake keeper
```

It runs until you press Ctrl-C. It writes a line when it starts; one for the first build of a new list, for a build after `main` has moved and for the first good build after a failure; and one when a build fails, with the reason. Any other good build by the clock writes nothing. A failed build is tried again after 1, 5 and then every 15 minutes. `npx --no-install wideawake build`, run by hand, often says more.

It refuses to start, in one line, in a git worktree, with `WIDEAWAKE_ADAPTERS` set, without `defaultRepo` in the adapter, when `defaultRepo` is not the full path of the top folder of a git repository (a worktree, or a folder inside a repository, is not one), when the adapter cannot be loaded, and while another keeper has the data folder. With two adapters in one folder it needs `--project <name>`. It ends by itself when another version of the package is installed, when the Node it runs on is removed, or when your dashboard's folder is gone.

- **After a change of `defaultRepo` or `SPOOL`**, start the keeper again: it reads both once.
- **Before you move your dashboard's folder**, stop the keeper. Afterwards start it in the new place; a job needs the new folder in its file first. If it then says that the data folder belongs to another project, that line also says which file to remove.
- **A build under the keeper gets only** `HOME`, `USER` and `PATH=/usr/bin:/bin`, and `WIDEAWAKE_SPOOL` if you set it. A program from Homebrew needs its full path in your adapter.

### As a job of your Mac

This job file starts the keeper when you log in, and starts it again whenever it ends. It has been checked for its form; **it has not been run as a job yet.** macOS may keep a job out of Desktop, Documents and Downloads, so keep the dashboard's folder elsewhere.

**`~/Library/LaunchAgents/example.shop.keeper.plist`**, with your own folders in the place of `/Users/owner`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>example.shop.keeper</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/owner/dashboard/node_modules/wideawake/package/bin.js</string>
    <string>keeper</string>
  </array>
  <key>WorkingDirectory</key><string>/Users/owner/dashboard</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>/Users/owner/wideawake/shop/keeper.log</string>
  <key>StandardErrorPath</key><string>/Users/owner/wideawake/shop/keeper.log</string>
</dict>
</plist>
```

- **Node** is named by a path that stays the same over an upgrade: `/opt/homebrew/bin/node` for Homebrew on an Apple chip. `command -v node` tells you yours. A path with a version number in it stops working at the next upgrade.
- **The folder of the log** must be there: the first `wideawake build` of step 4 made it. Nothing cuts the log: it only grows.
- **With two adapters**, add `<string>--project</string>` and `<string>shop</string>` after `keeper`.

Start it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/example.shop.keeper.plist
```

See whether it runs, and what it last did:

```bash
launchctl print gui/$(id -u)/example.shop.keeper
```

```bash
tail ~/wideawake/shop/keeper.log
```

Stop it for good: unload it, and remove the file, or it starts again at your next login.

```bash
launchctl bootout gui/$(id -u)/example.shop.keeper
```

```bash
rm ~/Library/LaunchAgents/example.shop.keeper.plist
```

`keeper: another keeper has this data folder` in the log, again and again, means that a second one runs, for instance one you started by hand: the job tries each minute and is refused. Stop the one by hand with Ctrl-C, and the job's next try starts. If it is a second job for the same project, unload one of the two as above.

## The commands

`npx --no-install wideawake` with no more words prints them all. The ones you may need now:

| Command | What it does |
|---|---|
| `wideawake build` | Makes the list, and sends nothing |
| `wideawake push` | Sends the list to your site **[account]** |
| `wideawake keeper` | [Keeps the list built](#keep-the-list-built), and sends nothing |
| `wideawake allowance` | Notes how much of your weekly allowance is used, from 0 to 100. It shows once your adapter fills in `usage` |
| `wideawake answers` | Reads the answers given on the page, once you can give them there. It runs `adapters/<name>/answers/wideawake-answers.ts` of your own, or else the `answers` part of your adapter |

With two adapters in one folder, `build` and `push --build` need `--project <name>`.

## A new version, and the way back

This is for a dashboard that has the package. 0.1.0 had none, and no page has steps for a dashboard made from it.

1. Read the new version's part of [the change log](../../CHANGELOG.md).
2. Install it from its own address, as in step 3.
3. Run `npx --no-install tsc` and `npx --no-install wideawake build`.
4. **[account]** Run the `d1 execute` line of step 7 again, and no other line of it. Then deploy, as in step 8.
5. Commit `package.json` and `package-lock.json`.

**The way back:** install the old version from its address, and deploy. **[account]** The tables stay as they are.

One step has no way back: the open lines of the live chat, which this guide does not use. [The live chat page](live-chat.md) says why.

## What is promised

Before 1.0, a new version may change anything below, and its change log says so.

- The names your code imports from the eight entries, except `wideawake/answers`, which may change with any second-number version, the command `wideawake`, and the two places `adapters/<name>/index.ts` and `adapters/<name>/answers/wideawake-answers.ts`.
- The places of these files under `node_modules/wideawake/`, not what is in them: `site/index.js`, `site/public/`, `site/schema.sql` and the other `site/schema-….sql` files, `mac/install/wideawake-install`, `mac/install/first-run.txt`, `mac/keychain-prompt`, `mac/courier/courier`, `mac/courier/wake`, `package/bin.js`.
- The form of the list, by its number: `format: 2`.

Any other file in the package can move or go.

## Not written yet

These are built, but have no steps for a stranger. Do not piece them together from the code.

- **Several projects on one site.**
- **Seeing the page on your own Mac.** The [preview](status.md#the-dashboard-preview) shows it for made-up data, or for a project on Wideawake's own method, not for an adapter of yours.

The package does not hold the guard's own program, the rules for agent sessions, or anyone else's adapter.
