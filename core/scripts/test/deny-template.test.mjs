import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settingsDenials } from '../lib/pages.mjs';

const LIST = [
  'Bash(git push *)',
  'Bash(git -C * push *)',
  'Bash(git -C * push)',
  'Bash(git -c * push *)',
  'Bash(git -c * push)',
  'Bash(git --git-dir* push *)',
  'Bash(git --git-dir* push)',
  'Bash(git --work-tree* push *)',
  'Bash(git --work-tree* push)',
  'Bash(wrangler deploy *)',
  'Bash(npx wrangler deploy *)',
  'Bash(wrangler versions deploy *)',
  'Bash(npx wrangler versions deploy *)',
  'Bash(wrangler pages deploy *)',
  'Bash(npx wrangler pages deploy *)',
  'Bash(vercel *)',
  'Bash(npx vercel *)',
  'Bash(npm run deploy*)',
  'Bash(git update-ref refs/heads/main *)',
  'Bash(git update-ref main *)',
  'Bash(git branch -f main *)',
  'Bash(git branch --force main *)',
  'Bash(git branch -m * main)',
  'Bash(git branch -M * main)',
  'Bash(git branch -m main)',
  'Bash(git branch -M main)',
  'Bash(git branch -C * main)',
  'Bash(git checkout -B main *)',
  'Bash(git switch -C main *)',
  'Bash(git switch --force-create main *)',
  'Bash(gh pr merge *)',
  'Read(//**/.env)',
  'Read(//**/.env.local)',
  'Read(//**/.env.*.local)',
  'Read(//**/.env.development)',
  'Read(//**/.env.production)',
  'Read(//**/.env.staging)',
  'Read(//**/.env.test)',
  'Read(//**/.dev.vars)',
  'Read(//**/.dev.vars.production)',
  'Read(//**/.dev.vars.staging)',
  'Read(~/.ssh/**)',
  'Read(~/.aws/**)',
  'Read(~/.config/gcloud/**)',
  'Read(~/.azure/**)',
  'Read(~/.kube/**)',
  'Read(~/**/.wrangler/config/**)',
];

test('the template denials are the expected list, in order', () => {
  assert.equal(LIST.length, 47);
  assert.deepEqual(settingsDenials(), LIST);
});

test('every denial has the rule form and a printable, quote-free text', () => {
  for (const entry of settingsDenials()) {
    assert.match(entry, /^(Bash|Read)\(.+\)$/, entry);
    assert.ok(!entry.includes("'"), `single quote in ${entry}`);
    assert.ok(!entry.includes('"'), `double quote in ${entry}`);
    assert.ok(!entry.includes('\\'), `backslash in ${entry}`);
    for (let i = 0; i < entry.length; i++) {
      const c = entry.charCodeAt(i);
      assert.ok(c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c <= 0x9f) && c !== 0x2028 && c !== 0x2029, `control character in ${entry}`);
    }
  }
});

test('no denial starts with the landing script, git commit or git merge', () => {
  for (const entry of settingsDenials()) {
    for (const start of ['Bash(scripts/', 'Bash(./scripts/', 'Bash(git commit', 'Bash(git merge']) {
      assert.ok(!entry.startsWith(start), `${entry} starts with ${start}`);
    }
  }
});

test('each push rule with two wildcards has its bare twin', () => {
  const list = settingsDenials();
  const pushRules = list.filter((e) => e.startsWith('Bash(') && e.includes(' push ') && e.split('*').length - 1 === 2);
  assert.equal(pushRules.length, 4);
  for (const entry of pushRules) {
    assert.ok(entry.endsWith(' *)'), entry);
    const twin = entry.slice(0, -3) + ')';
    assert.ok(list.includes(twin), `missing twin ${twin} for ${entry}`);
  }
});

test('no denial that names files matches an example, sample or template file', () => {
  const names = ['.env.example', '.env.sample', '.env.template', '.dev.vars.example', '.dev.vars.sample', '.dev.vars.template', 'example.env', 'sample.env', 'template.env'];
  let checked = 0;
  for (const entry of settingsDenials()) {
    if (!entry.startsWith('Read(')) continue;
    const segment = entry.slice('Read('.length, -1).split('/').pop();
    if (segment === '**') continue;
    checked++;
    const source = segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
    const re = new RegExp(`^${source}$`);
    for (const name of names) {
      assert.ok(!re.test(name), `${entry} matches ${name}`);
    }
  }
  assert.ok(checked > 0);
});

test('the template file holds only permissions.deny, an array', () => {
  const file = new URL('../../templates/claude/settings-deny.json', import.meta.url);
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(parsed), ['permissions']);
  assert.deepEqual(Object.keys(parsed.permissions), ['deny']);
  assert.ok(Array.isArray(parsed.permissions.deny));
});
