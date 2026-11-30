import { B, Box, List, M, Mol, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: purple = lone-pair electrons, blue = bonds, pink = negative formal charge, green = positive.
const OPTS = ['−1', '+2', '0', '+1', '−2'];

// A Lewis structure N–N–O with bond orders, lone pairs and (later) formal charges.
function lewis(y, [b1, b2], lps, fcs, id) {
  const xs = [90, 270, 450];
  const bond = (x1, x2, n) => Array.from({ length: n }, (_, k) => {
    const dy = (k - (n - 1) / 2) * 14;
    return `<line x1="${x1 + 34}" y1="${y + dy}" x2="${x2 - 34}" y2="${y + dy}" stroke="var(--q-blue)" stroke-width="5"/>`;
  }).join('');
  const spots = { l: [[-46, -9], [-46, 9]], t: [[-9, -44], [9, -44]], b: [[-9, 44], [9, 44]], r: [[46, -9], [46, 9]] };
  const pairs = (x, where) => where.map((w) => spots[w].map(([dx, dy]) => `<circle cx="${x + dx}" cy="${y + dy}" r="5.5" fill="var(--q-purple)"/>`).join('')).join('');
  const colour = (fc) => (fc === 0 ? 'var(--muted)' : fc < 0 ? 'var(--pink)' : 'var(--q-green)');
  return `<g class="f">${bond(xs[0], xs[1], b1)}${bond(xs[1], xs[2], b2)}
    ${['N', 'N', 'O'].map((s, i) => `<text x="${xs[i]}" y="${y + 15}" text-anchor="middle" font-size="46" font-weight="800">${s}</text>`).join('')}
    ${lps.map((w, i) => pairs(xs[i], w)).join('')}</g>
    <g id="${id}" class="later f">${fcs.map((fc, i) => `<circle cx="${xs[i] + 40}" cy="${y - 54}" r="22" fill="none" stroke="${colour(fc)}" stroke-width="3"/>
      <text x="${xs[i] + 40}" y="${y - 45}" text-anchor="middle" font-size="24" font-weight="800" fill="${colour(fc)}">${fc > 0 ? '+' + fc : fc < 0 ? '−' + -fc : '0'}</text>`).join('')}</g>`;
}
const both = lewis(110, [3, 1], [['l'], [], ['t', 'r', 'b']], [0, 1, -1], 'fc1') +
  `<text class="f" x="530" y="122" font-size="26" fill="var(--muted)">①</text>` +
  lewis(330, [2, 2], [['t', 'b'], [], ['t', 'b']], [-1, 1, 0], 'fc2') + `<text class="f" x="530" y="342" font-size="26" fill="var(--muted)">②</text>`;

const n2o = { atoms: [{ el: 'N', p: [-2.2, 0, 0] }, { el: 'N', p: [0, 0, 0] }, { el: 'O', p: [2.2, 0, 0] }], bonds: [[0, 1, 3], [1, 2, 1]], height: 300, tilt: 0.3, spin: 0.5 };

export default {
  label: 'Question 17',
  topic: 'Lewis structures and formal charge: nitrous oxide, N₂O',
  scenes: [
    S('Question 17', 'wide',
      B('Question seventeen. When the most stable Lewis structure of the nitrous oxide molecule, N2O, used as an anaesthetic, laughing gas, in medicine, is drawn, what is the formal charge of the oxygen atom?',
        T('When the {blue#q1|**most stable Lewis structure**} of the nitrous oxide $\\ce{N2O}$ molecule, used as an anaesthetic (laughing gas) in medicine, is drawn, what is the {pink#q2|**formal charge of the oxygen atom**}?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: 'most stable' }), hl('q2', { at: 'formal charge' })),
      B('So: draw the best electron picture of laughing gas, then work out a bookkeeping charge on its oxygen.',
        Box('rule', 'In one line', 'draw the **best** Lewis structure of $\\ce{N2O}$ · want: the **formal charge** on O')),
    ),
    S('Picture it: Lewis structures', 'split',
      B('A Lewis structure shows where the outer electrons are: each line is a bond, a shared pair of electrons, and dots are lone pairs, electrons that belong to one atom only.',
        T('{blue|**line**} = a bond (2 shared electrons) · {purple|**dots**} = lone pairs'), Mol(n2o, { to: 'R' })),
      B('Count the electrons first. Nitrogen has five valence electrons, oxygen six: five plus five plus six is sixteen. Experiments show the atoms are joined nitrogen, nitrogen, oxygen, in a straight line.',
        M('2 \\times 5 + 6 = 16\\ e^- \\qquad \\ce{N - N - O}\\ (\\text{linear})')),
      B('Every atom wants eight electrons around it, an octet. A puzzle: sixteen electrons can be arranged in more than one way that gives every atom its octet. Which arrangement does nature prefer? Pause and think.',
        Box('warn', 'Puzzle', 'two different drawings both give every atom an **octet**. Which one is real?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Atoms don’t like to look charged. Formal charge checks, for each atom, whether it owns more or fewer electrons in the drawing than it brought. The best structure keeps these charges as close to zero as possible, and if there must be a negative charge, it goes on the most electronegative atom, the one that pulls electrons hardest.',
        Box('idea', 'The big idea', '**Best structure: formal charges near zero, and any “−” on the most electronegative atom.**')),
      B('The plan: one, learn formal charge. Two, draw the candidates. Three, give each atom its formal charge. Four, pick the winner.',
        T('**Plan:** ① formal charge ② draw candidates ③ charges on each atom ④ pick the winner')),
    ),
    S('The tool: formal charge', 'split',
      B('Think of the electrons as a shared bill. An atom fully owns its lone pair electrons, and it owns half of each bond, because a bond is shared between two atoms.',
        T('An atom **owns**: all its {purple|lone-pair electrons} + **half** of each {blue|bond}')),
      B('Formal charge is what it brought minus what it owns: valence electrons, minus lone pair electrons, minus half the bonding electrons.',
        M('FC = V - \\purple{L} - \\tfrac{1}{2}\\blue{B}'),
        Table([['Symbol', 'Meaning'], ['$V$', 'valence electrons of the free atom'], ['{purple|$L$}', 'electrons in its lone pairs'], ['{blue|$B$}', 'electrons in its bonds (2 per line)']], { to: 'R' })),
      B('Try it on the oxygen in water: six valence electrons, two lone pairs, so four, and two bonds, so four bonding electrons. Pause and work it out.',
        M('\\ce{O} \\text{ in } \\ce{H2O}: \\ 6 - 4 - \\tfrac{1}{2}(4) = \\ ?'), pause(5)),
      B('Six minus four minus two is zero. In water, oxygen looks exactly as neutral as a free oxygen atom.',
        M('6 - 4 - 2 = 0')),
    ),
    S('Steps 2–3 · Two candidates and their charges', 'split',
      B('Here are the two candidates. In the first, a triple bond joins the nitrogens and a single bond joins nitrogen to oxygen. In the second, two double bonds. Check: every atom has eight electrons around it in both.',
        Svg(560, 440, both, { to: 'R', scale: 1.25 }), T('① $\\ce{N#N-O}$   ② $\\ce{N=N=O}$: both give every atom an octet')),
      B('Structure one. The end nitrogen: five, minus two, minus three, is zero. The middle nitrogen: five, minus zero, minus four, is plus one. Now the oxygen: pause and work it out.',
        M('\\ce{N}: 5 - 2 - 3 = 0 \\qquad \\ce{N}: 5 - 0 - 4 = +1 \\qquad \\ce{O}: 6 - 6 - 1 = \\ ?'), pause(5)),
      B('Six minus six minus one: minus one.',
        show('fc1', { at: 'minus one' }), M('\\text{①}: \\ 0,\\ +1,\\ \\pink{-1}')),
      B('Structure two. The end nitrogen has two lone pairs and a double bond: five minus four minus two, minus one. The middle nitrogen, plus one. The oxygen: six minus four minus two, zero.',
        show('fc2', { at: 'Structure two' }), M('\\text{②}: \\ \\pink{-1},\\ +1,\\ 0')),
    ),
    S('Step 4 · Pick the winner', 'wide',
      B('Both structures have one minus one and one plus one, so the first rule, charges near zero, is a tie.',
        T('① $0, +1, -1$ and ② $-1, +1, 0$: **a tie** on “near zero”')),
      B('The second rule breaks the tie. Oxygen is more electronegative than nitrogen: it holds extra electrons better. So the structure with minus one on oxygen, structure one, is the most stable.',
        Box('rule', 'Tie-breaker', 'O is more electronegative than N → the “−” belongs on **O** → structure ① $\\ce{N#N-O}$')),
      B('So in the most stable structure, the formal charge on oxygen is minus one.',
        Box('answer', 'Result', 'formal charge of O = {pink|**−1**}', { id: 'r' }), hl('r', { at: 'minus one', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('Minus one: option A.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-A', { at: 'option A' })),
      B('The trap is C, zero: that’s oxygen’s formal charge in the second structure, the one that loses the tie. Plus two, plus one and minus two don’t appear on oxygen in either good structure.',
        strike('c-C', { at: 'The trap' }), strike('c-B', { at: 'Plus two' }), strike('c-D', { at: 'plus one' }), strike('c-E', { at: 'minus two' })),
      B('Sense check: the formal charges in each structure add up to zero, the charge of the neutral molecule.',
        List(['^^✓^^ $0 + 1 - 1 = 0$: matches a neutral molecule'], { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? They ask for the most stable, or best, Lewis structure, or for a formal charge, often of a small molecule or ion with several possible structures.',
        Box('rule', 'Clues', '“most stable / best Lewis structure” · “formal charge” · small molecules like $\\ce{N2O}$, $\\ce{OCN-}$, $\\ce{O3}$')),
      B('The recipe: count valence electrons, draw every structure that gives octets, compute formal charges with V minus L minus half B, then choose: closest to zero, and negative charge on the most electronegative atom.',
        Table([['', 'Recipe'], ['1', 'count valence electrons'], ['2', 'draw candidates with octets'], ['3', '$FC = V - L - B/2$ for every atom'], ['4', 'closest to 0; “−” on the most electronegative atom']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. Ozone, O3, has the structure O double bond O single bond O. The middle oxygen has one lone pair, the left one two lone pairs, and the right one three. What is the formal charge of the middle oxygen? Pause and solve it.',
        T('Ozone: $\\ce{O=O-O}$. Lone pairs: left 2, middle 1, right 3. **Formal charge of the middle O?**'), pause(9)),
      B('The middle oxygen: six valence electrons, two lone pair electrons, and three bonds, so six bonding electrons, half of which is three. Six minus two minus three: plus one.',
        M('6 - 2 - \\tfrac{1}{2}(6) = \\mathbf{+1} \\qquad (\\text{left O: } 0,\\ \\text{right O: } -1)')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What is the formal charge formula? What makes a Lewis structure the best one? And where should a negative formal charge go? Pause.',
        List(['**1.** The formal charge formula?', '**2.** What makes a structure best?', '**3.** Where does a “−” go?']), pause(7)),
      B('V minus L minus half B. Charges as close to zero as possible. And on the most electronegative atom.',
        List(['**1.** $FC = V - L - B/2$', '**2.** charges closest to zero', '**3.** on the most electronegative atom'])),
      B('In one line: formal charges near zero, and any minus on the most electronegative atom.',
        Box('idea', 'In one line', '**Formal charges near zero; any “−” on the most electronegative atom.**')),
    ),
  ],
};
