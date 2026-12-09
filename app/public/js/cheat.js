// Exam Cheat Sheet (#/cheat/<upload>): formulas, verified answers, given constants, traps, Markdown copy & print.
import { fill, h, icon, plural, rich, toast } from './dom.js';
import { go } from './main.js';
import { inlineReply, renderReply } from './reply.js';
import { qLabel } from './sheets.js';
import { topBar } from './top.js';
import { fetchCheatsheet, friendly, job as jobOf, titleOf } from './store.js';

const mathBlocks = (text) => (!text ? [] : /\$/.test(String(text)) ? renderReply([{ text: String(text) }]) : [h('p', {}, ...rich(text))]);
const inlineMath = (text) => (!text ? [] : /\$/.test(String(text)) ? inlineReply(String(text)) : rich(text));
const formatKV = (v) => { const val = [v.value ?? '', v.unit || ''].filter((x) => x !== '').join(' '); return v.label && val ? `${v.label}: ${val}` : (v.label || val); };

function buildMarkdown(data, title, subject, items) {
  const lines = [`# ${title}`, ''];
  if (subject) lines.push(`**Subject:** ${subject}`);
  if (data.readiness) lines.push(`**Readiness Estimate:** ${data.readiness.pct}% (${data.readiness.label})`);
  if (subject || data.readiness) lines.push('');
  if (data.constants?.length) lines.push('## Given Constants', '', ...data.constants.map((c) => `- ${c}`), '');
  for (const q of items) {
    lines.push(`## ${qLabel(q.qid)}${q.topic ? ` — ${q.topic}` : ''}`, '');
    if (q.keySentence) lines.push(q.keySentence, '');
    if (q.answer && (q.answer.option || q.answer.text)) lines.push(`**Verified Answer:** ${[q.answer.option ? `${q.answer.option})` : '', q.answer.text].filter(Boolean).join(' ')}`, '');
    if (q.formulas?.length) lines.push('**Core Formulas:**', ...q.formulas.map((f) => `- ${f}`), '');
    if (q.values?.length) lines.push('**Key Values:**', ...q.values.map((v) => `- ${formatKV(v)}`), '');
    if (q.trap) lines.push(`> **Common Trap:** ${q.trap}`, '');
  }
  return `${lines.join('\n').trim()}\n`;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const ta = h('textarea', { style: { position: 'fixed', left: '-9999px' }, value: text });
  document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
}

export function cheatView(root, jobId) {
  const body = h('main', { class: 'page cheat-page' }), subEl = h('span', { class: 'sub' });
  let latestMd = '', alive = true;
  const copyBtn = h('button', { class: 'btn secondary sm', disabled: true, onclick: async () => {
    if (!latestMd) return;
    try { await copyText(latestMd); toast('Copied cheat sheet markdown.'); } catch { toast('Could not copy to clipboard.'); }
  } }, icon('notes'), h('span', {}, 'Copy Markdown'));
  const printBtn = h('button', { class: 'btn primary sm', onclick: () => print() }, icon('print'), h('span', {}, 'Print'));
  root.replaceChildren(topBar({ title: h('div', { class: 'stack' }, h('b', {}, 'Exam Cheat Sheet'), subEl), back: { to: `/u/${jobId}`, label: 'Back to the questions' }, actions: [copyBtn, printBtn] }).bar,
    h('div', { class: 'scroll' }, body));
  const sk = (px) => h('div', { class: 'skeleton', style: { height: `${px}px`, borderRadius: 'var(--r-md)' } });
  fill(body, h('div', { class: 'card cheat-hero' }, sk(84)), h('div', { class: 'cheat-grid' }, h('div', { class: 'card cheat-card' }, sk(140)), h('div', { class: 'card cheat-card' }, sk(140))));

  function render(data) {
    const j = jobOf(jobId), title = data.title || (j ? titleOf(j) : 'Exam Cheat Sheet'), subject = data.subject || j?.subject || '';
    const items = data.questions || [], constants = data.constants || [], r = data.readiness || null;
    subEl.textContent = [subject, title].filter(Boolean).join(' · ');
    latestMd = buildMarkdown(data, title, subject, items);
    copyBtn.disabled = !items.length && !constants.length;
    const hero = h('section', { class: 'card cheat-hero' }, h('div', { class: 'cheat-hero-top' },
      h('div', { class: 'cheat-hero-meta' }, subject ? h('span', { class: 'chip accent' }, subject) : null, h('h1', {}, title),
        h('p', { class: 'muted small' }, `${plural(items.length, 'question')} · Key formulas, verified answers & traps`)),
      r ? h('div', { class: 'readiness-card compact' },
        h('div', { class: 'readiness-head' }, h('span', { class: 'readiness-score tabular' }, `${r.pct}%`),
          h('div', { class: 'readiness-meta' }, h('b', {}, 'Readiness Estimate'), h('span', { class: 'muted small' }, r.label))),
        h('div', { class: 'meter' }, h('i', { style: { width: `${r.pct}%` } })),
        r.breakdown ? h('div', { class: 'readiness-bd small muted' }, `${r.breakdown.secure} secure · ${r.breakdown.learning} learning · ${r.breakdown.shaky} shaky`) : null) : null));
    const constantsCard = constants.length ? h('section', { class: 'card cheat-constants' },
      h('div', { class: 'cheat-section-head' }, icon('layers'), h('h2', {}, 'Given Constants')),
      h('div', { class: 'constants-list' }, constants.map((c) => h('div', { class: 'constant-item' }, h('span', { class: 'constant-name' }, ...inlineMath(c)))))) : null;
    if (!items.length) {
      return fill(body, hero, constantsCard, h('div', { class: 'empty' }, h('b', {}, 'No solved questions yet'),
        'Open or start a lesson on any question first, then come back for your exam cheat sheet.',
        h('div', { style: { marginTop: 'var(--s4)' } }, h('button', { class: 'btn primary sm', onclick: () => go(`/u/${jobId}`) }, 'Back to questions'))));
    }
    const cards = items.map((q) => h('article', { class: 'card cheat-card' },
      h('header', { class: 'cheat-card-head' }, h('span', { class: 'qn' }, qLabel(q.qid)), q.topic ? h('span', { class: 'chip' }, q.topic) : null,
        q.part ? h('button', { class: 'btn quiet sm cheat-jump', onclick: () => go(`/l/${jobId}/${q.part}`) }, icon('play'), 'Lesson') : null),
      q.keySentence ? h('div', { class: 'cheat-key msg-body' }, ...mathBlocks(q.keySentence)) : null,
      q.answer && (q.answer.option || q.answer.text) ? h('div', { class: 'cheat-answer' },
        h('span', { class: 'cheat-label' }, icon('check'), 'Verified Answer'),
        h('div', { class: 'cheat-answer-val msg-body' }, q.answer.option ? h('span', { class: 'cheat-opt' }, q.answer.option) : null, q.answer.text ? h('span', {}, ...inlineMath(q.answer.text)) : null)) : null,
      q.formulas?.length ? h('div', { class: 'cheat-block' }, h('span', { class: 'cheat-label' }, 'Core Formulas'), h('ul', { class: 'cheat-formulas' }, q.formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineMath(f))))) : null,
      q.values?.length ? h('div', { class: 'cheat-block' }, h('span', { class: 'cheat-label' }, 'Key Values'), h('ul', { class: 'cheat-values' }, q.values.map((v) => h('li', { class: 'msg-body' }, ...inlineMath(formatKV(v)))))) : null,
      q.trap ? h('div', { class: 'cheat-trap' }, icon('help'), h('div', {}, h('b', {}, 'Common Trap: '), ...inlineMath(q.trap))) : null));
    fill(body, hero, constantsCard, h('section', { class: 'cheat-grid' }, cards));
  }

  fetchCheatsheet(jobId).then((d) => { if (alive) render(d || {}); }).catch((e) => {
    if (!alive) return;
    fill(body, h('div', { class: 'empty' }, h('b', {}, 'Could not load cheat sheet'), friendly(e),
      h('div', { style: { marginTop: 'var(--s4)', display: 'flex', gap: 'var(--s2)', justifyContent: 'center' } },
        h('button', { class: 'btn secondary sm', onclick: () => go(`/u/${jobId}`) }, 'Back to the questions'),
        h('button', { class: 'btn primary sm', onclick: () => cheatView(root, jobId) }, 'Try again'))));
  });
  return () => { alive = false; };
}
