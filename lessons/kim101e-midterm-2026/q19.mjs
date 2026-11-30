import { B, Box, List, M, Mol, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = carbon, green = hydrogen, orange = oxygen, yellow = bond pulls (dipoles), pink = net pull.
const OPTS = ['1', '3', '4', '5', '6'];

const atom = (x, y, s, c, r = 30) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><text x="${x}" y="${y + 11}" text-anchor="middle" font-size="30" font-weight="800" fill="#0d1322">${s}</text>`;
const arrow = (x1, y1, x2, y2, c = 'var(--yellow)') => {
  const a = Math.atan2(y2 - y1, x2 - x1), h = 16;
  return `<path d="M${x1} ${y1} L${x2} ${y2} M${(x2 - h * Math.cos(a - 0.5)).toFixed(1)} ${(y2 - h * Math.sin(a - 0.5)).toFixed(1)} L${x2} ${y2} L${(x2 - h * Math.cos(a + 0.5)).toFixed(1)} ${(y2 - h * Math.sin(a + 0.5)).toFixed(1)}" fill="none" stroke="${c}" stroke-width="5"/>`;
};
const dipoles = `
  <g class="f"><line x1="70" y1="110" x2="330" y2="110" stroke="var(--ink)" stroke-width="6"/>${atom(70, 110, 'O', '#ff8a4c')}${atom(200, 110, 'C', '#5ab8ff')}${atom(330, 110, 'O', '#ff8a4c')}</g>
  <g id="co2a" class="later d">${arrow(180, 56, 100, 56)}${arrow(220, 56, 300, 56)}</g>
  <text class="f" x="200" y="200" text-anchor="middle" font-size="27" font-weight="700">CO₂: straight line</text>
  <text id="co2l" class="later f" x="200" y="236" text-anchor="middle" font-size="24" fill="var(--q-green)">equal, opposite pulls cancel → nonpolar</text>
  <g class="f"><line x1="560" y1="90" x2="470" y2="180" stroke="var(--ink)" stroke-width="6"/><line x1="560" y1="90" x2="650" y2="180" stroke="var(--ink)" stroke-width="6"/>
    ${atom(560, 90, 'O', '#ff8a4c')}${atom(470, 180, 'H', '#4fd6a6', 24)}${atom(650, 180, 'H', '#4fd6a6', 24)}</g>
  <g id="h2oa" class="later d">${arrow(490, 135, 535, 92)}${arrow(630, 135, 585, 92)}</g>
  <g id="h2on" class="later d">${arrow(560, 262, 560, 140, 'var(--pink)')}</g>
  <text class="f" x="560" y="300" text-anchor="middle" font-size="27" font-weight="700">H₂O: bent</text>
  <text id="h2ol" class="later f" x="560" y="336" text-anchor="middle" font-size="24" fill="var(--pink)">pulls add up → polar</text>`;

const water = { atoms: [{ el: 'O', p: [0, 0.35, 0] }, { el: 'H', p: [-1.25, -0.6, 0] }, { el: 'H', p: [1.25, -0.6, 0] }],
  bonds: [[0, 1], [0, 2]], lonePairs: [{ on: 0, dir: [0, 0.6, 0.8] }, { on: 0, dir: [0, 0.6, -0.8] }], height: 300, tilt: 0.1 };

export default {
  label: 'Question 19',
  topic: 'Balancing a combustion equation and spotting the polar molecule',
  scenes: [
    S('Question 19', 'wide',
      B('Question nineteen. When the chemical equation below, in the gas phase, is balanced using the smallest whole numbers, what is the coefficient of the polar molecule? Ethane plus oxygen gives carbon dioxide plus water.',
        T('When the chemical equation below (in gas phase) is balanced using the {yellow#q1|**smallest whole numbers**}, what is the coefficient of the {pink#q2|**polar molecule**}?'),
        M('\\blue{\\ce{C2H6}} + \\orange{\\ce{O2}} \\rightarrow \\ce{CO2} + \\ce{H2O}'), Opts(OPTS, { id: 'o' }), hl('q1', { at: 'smallest whole' }), hl('q2', { at: 'polar molecule' })),
      B('So two jobs: balance the equation, then find which of the four molecules is polar and read off its number.',
        Box('rule', 'In one line', '**job 1:** balance the equation · **job 2:** find the {pink|polar} molecule · answer: its coefficient')),
    ),
    S('Picture it', 'split',
      B('Ethane burns in oxygen, making carbon dioxide and water. A balanced equation has the same number of each kind of atom on both sides, because atoms are never created or destroyed.',
        T('**Balanced** = the same number of each atom on both sides: atoms are never created or destroyed')),
      B('A polar molecule has a slightly negative end and a slightly positive end, like a tiny magnet with two poles. Water is the classic example.',
        Mol(water, { to: 'R' }), T('{pink|**Polar molecule**}: one end slightly −, the other slightly +, like a tiny magnet')),
      B('A puzzle. Carbon dioxide has two very polar bonds, because oxygen pulls electrons much harder than carbon. So is carbon dioxide a polar molecule? Pause and guess.',
        Box('warn', 'Puzzle', '$\\ce{CO2}$ has two very polar bonds. Is the **molecule** polar?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Not necessarily. Each polar bond is a pull in a certain direction. A molecule is polar only if those pulls don’t cancel out, and that depends on its shape.',
        Box('idea', 'The big idea', '**Polar molecule = polar bonds whose pulls do not cancel. The shape decides.**')),
      B('For balancing, the rule is: only change the big numbers in front, the coefficients, never the small numbers inside the formulas. Changing H2O into H2O2 would make a different substance.',
        Box('rule', 'Balancing', 'change **coefficients** (in front), never subscripts (inside formulas)')),
      B('The plan: one, balance carbon, then hydrogen, then oxygen. Two, clear any fractions. Three, decide which molecule is polar. Four, read its coefficient.',
        T('**Plan:** ① balance {blue|C} → {green|H} → {orange|O} ② clear fractions ③ find the {pink|polar} one ④ read its number')),
    ),
    S('Steps 1–2 · Balance the equation', 'wide',
      B('Carbon first. Ethane has two carbons, so we need two carbon dioxides.',
        M('\\ce{C2H6} + \\ce{O2} \\rightarrow \\blue{2}\\,\\ce{CO2} + \\ce{H2O}')),
      B('Hydrogen next. Six hydrogens in ethane, two in each water: three waters.',
        M('\\ce{C2H6} + \\ce{O2} \\rightarrow 2\\,\\ce{CO2} + \\green{3}\\,\\ce{H2O}')),
      B('Oxygen last, because O2 appears alone and is easy to adjust. Count the oxygen atoms on the right, and find how many O2 we need. Pause and try.',
        T('{orange|O} on the right: $2 \\times 2 + 3 \\times 1 = \\ ?$ → how many $\\ce{O2}$?'), pause(5)),
      B('Seven oxygen atoms, so three and a half O2. Not a whole number, so double everything: two ethane plus seven oxygen gives four carbon dioxide plus six water.',
        M('\\ce{C2H6} + \\tfrac{7}{2}\\ce{O2} \\rightarrow 2\\,\\ce{CO2} + 3\\,\\ce{H2O} \\quad \\xrightarrow{\\times 2} \\quad 2\\,\\ce{C2H6} + 7\\,\\ce{O2} \\rightarrow 4\\,\\ce{CO2} + 6\\,\\ce{H2O}', { id: 'eq' }),
        hl('eq', { at: 'double everything', hold: 5 })),
      B('Check: carbon four and four, hydrogen twelve and twelve, oxygen fourteen and fourteen.',
        Table([['Atom', 'Left', 'Right'], ['{blue|C}', '2 × 2 = 4', '4'], ['{green|H}', '2 × 6 = 12', '6 × 2 = 12'], ['{orange|O}', '7 × 2 = 14', '4 × 2 + 6 = 14']])),
    ),
    S('The tool: tug of war in a molecule', 'split',
      B('Electronegativity is how hard an atom pulls on shared electrons. Oxygen pulls much harder than carbon or hydrogen, so each carbon oxygen and oxygen hydrogen bond has a pull towards the oxygen. We draw it as an arrow.',
        Svg(720, 350, dipoles, { to: 'R', scale: 1.05 }), T('Each polar bond = a **pull** towards the more electronegative atom (arrow)')),
      B('Carbon dioxide is a straight line. Its two pulls are equal and point in opposite directions, like a tug of war with equal teams. They cancel: carbon dioxide is nonpolar.',
        show('co2a', { at: 'two pulls' }), show('co2l', { at: 'They cancel' }), T('{blue|$\\ce{CO2}$}: straight → pulls cancel → ^^nonpolar^^')),
      B('Water is bent. Both pulls point partly upwards, towards the oxygen, so they add up to an overall pull. Water is polar.',
        show('h2oa', { at: 'Both pulls' }), show('h2on', { at: 'add up' }), show('h2ol', { at: 'Water is polar' }), T('$\\ce{H2O}$: bent → pulls add up → ~~polar~~')),
    ),
    S('Step 3 · Which molecule is polar?', 'wide',
      B('Now classify all four. Pause and decide for each one.',
        T('$\\ce{C2H6}$ · $\\ce{O2}$ · $\\ce{CO2}$ · $\\ce{H2O}$: polar or not?'), pause(6)),
      B('Ethane: carbon and hydrogen pull almost equally, and the molecule is symmetric, so nonpolar. Oxygen gas: two identical atoms, no pull at all, nonpolar. Carbon dioxide: straight, pulls cancel, nonpolar. Water: bent, pulls add, polar.',
        Table([['Molecule', 'Why', 'Polar?'], ['$\\ce{C2H6}$', 'weak C–H pulls, symmetric', '^^no^^'], ['$\\ce{O2}$', 'identical atoms', '^^no^^'], ['$\\ce{CO2}$', 'straight: pulls cancel', '^^no^^'], ['$\\ce{H2O}$', 'bent: pulls add', '~~yes~~']])),
      B('So the only polar molecule is water, and its coefficient is six.',
        Box('answer', 'Result', 'polar molecule: $\\ce{H2O}$, coefficient **6** in $2\\,\\ce{C2H6} + 7\\,\\ce{O2} \\rightarrow 4\\,\\ce{CO2} + 6\\,\\ce{H2O}$', { id: 'r' }), hl('r', { at: 'six', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('Six: option E.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-E', { at: 'option E' })),
      B('The traps: four is carbon dioxide’s number, if you thought it was polar. Three is water before doubling. One and five don’t appear in the balanced equation.',
        strike('c-C', { at: 'four is' }), strike('c-B', { at: 'Three' }), strike('c-A', { at: 'One and' }), strike('c-D', { at: 'five' })),
      B('Sense check: water being polar is why it dissolves salts and has such a high boiling point for a small molecule.',
        List(['^^✓^^ every atom balanced', '^^✓^^ water is the textbook polar molecule'], { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? An unbalanced equation with “smallest whole numbers”, and a question about a property of one of the molecules, like polar or nonpolar.',
        Box('rule', 'Clues', '“balance with the **smallest whole numbers**” · a property: **polar**, nonpolar, a shape')),
      B('The recipe: balance carbon, then hydrogen, then oxygen, and double to clear a half. Then a molecule is polar only if it has polar bonds and a shape where the pulls don’t cancel.',
        Table([['', 'Recipe'], ['1', 'balance {blue|C} → {green|H} → {orange|O}; clear fractions'], ['2', 'polar bonds? (different atoms, especially O, N, F)'], ['3', 'shape symmetric (linear, flat triangle, tetrahedron with 4 same)? → pulls cancel'], ['4', 'bent or lopsided → {pink|polar}']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. Propane burns: C3H8 plus O2 gives carbon dioxide and water. Balance it with the smallest whole numbers. What is the coefficient of the polar molecule? Pause and solve it.',
        M('\\ce{C3H8 + O2 -> CO2 + H2O}'), T('Balance it. **Coefficient of the polar molecule?**'), pause(9)),
      B('Three carbons: three carbon dioxides. Eight hydrogens: four waters. Oxygen on the right: six plus four is ten, so five O2. All whole already. The polar molecule is water: four.',
        M('\\ce{C3H8} + 5\\,\\ce{O2} \\rightarrow 3\\,\\ce{CO2} + 4\\,\\ce{H2O} \\;\\Rightarrow\\; \\mathbf{4}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What may you change when balancing? In which order do you balance a combustion? And what makes a molecule polar? Pause.',
        List(['**1.** What may you change when balancing?', '**2.** In which order?', '**3.** What makes a molecule polar?']), pause(7)),
      B('Only the coefficients. Carbon, hydrogen, then oxygen, clearing fractions at the end. And polar bonds whose pulls don’t cancel because of the shape.',
        List(['**1.** only coefficients', '**2.** C → H → O, clear fractions', '{pink|**3.** polar bonds + a shape where pulls don’t cancel}'])),
      B('In one line: balance by counting atoms, and judge polarity by whether the pulls cancel.',
        Box('idea', 'In one line', '**Balance by counting atoms; a molecule is polar only if its pulls don’t cancel.**')),
    ),
  ],
};
