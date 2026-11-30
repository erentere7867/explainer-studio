import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = the 4s subshell, orange = the 3d subshell, green = unpaired electrons, purple = the ions.
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)', GREEN = 'var(--q-green)';
const OPTS = ['I, III and IV', 'I and III', 'I and II', 'I, II and IV', 'I and IV'];

// Orbital boxes: each box holds up to 2 electrons with opposite spins (↑↓). fills = electrons per box.
function boxes(x, y, label, fills, { id, color = 'var(--ink)', later = false } = {}) {
  const up = (cx) => `<path d="M${cx - 9} ${y + 46} V${y + 14} M${cx - 17} ${y + 24} L${cx - 9} ${y + 12} L${cx - 1} ${y + 24}" stroke="var(--yellow)" stroke-width="4" fill="none"/>`;
  const down = (cx) => `<path d="M${cx + 9} ${y + 14} V${y + 46} M${cx + 1} ${y + 36} L${cx + 9} ${y + 48} L${cx + 17} ${y + 36}" stroke="var(--q-blue)" stroke-width="4" fill="none"/>`;
  const b = fills.map((_, i) => `<rect x="${x + i * 64}" y="${y}" width="64" height="60" fill="none" stroke="${color}" stroke-width="3"/>`).join('');
  const a = fills.map((n, i) => (n >= 1 ? up(x + i * 64 + 32) : '') + (n === 2 ? down(x + i * 64 + 32) : '')).join('');
  return `<g ${id ? `id="${id}" ` : ''}class="${later ? 'later ' : ''}f">${b}${a}
    <text x="${x + fills.length * 32}" y="${y + 92}" text-anchor="middle" font-size="25" fill="var(--muted)">${label}</text></g>`;
}

// Electron "addresses": shells are floors, subshells are rooms, orbitals are boxes holding two electrons each.
const building = `
  <rect class="d" x="20" y="20" width="840" height="340" rx="12" fill="none" stroke="var(--muted)" stroke-width="3"/>
  <g class="f"><line x1="20" y1="140" x2="860" y2="140" stroke="var(--muted)" stroke-width="2"/><line x1="20" y1="280" x2="860" y2="280" stroke="var(--muted)" stroke-width="2"/></g>
  <text class="f" x="34" y="90" font-size="25" fill="var(--muted)">shell 4</text>
  <text class="f" x="34" y="220" font-size="25" fill="var(--muted)">shell 3</text>
  <text class="f" x="34" y="330" font-size="25" fill="var(--muted)">shells 1, 2</text>
  ${boxes(180, 40, '4s: 1 box', [0], { color: BLUE })}
  ${boxes(180, 160, '3s', [2])}${boxes(270, 160, '3p: 3 boxes', [2, 2, 2])}${boxes(490, 160, '3d: 5 boxes', [0, 0, 0, 0, 0], { color: ORANGE })}
  <text class="f" x="180" y="330" font-size="25" fill="var(--muted)">[Ar] core: 18 electrons in shells 1–3</text>`;

export default {
  label: 'Question 4',
  topic: 'Electron configurations of transition metal ions, unpaired electrons and magnetism',
  scenes: [
    S('Question 4', 'wide',
      B('Question four. Two ions are given. X two plus has the configuration argon, 3d9. Y three plus has argon, 3d3. Based on these, which statements are correct?',
        M('\\purple{\\ce{X^2+}}: [\\ce{Ar}]\\,3d^9 \\qquad \\purple{\\ce{Y^3+}}: [\\ce{Ar}]\\,3d^3'),
        List(['**I.** The neutral X atom has one electron in its outermost $s$ orbital.', '**II.** The neutral Y atom has two electrons in its outermost $s$ orbital.',
          '**III.** The $\\ce{Y^2+}$ cation contains four unpaired electrons.', '**IV.** The $\\ce{X+}$ cation is paramagnetic.']),
        Opts(OPTS, { id: 'o', cols: 5 })),
      B('Statement one: neutral X has one electron in its outermost s orbital. Two: neutral Y has two electrons in its outermost s orbital. Three: the Y two plus ion has four unpaired electrons. Four: the X plus ion is paramagnetic.'),
      B('So: we’re given two ions by their electron arrangement. We must work out which atoms they are, and then test four statements about them.',
        Box('rule', 'In one line', 'two ions given by their electrons · find the atoms · test **4 statements**')),
    ),
    S('Picture it: where electrons live', 'split',
      B('Electrons live at addresses, a bit like people in a building. The shell is the floor: 1, 2, 3, 4. Higher floors are further from the nucleus.',
        Svg(880, 380, building, { to: 'R', scale: 1.0 }), T('**Shell** = the floor: 1, 2, 3, 4 (further out = higher)')),
      B('Each floor has rooms called subshells, named s, p and d. An s room has one box, a p room three, a d room five. Each box, called an orbital, holds at most two electrons.',
        T('**Subshells** = rooms: {blue|s (1 box)}, p (3 boxes), {orange|d (5 boxes)}. **Orbital** = a box: at most **2 electrons**')),
      B('So 3d9 means: shell 3, the d room, holding 9 electrons. And argon in brackets is shorthand for the 18 inner electrons of argon.',
        M('[\\ce{Ar}]\\,\\orange{3d^9} = 18\\ e^- + \\orange{9 \\text{ in 3d}}')),
      B('A puzzle. X two plus has nine d electrons. The neutral atom has two more electrons. So does neutral X simply have 3d11? Pause and think.',
        Box('warn', 'Puzzle', '$\\ce{X^2+}$ is $3d^9$. Neutral X has 2 more electrons. Is it $3d^{11}$?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('It can’t be: a d room holds at most ten electrons. The two extra electrons go into the 4s room. And that tells us the key fact about these metals.',
        T('A d room holds at most **10**. The 2 extra electrons sit in {blue|**4s**}.')),
      B('When transition metals become positive ions, they lose their 4s electrons first, before any 3d electrons. 4s is filled before 3d, but it is also emptied first.',
        Box('idea', 'The big idea', '**Transition metals lose their {blue|4s} electrons first.** Filled first, emptied first.')),
      B('So to find the atom, add electrons back. The plan: one, count electrons to find the element. Two, write the neutral atom. Three, remove electrons to make the ions. Four, draw the boxes to count unpaired electrons.',
        T('**Plan:** ① count $e^-$ → element ② neutral atom ③ make the ions (4s first) ④ boxes → unpaired $e^-$')),
    ),
    S('The tool: filling boxes', 'split',
      B('Electrons fill the lowest energy rooms first: 3s, then 3p, then 4s, and only then 3d.',
        M('\\dots 3s \\rightarrow 3p \\rightarrow \\blue{4s} \\rightarrow \\orange{3d} \\rightarrow 4p')),
      B('Inside a room, electrons spread out one per box first, all spinning the same way, before any pair up. Like passengers on a bus taking empty double seats before sitting next to someone. This is Hund’s rule.',
        Box('rule', 'Hund’s rule', 'one electron per box first (↑ ↑ ↑), pairing (↑↓) only when every box has one'),
        Svg(460, 300, boxes(0, 0, '3d³: three single arrows', [1, 1, 1, 0, 0]) + boxes(0, 170, '3d⁷: five ↑, then two pair up', [2, 2, 1, 1, 1]), { to: 'R', scale: 1.2 })),
      B('A single arrow in a box is an unpaired electron. Try it: how many unpaired electrons does 3d3 have? And 3d7? Pause.',
        T('{green|**Unpaired electron**} = a single arrow in a box. $3d^3$: ? $3d^7$: ?'), pause(5)),
      B('3d3 has three unpaired electrons. 3d7 fills five boxes singly, then pairs two: three unpaired again.',
        T('$3d^3$ → {green|3 unpaired} · $3d^7$ → {green|3 unpaired}')),
    ),
    S('Step 1 of 4 · Which elements are X and Y?', 'wide',
      B('X two plus has argon’s 18 electrons plus 9, so 27 electrons. It lost two to become two plus, so the neutral atom has 29. Atomic number 29 is copper.',
        M('\\ce{X^2+}: 18 + 9 = 27\\ e^- \\;\\Rightarrow\\; \\ce{X}: 27 + 2 = 29\\ e^- \\;\\Rightarrow\\; \\textbf{copper (Cu)}')),
      B('Your turn for Y. Y three plus has argon plus 3d3. Which element is it? Pause.',
        M('\\ce{Y^3+}: [\\ce{Ar}]\\,3d^3 \\;\\Rightarrow\\; \\ce{Y} = \\ ?'), pause(5)),
      B('18 plus 3 is 21 electrons. Add back the three it lost: 24. Atomic number 24 is chromium.',
        M('\\ce{Y^3+}: 18 + 3 = 21\\ e^- \\;\\Rightarrow\\; \\ce{Y}: 24\\ e^- \\;\\Rightarrow\\; \\textbf{chromium (Cr)}'),
        Box('idea', 'Result 1', 'X = **copper** (29), Y = **chromium** (24)')),
    ),
    S('Step 2 of 4 · The neutral atoms: two famous exceptions', 'split',
      B('By the filling order, copper should be argon, 4s2, 3d9. But a completely full d room is especially stable, so one 4s electron moves into 3d. Copper is really argon, 3d10, 4s1.',
        M('\\ce{Cu}: [\\ce{Ar}]\\,\\orange{3d^{10}}\\,\\blue{4s^1} \\quad (\\text{not } 3d^9 4s^2)'),
        Svg(460, 330, boxes(0, 0, 'Cu: 3d¹⁰ full', [2, 2, 2, 2, 2], { color: ORANGE }) + boxes(370, 0, '4s¹', [1], { color: BLUE }) +
          boxes(0, 190, 'Cr: 3d⁵ half full', [1, 1, 1, 1, 1], { color: ORANGE }) + boxes(370, 190, '4s¹', [1], { color: BLUE }), { to: 'R', scale: 1.25 })),
      B('Chromium should be 3d4, 4s2. But a half full d room, one electron in every box, is also extra stable. So chromium is argon, 3d5, 4s1.',
        M('\\ce{Cr}: [\\ce{Ar}]\\,\\orange{3d^{5}}\\,\\blue{4s^1} \\quad (\\text{not } 3d^4 4s^2)')),
      B('Chromium and copper are the two exceptions you must know in this row. Both end up with just one 4s electron.',
        Box('rule', 'Exceptions', 'half-full ($d^5$) and full ($d^{10}$) d rooms are extra stable: **Cr and Cu are $4s^1$**')),
    ),
    S('Step 3 of 4 · Statements I and II', 'wide',
      B('So far: copper is argon, 3d10, 4s1, and chromium is argon, 3d5, 4s1.',
        M('\\ce{X = Cu}: [\\ce{Ar}]\\,3d^{10}\\,\\blue{4s^1} \\qquad \\ce{Y = Cr}: [\\ce{Ar}]\\,3d^{5}\\,\\blue{4s^1}')),
      B('Statement one: neutral X, copper, has one electron in its outermost s orbital, the 4s. True.',
        T('**I.** Cu has $\\blue{4s^1}$: one $s$ electron. ^^✓ True^^')),
      B('Statement two: neutral Y, chromium, has two electrons in 4s. False: thanks to the exception, chromium has only one.',
        T('**II.** Cr has $\\blue{4s^1}$, not $4s^2$. ~~✗ False~~')),
    ),
    S('Step 4 of 4 · The ions and their unpaired electrons', 'split',
      B('Statement three: chromium two plus. Chromium loses two electrons: its single 4s electron first, then one 3d electron. That leaves 3d4.',
        M('\\ce{Cr}\\ [\\ce{Ar}]3d^5 4s^1 \\xrightarrow{-2e^-} \\ce{Cr^2+}\\ [\\ce{Ar}]\\,\\orange{3d^4}'),
        Svg(460, 330, boxes(0, 0, 'Cr²⁺: 3d⁴', [1, 1, 1, 1, 0], { color: ORANGE }) + boxes(0, 190, 'Cu⁺: 3d¹⁰', [2, 2, 2, 2, 2], { color: ORANGE, id: 'cub', later: true }), { to: 'R', scale: 1.25 })),
      B('Four electrons in five boxes: one each, no pairs. Four unpaired electrons. Statement three is true.',
        T('**III.** $3d^4$: four single arrows → {green|4 unpaired}. ^^✓ True^^')),
      B('Statement four: copper plus. Copper loses just its 4s electron, leaving 3d10. Ten electrons fill all five boxes in pairs: no unpaired electrons.',
        M('\\ce{Cu}\\ [\\ce{Ar}]3d^{10}4s^1 \\xrightarrow{-e^-} \\ce{Cu+}\\ [\\ce{Ar}]\\,\\orange{3d^{10}}'), show('cub', { at: 'Ten electrons' })),
      B('Each unpaired electron acts like a tiny magnet, so atoms with unpaired electrons are pulled into a magnetic field. We call them paramagnetic. With every electron paired, copper plus is diamagnetic, not paramagnetic. Statement four is false.',
        T('{green|unpaired} → **paramagnetic** (attracted). All paired → **diamagnetic**. **IV.** ~~✗ False~~')),
    ),
    S('Answer and sense check', 'split',
      B('True statements: one and three. That is option B.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-B', { at: 'option B' }), strike('c-A', { at: 'option B' }), strike('c-C', { at: 'option B' }),
        strike('c-D', { at: 'option B' }), strike('c-E', { at: 'option B' })),
      B('The traps: statement two looks right if you forget chromium’s exception, and statement four looks right if you forget that copper plus is a full 3d10.',
        Box('warn', 'Traps', '**II** needs the Cr exception ($4s^1$). **IV** needs $\\ce{Cu+} = 3d^{10}$: all paired.', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? Ions of transition metals given by their configurations, and statements about s electrons, unpaired electrons or magnetism.',
        Box('rule', 'Clues', 'ions written as [noble gas] $3d^n$ · statements about **s electrons**, **unpaired electrons**, **para/diamagnetic**')),
      B('The recipe: count electrons and add back the charge to find the element. Write the neutral atom, remembering chromium and copper. Make the ions by removing 4s first. Then fill boxes with Hund’s rule and count single arrows.',
        Table([['', 'Recipe'], ['1', 'electrons of the ion + charge = atomic number → element'], ['2', 'neutral atom: fill 4s before 3d; **Cr, Cu are $4s^1$**'],
          ['3', 'ions: remove {blue|4s} first, then {orange|3d}'], ['4', 'boxes, one per box first → {green|unpaired} → para- or diamagnetic']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. An ion Z two plus has the configuration argon, 3d5. Which element is Z? What is the neutral atom’s configuration? And how many unpaired electrons does Z two plus have? Pause and solve it.',
        M('\\ce{Z^2+}: [\\ce{Ar}]\\,3d^5 \\quad \\Rightarrow \\quad \\ce{Z} = ?,\\ \\text{neutral configuration?},\\ \\text{unpaired in } \\ce{Z^2+}?'), pause(10)),
      B('18 plus 5 is 23 electrons; add back two: 25, manganese. Manganese is not an exception, so it is argon, 3d5, 4s2. The ion loses the two 4s electrons, leaving 3d5: five single arrows, five unpaired electrons, so it is paramagnetic.',
        M('23 + 2 = 25 \\Rightarrow \\textbf{Mn}: [\\ce{Ar}]\\,3d^5 4s^2 \\qquad \\ce{Mn^2+}: 3d^5 \\Rightarrow \\green{5\\ \\text{unpaired}}\\ (\\text{paramagnetic})'),
        Svg(330, 110, boxes(0, 0, 'Mn²⁺: 3d⁵', [1, 1, 1, 1, 1], { color: ORANGE }), { scale: 1.3 })),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself, out loud. Which electrons does a transition metal lose first? Which two elements are four s one? And what makes an ion paramagnetic? Pause.',
        List(['**1.** Which electrons are lost first?', '**2.** Which two elements are $4s^1$ in this row?', '**3.** What makes an ion paramagnetic?']), pause(7)),
      B('The 4s electrons go first. Chromium and copper are four s one, because half full and full d rooms are extra stable. And unpaired electrons make it paramagnetic.',
        List(['{blue|**1.** 4s first, then 3d}', '{orange|**2.** Cr ($3d^5$) and Cu ($3d^{10}$)}', '{green|**3.** at least one unpaired electron}'])),
      B('In one line: transition metals lose their 4s electrons first, and single arrows mean magnetism.',
        Box('idea', 'In one line', '**Lose {blue|4s} first. Single arrows = {green|unpaired} = paramagnetic.**')),
    ),
  ],
};
