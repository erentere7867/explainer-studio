// Exam Cheat Sheet (#/cheat/<upload>): formulas, verified answers, given constants, and common traps to print or copy.
import { fill, h, icon, rich, toast } from './dom.js';
import { go } from './main.js';
import { renderReply } from './reply.js';
import { qLabel } from './sheets.js';
import { fetchCheatsheet, friendly, job as jobOf, titleOf } from './store.js';

function mathBlocks(text) {
  if (!text) return [];
  const s = String(text);
  return /\$/.test(s) ? renderReply([{ text: s }]) : [h('p', {}, ...rich(s))];
}

function inlineMath(text) {
  if (!text) return [];
  const s = String(text);
  if (/\$/.test(s)) {
    const [p] = renderReply([{ text: s }]);
    return p ? [...p.childNodes] : [s];
  }
  return rich(s);
}

const formatKeyValue = (v) => {
  const val = [v.value ?? '', v.unit || ''].filter((x) => x !== '').join(' ');
  return v.label && val ? `${v.label}: ${val}` : (v.label || val);
};

function buildMarkdown(data, title, subject, items) {
  const lines = [`# ${title}`, ''];
  if (subject) lines.push(`**Subject:** ${subject}`);
  const r = data.readiness;
  if (r) lines.push(`**Readiness Estimate:** ${r.pct}% (${r.label})`);
  if (subject || r) lines.push('');

  const constants = data.constants || [];
  if (constants.length) {
    lines.push('## Given Constants', '');
    for (const c of constants) lines.push(`- ${c}`);
    lines.push('');
  }

  for (const q of items) {
    lines.push(`## ${qLabel(q.qid)}${q.topic ? ` — ${q.topic}` : ''}`, '');
    if (q.keySentence) lines.push(q.keySentence, '');
    if (q.answer && (q.answer.option || q.answer.text)) {
      lines.push(`**Verified Answer:** ${[q.answer.option ? `${q.answer.option})` : '', q.answer.text].filter(Boolean).join(' ')}`, '');
    }
    if (q.formulas?.length) {
      lines.push('**Core Formulas:**');
      for (const f of q.formulas) lines.push(`- ${f}`);
      lines.push('');
    }
    if (q.values?.length) {
      lines.push('**Key Values:**');
      for (const v of q.values) lines.push(`- ${formatKeyValue(v)}`);
      lines.push('');
    }
    if (q.trap) lines.push(`> **Common Trap:** ${q.trap}`, '');
  }
  return lines.join('\n').trim() + '\n';
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
  const ta = h('textarea', { style: { position: 'fixed', left: '-9999px' }, value: text });
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

export function cheatView(root, jobId) {
  const body = h('main', { class: 'page cheat-page' });
  const subEl = h('span', { class: 'sub' });
  let latestMd = '';

  const copyBtn = h('button', {
    class: 'btn secondary sm', type: 'button', disabled: true,
    onclick: async () => {
      if (!latestMd) return;
      try { await copyText(latestMd); toast('Copied cheat sheet markdown.'); }
      catch { toast('Could not copy to clipboard.'); }
    },
  }, icon('notes'), h('span', {}, 'Copy Markdown'));

  const printBtn = h('button', {
    class: 'btn primary sm', type: 'button',
    onclick: () => window.print(),
  }, icon('print'), h('span', {}, 'Print'));

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back to the questions', onclick: () => go(`/u/${jobId}`) }, icon('left')),
      h('div', { class: 'title' }, h('div', { class: 'stack' }, h('b', {}, 'Exam Cheat Sheet'), subEl)),
      copyBtn,
      printBtn),
    h('div', { class: 'scroll' }, body));

  fill(body,
    h('div', { class: 'card cheat-hero' },
      h('div', { class: 'skeleton', style: { height: '84px', borderRadius: 'var(--r-md)' } })),
    h('div', { class: 'cheat-grid' },
      h('div', { class: 'card cheat-card' }, h('div', { class: 'skeleton', style: { height: '140px', borderRadius: 'var(--r-md)' } })),
      h('div', { class: 'card cheat-card' }, h('div', { class: 'skeleton', style: { height: '140px', borderRadius: 'var(--r-md)' } }))));

  let alive = true;

  function render(data) {
    const j = jobOf(jobId);
    const title = data.title || (j ? titleOf(j) : 'Exam Cheat Sheet');
    const subject = data.subject || j?.subject || '';
    const items = data.questions || [];
    const constants = data.constants || [];
    const readiness = data.readiness || null;

    subEl.textContent = [subject, title].filter(Boolean).join(' · ');
    latestMd = buildMarkdown(data, title, subject, items);
    copyBtn.disabled = !items.length && !constants.length;

    const hero = h('section', { class: 'card cheat-hero' },
      h('div', { class: 'cheat-hero-top' },
        h('div', { class: 'cheat-hero-meta' },
          subject ? h('span', { class: 'chip accent' }, subject) : null,
          h('h1', {}, title),
          h('p', { class: 'muted small' }, `${items.length} question${items.length === 1 ? '' : 's'} · Key formulas, verified answers & traps`)),
        readiness ? h('div', { class: 'readiness-card compact' },
          h('div', { class: 'readiness-head' },
            h('span', { class: 'readiness-score tabular' }, `${readiness.pct}%`),
            h('div', { class: 'readiness-meta' },
              h('b', {}, 'Readiness Estimate'),
              h('span', { class: 'muted small' }, readiness.label))),
          h('div', { class: 'meter' }, h('i', { style: { width: `${readiness.pct}%` } })),
          readiness.breakdown ? h('div', { class: 'readiness-bd small muted' },
            `${readiness.breakdown.secure} secure · ${readiness.breakdown.learning} learning · ${readiness.breakdown.shaky} shaky`) : null) : null));

    const constantsCard = constants.length ? h('section', { class: 'card cheat-constants' },
      h('div', { class: 'cheat-section-head' }, icon('layers'), h('h2', {}, 'Given Constants')),
      h('div', { class: 'constants-list' }, constants.map((c) => h('div', { class: 'constant-item' },
        h('span', { class: 'constant-name' }, ...inlineMath(c)))))) : null;

    if (!items.length) {
      fill(body, hero, constantsCard,
        h('div', { class: 'empty' },
          h('b', {}, 'No solved questions yet'),
          'Open or start a lesson on any question first, then come back for your exam cheat sheet.',
          h('div', { style: { marginTop: 'var(--s4)' } },
            h('button', { class: 'btn primary sm', type: 'button', onclick: () => go(`/u/${jobId}`) }, 'Back to questions'))));
      return;
    }

    const cards = items.map((q) => h('article', { class: 'card cheat-card' },
      h('header', { class: 'cheat-card-head' },
        h('span', { class: 'qn' }, qLabel(q.qid)),
        q.topic ? h('span', { class: 'chip' }, q.topic) : null,
        q.part ? h('button', {
          class: 'btn quiet sm cheat-jump', type: 'button',
          onclick: () => go(`/l/${jobId}/${q.part}`),
        }, icon('play'), 'Lesson') : null),
      q.keySentence ? h('div', { class: 'cheat-key msg-body' }, ...mathBlocks(q.keySentence)) : null,
      q.answer && (q.answer.option || q.answer.text) ? h('div', { class: 'cheat-answer' },
        h('span', { class: 'cheat-label' }, icon('check'), 'Verified Answer'),
        h('div', { class: 'cheat-answer-val msg-body' },
          q.answer.option ? h('span', { class: 'cheat-opt' }, q.answer.option) : null,
          q.answer.text ? h('span', {}, ...inlineMath(q.answer.text)) : null)) : null,
      q.formulas?.length ? h('div', { class: 'cheat-block' },
        h('span', { class: 'cheat-label' }, 'Core Formulas'),
        h('ul', { class: 'cheat-formulas' }, q.formulas.map((f) => h('li', { class: 'msg-body' }, ...inlineMath(f))))) : null,
      q.values?.length ? h('div', { class: 'cheat-block' },
        h('span', { class: 'cheat-label' }, 'Key Values'),
        h('ul', { class: 'cheat-values' }, q.values.map((v) => h('li', { class: 'msg-body' }, ...inlineMath(formatKeyValue(v)))))) : null,
      q.trap ? h('div', { class: 'cheat-trap' },
        icon('help'),
        h('div', {}, h('b', {}, 'Common Trap: '), ...inlineMath(q.trap))) : null));

    fill(body, hero, constantsCard, h('section', { class: 'cheat-grid' }, cards));
  }

  fetchCheatsheet(jobId)
    .then((data) => { if (alive) render(data || {}); })
    .catch((e) => {
      if (!alive) return;
      fill(body,
        h('div', { class: 'empty' },
          h('b', {}, 'Could not load cheat sheet'),
          friendly(e),
          h('div', { style: { marginTop: 'var(--s4)', display: 'flex', gap: 'var(--s2)', justifyContent: 'center' } },
            h('button', { class: 'btn secondary sm', type: 'button', onclick: () => go(`/u/${jobId}`) }, 'Back to the questions'),
            h('button', { class: 'btn primary sm', type: 'button', onclick: () => cheatView(root, jobId) }, 'Try again'))));
    });

  return () => { alive = false; };
}
