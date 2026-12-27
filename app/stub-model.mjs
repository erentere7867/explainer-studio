// Stands in for the model in the app's tests and the free test server: an OpenAI-style endpoint that answers from a few
// rules, so the agent, ideas and practice can be used without a paid call. `node app/stub-model.mjs [port]` runs it alone;
// point the app at it with APP_MODEL=openai:stub@http://127.0.0.1:<port>/v1 and any OPENAI_API_KEY.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const call = (name, args, i = 0) => ({ index: i, id: `call-${Date.now()}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const QUESTION = (idea, k) => ({ text: `A crate of mass {{m}} kg is pushed with acceleration {{a}} m/s². What net force acts on it? (version ${k})`, given: { m: [2, 40, 1], a: [1, 9, 0.5] }, steps: ['Newton: $F = ma$.', '$F = {{m}} \\times {{a}} = {{F}}$ N.'],
  python: "F = m * a\nmistake('divided', m / a, 'divided the mass by the acceleration')\nmistake('added', m + a, 'added the two')\nmistake('weight', m * 9.8, 'used g instead of the acceleration')\nanswer(F, unit='N')", idea });

/** The answer to a request: { text } or { tools }. */
export function answer({ messages, tools }) {
  const system = messages[0].content, last = messages.at(-1), said = String(Array.isArray(last.content) ? last.content.find((x) => x.type === 'text')?.text : last.content);
  if (system.startsWith('You keep the list of ideas')) return { text: JSON.stringify(Object.fromEntries([...said.matchAll(/^(\d+)\. (.+)$/gm)].map(([, n, name]) => [n, { idea: name, subject: 'Test', needs: [] }]))) };
  if (system.startsWith('You plan how someone new')) {
    const want = said.split('LEARNER SAYS: ').at(-1).split('. What for')[0], had = said.split('\n').find((l) => l.toLowerCase().startsWith(`${want.toLowerCase()} from zero: `));
    return { text: JSON.stringify(want === '???' ? {} : had ? { take: had.split(': ')[0] } : { name: want, parts: [{ name: 'See what it is', steps: [`What ${want.toLowerCase()} is`, 'Give exact steps: algorithms'] }, { name: 'Write your first programs', steps: ['Get VS Code and run your first program', 'Make it remember: variables', 'Make it choose: conditions', 'Repeat work: loops'] }, { name: 'Make something of your own', steps: ['Build a small program'] }] }) };
  }
  if (system.startsWith('You know what students take')) { const keys = /^KEYS[^:]*: (.+)$/m.exec(said)[1].split(', '); return { text: JSON.stringify(Object.fromEntries(keys.map((k) => [k, ['Linear algebra', 'Calculus', 'Physics', 'Circuit theory', 'Programming in C', 'General chemistry']]))) }; }
  if (system.startsWith('You plan what a course covers')) { const name = /^COURSE: (.+)$/m.exec(said)[1]; return { text: JSON.stringify({ topics: name === 'Linear algebra' ? ['Systems of linear equations', 'Matrix multiplication', 'Determinants', 'Eigenvalues'] : [`Basics of ${name.toLowerCase()}`, `Methods of ${name.toLowerCase()}`, `Problems in ${name.toLowerCase()}`] }) }; }
  if (system.startsWith('You translate the names')) return { text: JSON.stringify(Object.fromEntries([...said.matchAll(/^(\d+)\. (.+)$/gm)].map(([, n, name]) => [n, { 'Linear algebra': 'Lineer cebir', Physics: 'Fizik', Medicine: 'Tıp', Determinants: 'Determinantlar' }[name] || name]))) };
  if (system.startsWith('A student types into the search box')) return { text: JSON.stringify({ names: /lineer|cebir/i.test(said.split('THEY TYPED:')[1]) ? ['Linear algebra'] : [] }) };
  if (system.startsWith('You are the tutor of a study app, meeting')) {
    const asked = messages[1].content, text = asked.split('THE STUDENT WRITES: ').at(-1), sat = (x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase(), m = (re) => re.exec(text), reply = (say, tap = []) => ({ tools: [call('reply', { say, tap })] });
    if (last.role === 'tool') return reply(`Understood: ${text.slice(0, 60)}.`);
    if (/not sure/i.test(text)) return reply('Could you say why a nerve fires?', ['Yes', 'Never had it']);
    const exam = m(/(physics|linear algebra) (?:is )?on (\d{4}-\d\d-\d\d)/i), seen = m(/physics.*topic (\d+)/i), lost = m(/lost at (.+)/i), set = { ...(/exam/i.test(text) && !exam && { goal: 'exam' }), ...(/medicine/i.test(text) && { major: 'Medicine', school: 'university' }), ...(/2nd year/i.test(text) && { year: 2 }) }, add = [m(/add (\w+)/i)?.[1], exam && !asked.toLowerCase().includes(`- ${exam[1].toLowerCase()},`) && exam[1]].filter(Boolean).map(sat);
    const topic = lost && asked.match(/- (.+?), (?:no )?exam.*Topics: (.+)/g)?.map((l) => [/- (.+?),/.exec(l)[1], Number(new RegExp(`(\\d+) ${lost[1]}`, 'i').exec(l)?.[1])]).find(([, n]) => n);
    const calls = [Object.keys(set).length && ['answer', set], add.length && ['courses', { add }], exam && ['exam', { course: sat(exam[1]), date: exam[2] }], seen && ['progress', { course: 'Physics', covered_up_to: Number(seen[1]) }], topic && ['progress', { course: topic[0], not_understood: [topic[1]] }],
      text === 'Yes' && /TUTOR: Could you say why a nerve fires/.test(asked) && ['progress', { course: 'Physiology', covered_up_to: 2 }], /skip/i.test(text) && ['leave_open', {}]].filter(Boolean);
    return calls.length ? { tools: calls.map(([name, args], i) => call(name, args, i)) } : reply(`Understood: ${text.slice(0, 60)}.`);
  }
  if (system.startsWith('Someone wants to learn a field')) { const f = said.split(': ').at(-1); return { text: JSON.stringify({ seen: `You have met ${f.toLowerCase()} more often than you think.`, is: `${f} is about seeing how it works.` }) }; }
  if (system.startsWith('You write practice questions')) {
    const n = Number(/Write (\d+) question/.exec(said)?.[1]) || 1, ideas = (/IDEAS[^:]*: (.+)/.exec(said)?.[1] || 'Forces').split('; ');
    return { text: Array.from({ length: n }, (_, k) => JSON.stringify(QUESTION(ideas[k % ideas.length], `${Date.now() % 1e6}${k}`))).join('\n') };
  }
  if (system.startsWith('Solve the question independently')) return { text: JSON.stringify({ python: 'answer(m * a, unit="N")' }) };
  if (system.startsWith('Read uploaded') && JSON.stringify(last.content).includes('PHYSIOLOGY 201')) {
    return { text: JSON.stringify({ is_study_question: true, material_type: 'notes', title: 'Physiology 201', subject: 'physiology', summary: 'How cells signal.', formulas: [], traps: [], exams: [{ kind: 'midterm', title: 'Midterm', date: '2999-01-21' }], syllabus: true,
      topics: ['Cell membranes', 'Nerve signals, muscle contraction'].map((title, i) => ({ id: `t0${i + 1}`, type: 'topic', title, summary: title, knows: '', concepts: [title.toLowerCase()], depth: 'short' })) }) };
  }
  if (system.startsWith('You are about to teach a whole subject')) return { text: 'Vectors are bold. Blue: vectors.' };
  if (system.startsWith('Read uploaded')) return { text: JSON.stringify({ is_study_question: true, material_type: 'questions', title: 'Midterm 2023', subject: 'Physics', paper: { how: 'Open-ended: one long problem in three parts, a symbolic result first.', minutes: 90 }, questions: [{ text: 'A sphere of radius $a$ holds a charge density $\\rho = kr$. Find $E$ inside and outside.', topic: "Gauss's law" }, { text: 'Find the work done by $F = (y, x)$ along $y = x^2$ from (0,0) to (1,1).', topic: 'Line integrals' }] }) };
  if (!tools) return { text: '{}' };
  if (said.startsWith('[The app, not the student]')) return { text: JSON.stringify({ summary: 'They tried the app.', changes: [{ action: 'add', text: 'Uses the Griffiths textbook.' }], knows: [], lacks: [] }) };
  if (last.role === 'tool') return { text: last.content.startsWith('Error') ? `That did not work: ${last.content.slice(7)}` : 'Done. Anything else?' };
  const message = said.replace(/^\[UPDATE\][\s\S]*?\n\n/, '').replace(/^(?:\[(?:On the page|The lesson switch|With a photo)[^\n]*(?:\n|$))+/, '').split('STUDENT: ').at(-1).trim(), m = (re) => re.exec(message)?.[1]?.trim();
  const told = /^!(\w+) (\{.*\})$/s.exec(message); // "!exam {…}": that call, as written
  if (told) return { tools: [{ ...call(told[1], {}), function: { name: told[1], arguments: told[2] } }] };
  if (said.includes('SCREEN')) {
    const id = /^- (\S+) \[/m.exec(said)?.[1];
    if (/Check my/.test(message)) return { text: 'The first line is right. The second drops a factor. <verdict status="wrong" mistake="forgot the factor 1/2"/>' };
    if (/draw/i.test(message)) return { text: 'Look:\n<draw>\narrow((0, 0), (0, 2), "new")\n</draw>\nThe arrow is new. <draw>\nnothing_like_this()\n</draw>\nThat is all. <circle target="new"/>' };
    return { text: `Look at ${id ? `<circle target="${id}"/>` : ''}this part first. The numbers agree: <calc expr="12.01/0.5" unit="L/mol"/>. <seek part="1"/>` };
  }
  if (m(/teach me (.+?)[.?!]*$/i)) return { tools: [call('lesson', { ideas: m(/teach me (.+?)[.?!]*$/i).split(/ and |, /) })] };
  if (/quiz me|practi[sc]e/i.test(message)) return { tools: [call('practise', { ideas: m(/on (.+?)[.?!]*$/i) ? [m(/on (.+?)[.?!]*$/i)] : [] })] };
  if (/what should|plan/i.test(message)) return { tools: [call('what_next', {})] };
  if (/remember (.+)/i.test(message)) return { tools: [call('remember', { changes: [{ action: 'add', text: m(/remember (.+)/i) }] })] };
  if (/never (?:learned|had) (.+)/i.test(message)) return { tools: [call('remember', { lacks: [m(/never (?:learned|had) (.+?)[.?!]*$/i)] })] };
  if (/slowly/i.test(message)) return { text: 'One step after the other. '.repeat(12), delay: 40 };
  if (/draw/i.test(message)) return { text: 'Here:\n<draw>\ncircle((0, 0), 1, "ball")\n</draw>\nA circle.' };
  if (/ask me/i.test(message)) return { tools: [call('ask_student', { question: 'Which exam is it?', options: ['Midterm', 'Final'] })] };
  if (said.includes('[The lesson switch is on')) return { tools: [call('lesson', { ideas: [message] })] };
  if (said.includes('[With a photo.]')) return { text: 'The second line is wrong. <verdict status="wrong" idea="Gauss\'s law" mistake="used the outer radius"/>' };
  if (/solve/i.test(message)) return { tools: [call('lesson', { from_message: true })] };
  return { text: `You said: ${message.slice(0, 200)}. And <calc expr="6*7"/> is worked out.` };
}

/** Starts the endpoint; `reply` may answer a request itself (null: the rules above). `asked` holds every request seen. */
export function startStubModel({ port = 0, reply = () => null } = {}) {
  const asked = [], server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    asked.push(body);
    const a = (await reply(body)) || answer(body), send = (choice, extra = {}) => res.write(`data: ${JSON.stringify({ choices: choice ? [choice] : [], ...extra })}\n\n`);
    if (a.status) { res.writeHead(a.status, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'stub' })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (a.reasoning) send({ delta: { reasoning_content: a.reasoning } });
    for (const piece of a.text?.match(/[\s\S]{1,24}/g) || []) { send({ delta: { content: piece } }); if (a.delay) await new Promise((ok) => setTimeout(ok, a.delay)); }
    if (a.tools) send({ delta: { tool_calls: a.tools } });
    send({ delta: {}, finish_reason: a.finish || (a.tools ? 'tool_calls' : 'stop') });
    send(null, { usage: { prompt_tokens: Math.round(raw.length / 4), prompt_cache_hit_tokens: 0, completion_tokens: Math.round((a.text || '').length / 4) } });
    res.end('data: [DONE]\n\n');
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => { const { port: p } = server.address(); ok({ asked, model: `openai:stub@http://127.0.0.1:${p}/v1`, close: () => server.close() }); }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) startStubModel({ port: Number(process.argv[2]) || 8898 }).then((s) => console.log(`stub model: APP_MODEL=${s.model}`));
