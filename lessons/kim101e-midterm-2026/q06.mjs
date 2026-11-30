import { B, Box, List, M, Mol, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = carbon, green = hydrogen, orange = oxygen, yellow = valence (outer) electrons.
const BLUE = 'var(--q-blue)', GREEN = 'var(--q-green)', ORANGE = 'var(--q-orange)';
const OPTS = ['32', '25', '45', '52', '76'];

// An atom as a nucleus with shells: inner electrons grey, outer (valence) electrons yellow.
const atom = (cx, cy, sym, color, inner, outer) => {
  const dots = (r, n, fill) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI - Math.PI / 2;
    return `<circle cx="${(cx + r * Math.cos(a)).toFixed(1)}" cy="${(cy + r * Math.sin(a)).toFixed(1)}" r="8" fill="${fill}"/>`;
  }).join('');
  return `<g class="f"><circle cx="${cx}" cy="${cy}" r="26" fill="${color}"/><text x="${cx}" y="${cy + 10}" text-anchor="middle" font-size="28" font-weight="800" fill="#0d1322">${sym}</text>
    <circle cx="${cx}" cy="${cy}" r="56" fill="none" stroke="var(--muted)" stroke-width="2"/>${dots(56, inner, 'var(--muted)')}
    <circle cx="${cx}" cy="${cy}" r="96" fill="none" stroke="var(--yellow)" stroke-width="2" stroke-dasharray="6 6"/>${dots(96, outer, 'var(--yellow)')}</g>`;
};
const atoms = `${atom(130, 130, 'C', BLUE, 2, 4)}${atom(430, 130, 'O', ORANGE, 2, 6)}
  <text class="f" x="130" y="268" text-anchor="middle" font-size="25">carbon: 2 inner + <tspan fill="var(--yellow)">4 outer</tspan></text>
  <text class="f" x="430" y="268" text-anchor="middle" font-size="25">oxygen: 2 inner + <tspan fill="var(--yellow)">6 outer</tspan></text>`;

// Lewis structure of 1-butanol: 14 single bonds (2 e⁻ each) and 2 lone pairs on O.
const lewis = (() => {
  const C = [110, 250, 390, 530], y = 160, O = 670;
  const t = (x, yy, s, c) => `<text x="${x}" y="${yy + 12}" text-anchor="middle" font-size="36" font-weight="800" fill="${c}">${s}</text>`;
  const ln = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--ink)" stroke-width="4"/>`;
  let bonds = '', letters = '';
  C.forEach((x, i) => {
    letters += t(x, y, 'C', BLUE) + t(x, y - 90, 'H', GREEN) + t(x, y + 90, 'H', GREEN);
    bonds += ln(x, y - 22, x, y - 64) + ln(x, y + 22, x, y + 64);
    if (i < 3) bonds += ln(x + 22, y, C[i + 1] - 22, y);
  });
  letters += t(20, y, 'H', GREEN) + t(O, y, 'O', ORANGE) + t(790, y, 'H', GREEN);
  bonds += ln(40, y, 88, y) + ln(552, y, O - 22, y) + ln(O + 24, y, 768, y);
  return `<g class="d">${bonds}</g><g class="f">${letters}</g>
    <g id="lps" class="later f"><circle cx="${O - 9}" cy="${y - 34}" r="6" fill="var(--q-purple)"/><circle cx="${O + 9}" cy="${y - 34}" r="6" fill="var(--q-purple)"/>
      <circle cx="${O - 9}" cy="${y + 40}" r="6" fill="var(--q-purple)"/><circle cx="${O + 9}" cy="${y + 40}" r="6" fill="var(--q-purple)"/></g>`;
})();

// 1-butanol as a 3D zigzag chain.
function butanol() {
  const atoms = [], bonds = [], lonePairs = [];
  const add = (el, p) => atoms.push({ el, p }) - 1;
  const ids = [['C', 0, 0], ['C', 1.26, 0.8], ['C', 2.52, 0], ['C', 3.78, 0.8], ['O', 5.04, 0]].map(([el, x, y]) => add(el, [x - 2.5, y - 0.4, 0]));
  ids.slice(1).forEach((id, i) => bonds.push([ids[i], id]));
  const h = (c, d) => bonds.push([c, add('H', atoms[c].p.map((v, k) => v + d[k]))]);
  ids.slice(0, 4).forEach((c, i) => { const s = i % 2 ? 1 : -1; h(c, [0, 0.6 * s, 0.9]); h(c, [0, 0.6 * s, -0.9]); });
  h(ids[0], [-0.91, 0.58, 0]);
  h(ids[4], [0.81, 0.52, 0]);
  lonePairs.push({ on: ids[4], dir: [0, -0.6, 0.9] }, { on: ids[4], dir: [0, -0.6, -0.9] });
  return { atoms, bonds, lonePairs, height: 360, tilt: 0.25, spin: 0.35 };
}

export default {
  label: 'Question 6',
  topic: 'Counting valence electrons in a molecule',
  scenes: [
    S('Question 6', 'wide',
      B('Question six. What is the total number of valence electrons in the molecule C H 3, C H 2, C H 2, C H 2, O H?',
        T('What is the total number of **valence electrons** in the {purple#q1|$\\ce{CH3CH2CH2CH2OH}$} molecule?'), Opts(OPTS, { id: 'o' }), hl('q1', { at: 'molecule' })),
      B('So: one molecule, written as a chain, and they want the total number of its outer electrons.',
        Box('rule', 'In one line', 'one molecule · want: the total number of **valence (outer) electrons**')),
    ),
    S('Picture it: inner and outer electrons', 'split',
      B('This molecule is butanol, a kind of alcohol: a chain of four carbons with an O H group at the end. Here it is in 3D: carbons in blue grey, hydrogens white, oxygen red.',
        Mol(butanol(), { to: 'R' }), T('Butanol: a chain of 4 {blue|C}, with {green|H} around them and an {orange|OH} at the end')),
      B('Each atom’s electrons sit in shells around the nucleus. The inner shells are full and stay out of chemistry. Only the outermost shell takes part in bonding. Those outer electrons are the valence electrons.',
        Svg(560, 290, atoms, { scale: 1.0 }), T('**Valence electrons** = the {yellow|outer-shell} electrons: the only ones used in bonds')),
      B('A puzzle. Carbon has six electrons in total. When we count valence electrons, does each carbon bring six? Pause and think.',
        Box('warn', 'Puzzle', 'carbon has 6 electrons. How many does it bring to the **valence** count?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('No: only the four outer ones count. And there’s a shortcut. For main group elements, the number of valence electrons is the last digit of the group number.',
        Box('idea', 'The big idea', '**Valence electrons = last digit of the group number. A molecule’s total = the sum over all its atoms.**')),
      B('The plan: one, count the atoms of each element. Two, look up each element’s valence electrons. Three, multiply and add. Four, check with the Lewis structure.',
        T('**Plan:** ① count atoms ② valence $e^-$ per element ③ multiply and add ④ check with a Lewis structure')),
    ),
    S('Step 1 of 4 · Count the atoms', 'wide',
      B('The formula is written as a chain, group by group. Count the carbons first: one in each group, four carbons.',
        T('$\\ce{\\blue{C}H3 - \\blue{C}H2 - \\blue{C}H2 - \\blue{C}H2 - OH}$ → {blue|**4 C**}')),
      B('Now the hydrogens. Pause and count them.',
        T('{green|H}: ? '), pause(4)),
      B('Three, plus two, plus two, plus two, plus the one on the oxygen: ten hydrogens. And there’s one oxygen. So the molecular formula is C4H10O.',
        M('\\green{3 + 2 + 2 + 2 + 1 = 10\\ \\ce{H}} \\qquad \\orange{1\\ \\ce{O}} \\qquad \\Rightarrow\\ \\ce{C4H10O}', { id: 'f' }), hl('f', { at: 'molecular formula' })),
    ),
    S('Steps 2–3 of 4 · Valence electrons and the total', 'split',
      B('Step two. Hydrogen is in group 1, so it has one valence electron. Carbon is in group 14: four. Oxygen is in group 16: six.',
        Table([['Atom', 'Group', 'Valence e⁻'], ['{green|H}', '1', '**1**'], ['{blue|C}', '14', '**4**'], ['{orange|O}', '16', '**6**']], { to: 'R' }),
        T('valence $e^-$ = **last digit** of the group')),
      B('Step three: multiply each by how many atoms there are, and add. Pause and work it out.',
        M('\\blue{4 \\times 4} + \\green{10 \\times 1} + \\orange{1 \\times 6} = \\ ?'), pause(5)),
      B('Sixteen plus ten plus six: thirty-two valence electrons.',
        M('\\blue{16} + \\green{10} + \\orange{6} = \\mathbf{32}', { id: 't' }), hl('t', { at: 'thirty-two', hold: Infinity })),
    ),
    S('Step 4 of 4 · Check with the Lewis structure', 'wide',
      B('Let’s check it a completely different way. In a Lewis structure every line is a bond, and each bond is two shared electrons.',
        Svg(820, 290, lewis, { scale: 1.6 })),
      B('Count the bonds: three carbon carbon, nine carbon hydrogen, one carbon oxygen, and one oxygen hydrogen. That’s fourteen bonds, which is twenty-eight electrons.',
        M('3 + 9 + 1 + 1 = 14\\ \\text{bonds} \\times 2 = 28\\ e^-')),
      B('Oxygen also keeps two lone pairs that aren’t bonds: four more electrons. Twenty-eight plus four is thirty-two again.',
        show('lps', { at: 'lone pairs' }), Box('answer', 'Check', '$28 + 4 = 32$ ✓ both ways agree')),
    ),
    S('Answer and sense check', 'split',
      B('Thirty-two: option A.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-A', { at: 'option A' }), strike('c-B', { at: 'option A' }), strike('c-C', { at: 'option A' }),
        strike('c-D', { at: 'option A' }), strike('c-E', { at: 'option A' })),
      B('Sense check: an even number, as it must be, since electrons in a molecule like this come in pairs. And the two ways of counting agree.',
        List(['^^✓^^ even, as electrons pair up', '^^✓^^ atom count and Lewis count agree'], { to: 'R' })),
      B('The usual slips: miscounting the hydrogens, or giving an atom its total electrons instead of its outer ones.',
        Box('warn', 'Traps', 'miscounting H · using **all** electrons (C = 6) instead of valence (C = 4)', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? They ask for the total number of valence electrons, or for a Lewis structure, of a molecule or ion. For an ion, add one electron per negative charge, or remove one per positive charge.',
        Box('rule', 'Clues', '“total number of valence electrons” · first step of any **Lewis structure** · ions: **+1 e⁻ per − charge**, **−1 per + charge**')),
      B('The recipe: count each element’s atoms, multiply by its group’s last digit, add, and adjust for any charge.',
        Table([['', 'Recipe'], ['1', 'count atoms of each element'], ['2', 'valence $e^-$ = last digit of the group'], ['3', 'multiply and add'], ['4', 'ion? adjust for the charge']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. How many valence electrons are in acetic acid, the acid in vinegar, C H 3 C O O H? Pause and solve it.',
        T('Total valence electrons in acetic acid, $\\ce{CH3COOH}$?'), pause(8)),
      B('Two carbons, four hydrogens, two oxygens. Two times four, plus four times one, plus two times six: eight plus four plus twelve, twenty-four.',
        M('\\ce{C2H4O2}: \\ \\blue{2 \\times 4} + \\green{4 \\times 1} + \\orange{2 \\times 6} = \\mathbf{24}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What are valence electrons? How do you find them for an element? And how do you get the total for a molecule? Pause.',
        List(['**1.** What are valence electrons?', '**2.** How many for an element?', '**3.** The total for a molecule?']), pause(6)),
      B('The outer-shell electrons, the ones used in bonding. The last digit of the group number. And the sum over all the atoms.',
        List(['{yellow|**1.** outer-shell electrons, used in bonds}', '**2.** last digit of the group', '**3.** sum over every atom'])),
      B('In one line: count the atoms, give each its group’s last digit, and add.',
        Box('idea', 'In one line', '**Count the atoms, give each its group’s last digit, add.**')),
    ),
  ],
};
