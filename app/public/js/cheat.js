// Exam Cheat Sheet (#/cheat/<upload> and Course-Level Living Cheat Sheet #/cheat/course/<courseId>).
import { fill, h, icon, plural, radarList, rich, toast } from './dom.js';
import { go } from './main.js';
import { inlineReply, renderReply } from './reply.js';
import { qLabel } from './sheets.js';
import { fetchCheatsheet, fetchCourseCheatsheet, friendly, job as jobOf, titleOf } from './store.js';
import { topBar } from './top.js';

const mathBlocks = (text) => (!text ? [] : /\$/.test(String(text)) ? renderReply([{ text: String(text) }]) : [h('p', {}, ...rich(text))]);
const inlineMath = (text) => (!text ? [] : /\$/.test(String(text)) ? inlineReply(String(text)) : rich(text));
const formatKV = (v) => { const val = [v.value ?? '', v.unit || ''].filter((x) => x !== '').join(' '); return v.label && val ? `${v.label}: ${val}` : (v.label || val); };

function buildMarkdown(data, title, subject, items) {
  const lines = [`# ${title}`, ''];
  if (subject && subject !== title) lines.push(`**Subject:** ${subject}`);
  if (data.readiness) lines.push(`**Readiness Estimate:** ${data.readiness.pct}% (${data.readiness.label})`);
  if (subject || data.readiness) lines.push('');
  if (data.personalTraps?.length) {
    lines.push('## Your Personal Traps (Mistake Radar)', '', ...data.personalTraps.map((m) => `- **${m.category} (${m.count}×):** ${m.example || ''}`), '');
  }
  if (data.formulas?.length) lines.push('## Core Formulas', '', ...data.formulas.map((f) => `- ${f}`), '');
  if (data.constants?.length) lines.push('## Given Constants', '', ...data.constants.map((c) => `- ${c}`), '');
  if (data.traps?.length) lines.push('## Common Course Traps', '', ...data.traps.map((t) => `- ${t}`), '');
  for (const q of items) {
    lines.push(`## ${qLabel(q.qid)}${q.topic ? ` — ${q.topic}` : ''}`, '');
    if (q.keySentence) lines.push(q.keySentence, '');
    if (q.answer && (q.answer.option || q.answer.text)) lines.push(`**Verified Answer:** ${[q.answer.option ? `${q.answer.option})` : '', q.answer.text].filter(Boolean).join(' ')}`, '');
    if (q.formulas?.length) lines.push('**Formulas:**', ...q.formulas.map((f) => `- ${f}`), '');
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

export function cheatView(root, id, { kind = 'job' } = {}) {
  const isCourse = kind === 'course';
  const body = h('main', { class: 'page cheat-page' }), subEl = h('span', { class: 'sub' });
  let latestMd = '', alive = true;
  const copyBtn = h('button', { class: 'btn secondary sm', disabled: true, onclick: async () => {
    if (!latestMd) return;
    try { await copyText(latestMd); toast('Copied cheat sheet Markdown.'); } catch { toast('Could not copy to clipboard.'); }
  } }, icon('notes'), h('span', {}, 'Copy Markdown'));
  const printBtn = h('button', { class: 'btn primary sm', onclick: () => print() }, icon('print'), h('span', {}, 'Print / PDF'));
  root.replaceChildren(topBar({
    title: h('div', { class: 'stack' }, h('b', {}, isCourse ? 'Living Course Cheat Sheet' : 'Exam Cheat Sheet'), subEl),
    back: { to: isCourse ? `/c/${id}` : `/u/${id}`, label: isCourse ? 'Back to course' : 'Back to upload' },
    actions: [copyBtn, printBtn],
  }).bar, h('div', { class: 'scroll' }, body));
  const sk = (px) => h('div', { class: 'skeleton', style: { height: `${px}px`, borderRadius: 'var(--r-md)' } });
  fill(body, h('div', { class: 'card cheat-hero' }, sk(84)), h('div', { class: 'cheat-grid' }, h('div', { class: 'card cheat-card' }, sk(140)), h('div', { class: 'card cheat-card' }, sk(140))));

  function render(data) {
    const j = !isCourse ? jobOf(id) : null;
    const title = data.title || (j ? titleOf(j) : 'Exam Cheat Sheet'), subject = data.subject || j?.subject || '';
    const items = data.questions || [], constants = data.constants || [], formulas = data.formulas || [];
    const personalTraps = data.personalTraps || [], traps = data.traps || [], r = data.readiness || null;
    subEl.textContent = isCourse ? `${title} · Auto-updated from lessons, slides & Mistake Radar` : [subject, title].filter(Boolean).join(' · ');
    latestMd = buildMarkdown(data, title, subject, items);
    copyBtn.disabled = !items.length && !constants.length && !formulas.length && !personalTraps.length;

    const hero = h('section', { class: 'card cheat-hero' }, h('div', { class: 'cheat-hero-top' },
      h('div', { class: 'cheat-hero-meta' },
        h('h1', {}, title),
        h('p', { class: 'byline' }, isCourse ? 'The living cheat sheet for this course' : subject ? `Exam cheat sheet for ${subject}` : 'Exam cheat sheet'),
        h('p', { class: 'muted small' }, [
          formulas.length && plural(formulas.length, 'formula'),
          items.length && plural(items.length, 'verified takeaway'),
          personalTraps.length && plural(personalTraps.length, 'personal trap'),
        ].filter(Boolean).join(' · ') || 'Key formulas, verified answers & traps')),
      r ? h('div', { class: 'readiness-card compact' },
        h('div', { class: 'readiness-head' }, h('span', { class: 'readiness-score tabular' }, `${r.pct}%`),
          h('div', { class: 'readiness-meta' }, h('b', {}, 'Course Readiness'), h('span', { class: 'muted small' }, r.label))),
        h('div', { class: 'meter' }, h('i', { style: { width: `${r.pct}%` } })),
        r.breakdown ? h('div', { class: 'readiness-bd small muted' }, `${r.breakdown.secure} secure · ${r.breakdown.learning} learning · ${r.breakdown.shaky} shaky`) : null) : null));

    const personalCard = personalTraps.length ? h('section', { class: 'card cheat-personal' },
      h('div', { class: 'cheat-section-head' }, icon('help'), h('h2', {}, 'Your Personal Traps (Mistake Radar)')),
      radarList(personalTraps, { onDrill: (m) => go(`/review?mistake=${encodeURIComponent(m.category)}`) })) : null;

    const formulaCard = formulas.length ? h('section', { class: 'card cheat-constants' },
      h('div', { class: 'cheat-section-head' }, icon('layers'), h('h2', {}, 'Core Formulas')),
      h('ul', { class: 'cheat-formulas grid-2' }, formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineMath(f))))) : null;

    const constantsCard = constants.length ? h('section', { class: 'card cheat-constants' },
      h('div', { class: 'cheat-section-head' }, icon('layers'), h('h2', {}, 'Given Constants')),
      h('div', { class: 'constants-list' }, constants.map((c) => h('div', { class: 'constant-item' }, h('span', { class: 'constant-name' }, ...inlineMath(c)))))) : null;

    const trapsCard = traps.length && isCourse ? h('section', { class: 'card cheat-constants' },
      h('div', { class: 'cheat-section-head' }, icon('help'), h('h2', {}, 'Common Pitfalls from Slides & Problems')),
      h('ul', { class: 'guide-traps' }, traps.map((t) => h('li', {}, ...inlineMath(t))))) : null;

    if (!items.length && !formulas.length && !personalTraps.length && !constants.length) {
      return fill(body, hero, h('div', { class: 'empty' }, h('b', {}, 'Nothing compiled yet'),
        isCourse ? 'Upload lecture slides, solve a question, or take a diagnostic in this course to auto-build your living cheat sheet.'
          : 'Open or start a lesson on any question first, then come back for your exam cheat sheet.',
        h('div', { style: { marginTop: 'var(--s4)' } }, h('button', { class: 'btn primary sm', onclick: () => go(isCourse ? `/c/${id}` : `/u/${id}`) }, isCourse ? 'Back to course' : 'Back to questions'))));
    }

    const cards = items.map((q) => {
      const targetJob = q.jobId || id;
      return h('article', { class: 'card cheat-card' },
        h('header', { class: 'cheat-card-head' }, h('span', { class: 'qn' }, qLabel(q.qid)), q.topic ? h('span', { class: 'chip' }, q.topic) : null,
          q.part ? h('button', { class: 'btn quiet sm cheat-jump', onclick: () => go(`/l/${targetJob}/${q.part}`) }, icon('play'), 'Lesson') : null),
        q.keySentence ? h('div', { class: 'cheat-key msg-body' }, ...mathBlocks(q.keySentence)) : null,
        q.answer && (q.answer.option || q.answer.text) ? h('div', { class: 'cheat-answer' },
          h('span', { class: 'cheat-label' }, icon('check'), 'Verified Answer'),
          h('div', { class: 'cheat-answer-val msg-body' }, q.answer.option ? h('span', { class: 'cheat-opt' }, q.answer.option) : null, q.answer.text ? h('span', {}, ...inlineMath(q.answer.text)) : null)) : null,
        q.formulas?.length ? h('div', { class: 'cheat-block' }, h('span', { class: 'cheat-label' }, 'Formulas'), h('ul', { class: 'cheat-formulas' }, q.formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineMath(f))))) : null,
        q.values?.length ? h('div', { class: 'cheat-block' }, h('span', { class: 'cheat-label' }, 'Key Values'), h('ul', { class: 'cheat-values' }, q.values.map((v) => h('li', { class: 'msg-body' }, ...inlineMath(formatKV(v)))))) : null,
        q.trap ? h('div', { class: 'cheat-trap' }, icon('help'), h('div', {}, h('b', {}, 'Trap: '), ...inlineMath(q.trap))) : null);
    });

    fill(body, hero, personalCard, formulaCard, constantsCard, trapsCard, items.length ? h('section', { class: 'cheat-grid' }, cards) : null);
  }

  (isCourse ? fetchCourseCheatsheet(id) : fetchCheatsheet(id)).then((d) => { if (alive) render(d || {}); }).catch((e) => {
    if (!alive) return;
    fill(body, h('div', { class: 'empty' }, h('b', {}, 'Could not load cheat sheet'), friendly(e),
      h('div', { style: { marginTop: 'var(--s4)', display: 'flex', gap: 'var(--s2)', justifyContent: 'center' } },
        h('button', { class: 'btn secondary sm', onclick: () => go(isCourse ? `/c/${id}` : `/u/${id}`) }, 'Back'),
        h('button', { class: 'btn primary sm', onclick: () => cheatView(root, id, { kind }) }, 'Try again'))));
  });
  return () => { alive = false; };
}
