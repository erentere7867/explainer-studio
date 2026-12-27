// Makes one lesson, from a brief to what students play: three sketches of how to teach it, the best one chosen by someone else,
// then one long session in which the maker writes, looks, corrects and hands in. A session cut short goes on where it stopped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { work } from '../ai/agent.mjs';
import { totals } from '../ai/prices.mjs';
import { parseJsonAnswer, stream } from '../ai/provider.mjs';
import { emit } from '../events.mjs';
import { readJsonSafeSync, writeAtomicSync } from '../shared/fs.mjs';
import { closeBrowser, openStudio } from '../stage/studio.mjs';
import { fullest, layOut } from '../stage/timeline.mjs';
import { soundtrack, spoken } from '../stage/voice.mjs';
import { checkVoice } from '../tts.mjs';
import { aboutText, briefText, knownText } from './brief.mjs';
import { createReviewer } from './review.mjs';
import { LEGEND, clock, transcript } from './transcript.mjs';
import { filesIn, openWorkshop, SHARED } from './workshop.mjs';

const text = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').trim();
const PROMPTS = Object.fromEntries(['teacher', 'stage', 'sketch', 'choose', 'plan', 'check', 'critic', 'student'].map((n) => [n, text(`./prompts/${n}.md`)]));
/** What the maker works by, the same for every lesson of a kind, so the provider reads all of it from its cache. */
const system = (what, folder, files) => [
  PROMPTS.teacher, PROMPTS.stage,
  `# AN EXAMPLE\n${what}, to see how the code reads. How yours looks and is told is up to you and your topic.`,
  `\`\`\`js\n${files.map((f) => `// parts/${f}.js\n${text(`./examples/${folder}/${f}.js`)}`).join('\n\n')}\n\`\`\``,
].join('\n\n');
const TOPIC = system('A whole lesson on determinants, which students found plain and clear', 'determinants', ['shared', '01-one-number', '02-the-formula', '03-zero-and-minus', '04-row-steps', '05-three-by-three', '06-along-a-row', '07-exam']);
const PROBLEM = system('A whole lesson about one problem: two blocks tied together over a pulley, how fast they speed up and how hard the string pulls', 'two-blocks', ['shared', '01-who-wins', '02-straighten-it', '03-cut-the-string', '04-the-next-one']);
/** Three ways to look for an explanation, so that the sketches are not three times the same. */
const LENSES = [
  'Build the reason on something the student can already work out by hand, one piece after the other.',
  'Build the reason on one picture in which something moves, and on what changes and what stays the same while it does.',
  'Build the reason on a problem the student can almost solve with what they know, and on the place where that stops working.',
];
/** What a student who waits is told the maker is doing. */
const DOING = {
  write_file: 'Writing the lesson', edit_file: 'Making it better', read_file: 'Reading what came before', python: 'Working out the numbers',
  watch: 'Watching it', review: 'Having it checked', finish: 'Recording the voice',
};
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

/** Three ideas for the lesson and the one a student would learn most from: { sketch, why, take, careful }. */
async function chooseIdea({ told, model, say, count, log }) {
  const ask = async (stage, content) => { const r = await stream(model, { stage, system: PROMPTS[stage], effort: 'high', messages: [{ role: 'user', content }], log }); count(stage, r); return r.text.trim(); };
  say('sketching', 'Trying three ways to explain it');
  const sketches = await Promise.all(LENSES.map((lens) => ask('sketch', `${told}\n\n${lens}`)));
  say('choosing', 'Choosing the one that makes it click');
  const pick = parseJsonAnswer(await ask('choose', `${told}\n\n${sketches.map((s, i) => `=== TEACHER ${i + 1} ===\n${s}`).join('\n\n')}`));
  return { ...pick, sketch: sketches[pick.best - 1] || sketches[0], sketches };
}

/** The first message of the work: the brief, how to teach it, what is in the folder already, and the problem's picture. */
function opening({ brief, told, idea, folder }) {
  const file = brief.question?.file, mime = file && MIME[extname(file).toLowerCase()];
  const words = [
    told,
    idea && `HOW TO TEACH IT. Of three ways, this one was chosen by a student: ${idea.why}\n\n${idea.sketch}`,
    idea?.take && `Worth taking from the others: ${idea.take}`,
    idea?.careful && `Where a student could still get lost: ${idea.careful}`,
    brief.source || brief.request ? `The lesson in your folder: ${folder}` : 'Your folder is empty. Make the lesson.',
  ].filter(Boolean).join('\n\n');
  return { role: 'user', content: [...(mime ? [{ type: 'image_url', image_url: { url: `data:${mime};base64,${readFileSync(file, 'base64')}` } }] : []), { type: 'text', text: words }] };
}

/** Resolves with what the maker handed in; the lesson stands in `dir`. `library(id)`: the folder of another lesson. */
export async function makeLesson({ dir, brief, model, voice, library = null, log = console.log }) {
  checkVoice(voice);
  mkdirSync(join(dir, 'parts'), { recursive: true });
  const at = (f) => join(dir, f), calls = readJsonSafeSync(at('calls.json'), []), started = Date.now(), told = briefText(brief);
  const count = (stage, { usage = {}, ms = 0, model: by = model }) => {
    calls.push({ stage, ...usage, ms }); writeFileSync(at('calls.json'), JSON.stringify(calls));
    emit('cost', { stage, model: by, input: usage.input ?? null, cached: usage.cached ?? null, output: usage.output ?? null, thinking: usage.thinking ?? null, usd: usage.cost ?? null, ms });
  };
  const say = (stage, label) => { emit('stage', { stage, label }); log(`— ${label}`); };
  const studio = await openStudio();
  try {
    let idea = readJsonSafeSync(at('sketch.json'));
    if (!idea && !brief.source && !brief.question && !brief.request) {
      idea = await chooseIdea({ told, model, say, count, log });
      writeFileSync(at('sketch.json'), JSON.stringify(idea, null, 1));
    }
    const waiting = brief.question || brief.request, readers = createReviewer({ model, prompts: PROMPTS, topic: aboutText(brief), known: knownText(brief), record: count, log });
    const shop = openWorkshop({ dir, studio, library, log, reviewer: { ...readers, ...(waiting && { plan: null }) },
      publish({ raw, about, quiz }) { say('recording', 'Recording the voice'); return record({ dir, studio, raw, about, quiz, voice, log, onUse: (use) => count('voice', use) }); } });
    await shop.play();
    const messages = readJsonSafeSync(at('session.json'), []), again = messages.length > 0;
    if (!again) messages.push(opening({ brief, told, idea, folder: shop.report() }));
    say('writing', again ? 'Going on with the lesson' : 'Writing the lesson');
    // Thought goes into the plan (notes.md) and into corrections. In between the parts are written straight from the plan: thinking there
    // writes everything twice. One that a single student waits for has to be there soon, and cost less.
    const effort = () => (waiting || filesIn(dir).some((f) => f.name !== SHARED) ? 'low' : shop.planned() ? 'none' : 'high');
    const { done } = await work({ model, effort, system: brief.question ? PROBLEM : TOPIC, messages, tools: shop.tools, stage: 'lesson', log,
      goOn: 'The lesson is not handed in yet. Go on with it, and call finish when it is good.',
      save: (m) => writeAtomicSync(at('session.json'), JSON.stringify(m)),
      onStep({ n, usage, ms, calls: used, text: said }) {
        count('lesson', { usage, ms });
        if (DOING[used[0]]) emit('stage', { stage: used[0], label: DOING[used[0]] });
        log(`step ${n}: ${used.join(', ') || 'no tool'}${said?.trim() ? ` · ${said.trim().replace(/\s+/g, ' ').slice(0, 160)}` : ''} (${(ms / 1000).toFixed(0)} s, ${usage.thinking || 0} thinking)`);
      } });
    writeAtomicSync(at('session.json'), JSON.stringify(messages, (k, v) => (k === 'url' ? '' : v))); // what is kept of it does without the pictures
    const { cost } = totals(calls), took = Math.round((Date.now() - started) / 1000);
    log(`done in ${clock(took)}: ${clock(done.dur)} long, $${cost?.toFixed(4)}`);
    emit('done', { seconds: done.dur, usd: cost, took });
    return done;
  } finally { await studio.close(); await closeBrowser(); }
}

/** The finished lesson: its real voice, its timing by that voice, its cover, and what others read of it. */
async function record({ dir, studio, raw, about, quiz, voice, log, onUse }) {
  const at = (f) => join(dir, f), speech = await spoken(raw.says.map((s) => s.text), voice, { log, onUse }), lesson = layOut(raw, speech, { title: about.title });
  await soundtrack(lesson, speech, at('voice.m4a'));
  const [cover] = await studio.pictures(lesson, [{ t: fullest(lesson) }], { across: 1, down: 1, width: 960 });
  writeFileSync(at('cover.jpg'), cover);
  writeAtomicSync(at('lesson.md'), `# ${about.title}\n\n${about.goal}\n\n${LEGEND}\n\n${transcript(lesson)}\n`);
  writeAtomicSync(at('about.json'), JSON.stringify({ ...about, dur: lesson.dur, parts: lesson.parts, quiz }, null, 1));
  writeAtomicSync(at('lesson.json'), JSON.stringify(lesson)); // last: a folder with it holds a whole lesson
  return { ...about, dur: lesson.dur };
}
/** Records a finished lesson again, with another voice. */
export async function recordAgain({ dir, voice, log = console.log }) {
  checkVoice(voice);
  const studio = await openStudio(), { dur, parts, quiz, ...about } = readJsonSafeSync(join(dir, 'about.json'));
  try {
    const { raw, errors } = await studio.run(filesIn(dir));
    if (errors.length) throw new Error(`${errors[0].file}, line ${errors[0].line}: ${errors[0].message}`);
    return await record({ dir, studio, raw, about, quiz, voice, log });
  } finally { await studio.close(); await closeBrowser(); }
}
