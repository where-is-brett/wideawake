import type { Display } from './display.ts';

export interface Finding { path: string; rule: 'email' | 'phone' }

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const DATE_RE = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g;
const PHONE_RE = /\+?\(?\d(?:[\s\-\u2010-\u2015()]{0,3}\d){7,}/;

export function screenText(raw: string): 'email' | 'phone' | null {
  const text = raw.normalize('NFKC');
  if (EMAIL_RE.test(text)) return 'email';
  if (PHONE_RE.test(text.replace(DATE_RE, ' '))) return 'phone';
  return null;
}

export function screenDisplay(d: Display): Finding[] {
  const out: Finding[] = [];
  const look = (path: string, text: string): void => {
    const rule = screenText(text);
    if (rule) out.push({ path, rule });
  };
  look('project.name', d.project.name);
  for (const [k, v] of Object.entries(d.vocab)) look(`vocab.${k}`, v);
  d.groups.forEach((g, i) => {
    look(`groups[${i}].name`, g.name);
    g.track.stages.forEach((s, j) => look(`groups[${i}].track.stages[${j}]`, s));
    look(`groups[${i}].working`, g.working);
    look(`groups[${i}].waitsOn`, g.waitsOn);
    g.news.forEach((n, j) => look(`groups[${i}].news[${j}].text`, n.text));
  });
  d.items.forEach((it, i) => {
    look(`items[${i}].answerAt`, it.answerAt);
    it.fields.forEach((f, j) => look(`items[${i}].fields[${j}].text`, f.text));
  });
  d.decided.forEach((x, i) => look(`decided[${i}].text`, x.text));
  (d.reworked ?? []).forEach((r, i) => look(`reworked[${i}].text`, r.text));
  (d.heavy ?? []).forEach((h, i) => {
    look(`heavy[${i}].title`, h.title);
    h.text.forEach((t, j) => look(`heavy[${i}].text[${j}]`, t));
  });
  if (d.plan) {
    if (d.plan.now) look('plan.now.title', d.plan.now.title);
    d.plan.next.forEach((n, i) => look(`plan.next[${i}].title`, n.title));
    d.plan.later.forEach((l, i) => look(`plan.later[${i}]`, l));
  }
  if (d.usage) {
    d.usage.byModel.forEach((r, i) => look(`usage.byModel[${i}].label`, r.label));
    d.usage.byPlace.forEach((r, i) => look(`usage.byPlace[${i}].label`, r.label));
  }
  return out;
}
