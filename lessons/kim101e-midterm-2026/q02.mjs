import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = carbon, green = hydrogen, orange = oxygen, purple = the formula we are after.
const BLUE = 'var(--q-blue)', GREEN = 'var(--q-green)', ORANGE = 'var(--q-orange)', PURPLE = 'var(--q-purple)';
const OPTS = ['$\\ce{C7H12O3}$', '$\\ce{C6H8O4}$', '$\\ce{C8H16O2}$', '$\\ce{C4H8O}$', '$\\ce{C4H10O}$'];

const train = `
  <path class="d" d="M10 170 H90" stroke="${ORANGE}" stroke-width="6" fill="none"/>
  <path class="d" d="M74 156 L92 170 L74 184" stroke="${ORANGE}" stroke-width="6" fill="none"/>
  <text class="f" x="10" y="146" font-size="26" fill="${ORANGE}" font-weight="700">O₂ gas</text>
  <rect class="d" x="96" y="116" width="250" height="108" rx="16" fill="rgba(255,138,76,.10)" stroke="var(--ink)" stroke-width="5"/>
  <circle class="f" cx="221" cy="178" r="16" fill="${PURPLE}"/>
  <g id="flame" class="later f"><path d="M221 162 q-24 -34 0 -70 q24 36 0 70z" fill="${ORANGE}" opacity=".8"/></g>
  <text class="f" x="221" y="262" text-anchor="middle" font-size="24">sample (C, H, O): 0.165 g</text>
  <path class="d" d="M346 170 H410" stroke="var(--ink)" stroke-width="6"/>
  <g id="trapH" class="later d"><rect x="410" y="130" width="160" height="80" rx="14" fill="rgba(79,214,166,.16)" stroke="${GREEN}" stroke-width="5"/></g>
  <text id="trapHt" class="later f" x="490" y="180" text-anchor="middle" font-size="30" font-weight="700" fill="${GREEN}">H₂O</text>
  <text id="trapHl" class="later f" x="490" y="250" text-anchor="middle" font-size="24">0.166 g</text>
  <path class="d" d="M570 170 H630" stroke="var(--ink)" stroke-width="6"/>
  <g id="trapC" class="later d"><rect x="630" y="130" width="160" height="80" rx="14" fill="rgba(90,184,255,.16)" stroke="${BLUE}" stroke-width="5"/></g>
  <text id="trapCt" class="later f" x="710" y="180" text-anchor="middle" font-size="30" font-weight="700" fill="${BLUE}">CO₂</text>
  <text id="trapCl" class="later f" x="710" y="250" text-anchor="middle" font-size="24">0.403 g</text>`;

// Step 3: the sample's mass split into C, H and the rest (oxygen).
const W = 700, k = W / 0.165;
const massBar = `
  <rect class="d" x="0" y="40" width="${0.1100 * k}" height="70" fill="${BLUE}" stroke="${BLUE}"/>
  <text class="f" x="${0.055 * k}" y="84" text-anchor="middle" font-size="26" font-weight="800" fill="#0d1322">C 0.1100 g</text>
  <rect class="d" x="${0.1100 * k}" y="40" width="${0.01858 * k}" height="70" fill="${GREEN}" stroke="${GREEN}"/>
  <text class="f" x="${(0.1100 + 0.0093) * k}" y="150" text-anchor="middle" font-size="24" fill="${GREEN}">H 0.0186 g</text>
  <g id="orest" class="later d"><rect x="${0.12858 * k}" y="40" width="${(0.165 - 0.12858) * k}" height="70" fill="${ORANGE}" stroke="${ORANGE}"/></g>
  <text id="orestl" class="later f" x="${(0.12858 + 0.0182) * k}" y="190" text-anchor="middle" font-size="24" fill="${ORANGE}">O = the rest</text>
  <path class="f" d="M0 18 V8 H${W} V18" fill="none" stroke="var(--ink)" stroke-width="3"/>
  <text class="f" x="${W / 2}" y="0" text-anchor="middle" font-size="24">whole sample 0.165 g</text>`;

export default {
  label: 'Question 2',
  topic: 'Combustion analysis: from CO₂ and H₂O to a molecular formula',
  scenes: [
    S('Question 2', 'wide',
      B('Question two. When a combustion analysis was performed on a 0.165 gram sample taken from a chemical compound consisting only of carbon, hydrogen and oxygen atoms, 0.166 grams of water and 0.403 grams of carbon dioxide were formed.',
        T('When a combustion analysis was performed on a {purple#q1|$0.165$ g sample} taken from a chemical compound consisting only of **C, H, and O** atoms, {green#q2|$0.166$ g of $\\ce{H2O}$} and {blue#q3|$0.403$ g of $\\ce{CO2}$} were formed. If the molar mass of this compound is {purple#q4|$144$ g mol$^{-1}$}, find its **molecular formula**.'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '0.165' }), hl('q2', { at: '0.166' }), hl('q3', { at: '0.403' })),
      B('If the molar mass of this compound is 144 grams per mole, find its molecular formula.', hl('q4', { at: '144' })),
      B('So: we burn an unknown compound, we weigh what comes out, and they want its formula: how many atoms of each kind are in one molecule.',
        Box('rule', 'In one line', 'burn an unknown C, H, O compound · weigh the {green|water} and {blue|CO₂} · want: its **formula**')),
    ),
    S('Picture it: burning and catching the products', 'wide',
      B('Here is a combustion analysis. We put the sample in a tube and burn it in plenty of oxygen.',
        Svg(800, 270, train, { scale: 1.6 }), show('flame', { at: 'burn it' })),
      B('Burning turns every hydrogen atom into water, and every carbon atom into carbon dioxide. The gases flow through two traps: the first catches the water, the second catches the carbon dioxide. Then we weigh them: 0.166 grams of water and 0.403 grams of carbon dioxide.',
        show('trapH', { at: 'first catches' }), show('trapHt', { at: 'first catches' }), show('trapC', { at: 'second catches' }), show('trapCt', { at: 'second catches' }),
        show('trapHl', { at: '0.166' }), show('trapCl', { at: '0.403' })),
      B('A molecular formula, like C8H16O2, is a recipe: it says how many atoms of each element are in one molecule.',
        T('{purple|**molecular formula**} = the atom recipe of one molecule, e.g. $\\ce{C8H16O2}$: 8 C, 16 H, 2 O')),
      B('Here’s the puzzle. The carbon dioxide and the water contain oxygen, but much of that oxygen came from the oxygen gas we burned it in, not from the sample. So how can we ever know how much oxygen was in the sample? Pause and think.',
        Box('warn', 'Puzzle', 'the {orange|oxygen} in CO₂ and H₂O came partly from the **air**. How can we find the oxygen of the **sample**?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Every carbon atom of the sample ends up in carbon dioxide, and every hydrogen atom ends up in water. Nothing else brings carbon or hydrogen. So carbon dioxide counts the carbon, and water counts the hydrogen.',
        Box('idea', 'The big idea', '**All {blue|C} ends up in CO₂, all {green|H} ends up in H₂O. Oxygen is whatever mass is left.**')),
      B('And oxygen? We don’t need the products at all. We know the whole sample weighed 0.165 grams. Whatever is not carbon or hydrogen must be oxygen.',
        M('\\orange{m_{\\ce{O}}} = m_{\\text{sample}} - \\blue{m_{\\ce{C}}} - \\green{m_{\\ce{H}}}')),
      B('Our plan has five steps: carbon from carbon dioxide, hydrogen from water, oxygen by subtraction, the simplest ratio of atoms, and finally the real formula from the molar mass.',
        T('**Plan:** ① {blue|C from CO₂} ② {green|H from H₂O} ③ {orange|O = the rest} ④ simplest ratio ⑤ {purple|scale to 144 g/mol}')),
    ),
    S('The tool: counting atoms by weighing', 'split',
      B('To compare atoms we have to count them, but atoms are far too small to count one by one. So chemists count by weighing, like a bank weighs a bag of coins instead of counting them.',
        T('Atoms are too small to count, so we **count by weighing**, like weighing a bag of coins.')),
      B('The counting unit is the mole: 6.022 times ten to the twenty three particles, a chemist’s dozen.',
        M('1\\ \\text{mol} = 6.022 \\times 10^{23}\\ \\text{particles}')),
      B('The molar mass, M, is the mass of one mole, in grams per mole. Add up the atoms from the periodic table: carbon dioxide is 12.01 plus two times 16.00, which is 44.01. Water is two times 1.008 plus 16.00, which is 18.016.',
        Table([['', 'Molar mass (g/mol)'], ['C, H, O', '12.01, 1.008, 16.00'], ['{blue|$\\ce{CO2}$}', '$12.01 + 2(16.00) = 44.01$'], ['{green|$\\ce{H2O}$}', '$2(1.008) + 16.00 = 18.016$']], { to: 'R' })),
      B('Then moles are simply mass divided by molar mass. Try it: how many moles of carbon dioxide are in 0.403 grams? Pause and work it out.',
        Box('rule', 'Moles from mass', '$n = \\dfrac{m}{M}$   →   $\\dfrac{0.403}{44.01} = \\ ?$'), pause(5)),
    ),
    S('Steps 1–2 of 5 · Carbon and hydrogen', 'wide',
      B('0.403 divided by 44.01 is 0.009157 moles of carbon dioxide. Each carbon dioxide holds exactly one carbon atom, so that is also the moles of carbon. In grams, times 12.01, that’s 0.1100 grams of carbon.',
        M('\\blue{n_{\\ce{C}}} = n_{\\ce{CO2}} = \\frac{0.403}{44.01} = \\blue{0.009157\\ \\text{mol}} \\qquad \\blue{m_{\\ce{C}}} = 0.009157 \\times 12.01 = \\blue{0.1100\\ \\text{g}}')),
      B('Now hydrogen. Moles of water are 0.166 divided by 18.016, which is 0.009214. But careful: each water molecule holds two hydrogen atoms, so we double it, giving 0.01843 moles of hydrogen.',
        M('\\green{n_{\\ce{H}}} = 2 \\times \\frac{0.166}{18.016} = 2 \\times 0.009214 = \\green{0.01843\\ \\text{mol}}', { id: 'h2' }), hl('h2', { at: 'double it' })),
      B('In grams, times 1.008, that is 0.01858 grams of hydrogen.',
        M('\\green{m_{\\ce{H}}} = 0.01843 \\times 1.008 = \\green{0.01858\\ \\text{g}}')),
      B('Forgetting that factor of two is the most common slip in this kind of question.',
        Box('warn', 'Watch out', 'H₂O has **two** H atoms: moles of H = **2 ×** moles of water.')),
    ),
    S('Step 3 of 5 · Oxygen is the rest', 'wide',
      B('So far: the sample weighs 0.165 grams, of which 0.1100 grams is carbon and 0.01858 grams is hydrogen.',
        Svg(700, 200, massBar, { scale: 1.9 })),
      B('Whatever is left must be oxygen: 0.165 minus 0.1100 minus 0.01858 leaves 0.0364 grams.',
        M('\\orange{m_{\\ce{O}}} = 0.165 - 0.1100 - 0.01858 = \\orange{0.0364\\ \\text{g}}'), show('orest', { at: 'left' }), show('orestl', { at: 'left' })),
      B('Divide by oxygen’s molar mass, 16.00, to count it: 0.002278 moles of oxygen atoms.',
        M('\\orange{n_{\\ce{O}}} = \\frac{0.0364}{16.00} = \\orange{0.002278\\ \\text{mol}}')),
    ),
    S('Step 4 of 5 · The simplest ratio', 'wide',
      B('We now have the moles of each kind of atom. A formula needs whole numbers, so divide each by the smallest, which is oxygen’s 0.002278.',
        Table([['Atom', 'moles', '÷ 0.002278', 'whole number'], ['{blue|C}', '0.009157', '4.02', '**4**'], ['{green|H}', '0.01843', '8.09', '**8**'], ['{orange|O}', '0.002278', '1.00', '**1**']])),
      B('The results, 4.02, 8.09 and 1, are whole numbers up to small measurement errors: 4, 8 and 1. If you ever get something like 1.5, multiply everything by two instead of rounding.',
        Box('rule', 'Rounding', 'within about 0.1 of a whole number: round. Near ½, ⅓ or ¼: multiply all by 2, 3 or 4.')),
      B('So the simplest ratio, called the empirical formula, is C4H8O. Its molar mass is 4 times 12.01, plus 8 times 1.008, plus 16.00: 72.1 grams per mole.',
        M('\\text{empirical formula } \\ce{C4H8O}: \\quad 4(12.01) + 8(1.008) + 16.00 = 72.1\\ \\text{g/mol}', { id: 'emp' })),
    ),
    S('Step 5 of 5 · The real formula', 'split',
      B('The empirical formula only gives the ratio. The real molecule can contain that recipe once, twice, or more times. C4H8O, C8H16O2 and C12H24O3 all have the same ratio.',
        T('Same ratio, different sizes: $\\ce{C4H8O}$ (72) · $\\ce{C8H16O2}$ (144) · $\\ce{C12H24O3}$ (216)')),
      B('The molar mass decides. The real molecule weighs 144, and one recipe weighs 72.1. 144 divided by 72.1 is 2: two copies.',
        M('\\frac{144}{72.1} = 2.00')),
      B('So double every number. The molecular formula is C8H16O2.',
        M('(\\ce{C4H8O})_2 = \\purple{\\ce{C8H16O2}}', { id: 'mf' }), hl('mf', { at: 'molecular formula is', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('C8H16O2 is option C.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-C', { at: 'option C' }), strike('c-A', { at: 'option C' }), strike('c-B', { at: 'option C' }), strike('c-E', { at: 'option C' })),
      B('Check: 8 times 12.01, plus 16 times 1.008, plus 2 times 16.00 is 144.2. That matches the molar mass.',
        List(['^^✓^^ $8(12.01) + 16(1.008) + 2(16.00) = 144.2$ g/mol'], { to: 'R' })),
      B('And the trap: option D, C4H8O, is only the empirical formula. It has the right ratio, but half the mass.',
        strike('c-D', { at: 'option D' }), Box('warn', 'Trap', 'D, $\\ce{C4H8O}$, is the **empirical** formula: right ratio, half the mass.', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A compound is burned, and they give you the masses of carbon dioxide and water. Often a molar mass too. And they ask for a formula.',
        Box('rule', 'Clues', '“combustion” or “burned” · masses of **CO₂** and **H₂O** · maybe a molar mass · asks for a **formula**')),
      B('The recipe never changes. Carbon from carbon dioxide. Hydrogen from water, times two. Oxygen as the rest of the sample’s mass. Divide all moles by the smallest. Then scale up to the molar mass.',
        Table([['', 'Recipe'], ['1', '{blue|$n_C = m_{CO_2} / 44.01$}'], ['2', '{green|$n_H = 2 \\times m_{H_2O} / 18.016$}'], ['3', '{orange|$m_O$ = sample − $m_C$ − $m_H$, then $n_O = m_O / 16.00$}'],
          ['4', 'divide by the smallest → empirical formula'], ['5', '{purple|molar mass ÷ empirical mass = multiplier}']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. A 0.232 gram sample of a compound of carbon, hydrogen and oxygen burns to give 0.527 grams of carbon dioxide and 0.216 grams of water. Its molar mass is 116 grams per mole. Find its molecular formula. Pause and solve it.',
        T('A {purple|$0.232$ g} sample (C, H, O) gives {blue|$0.527$ g CO₂} and {green|$0.216$ g H₂O}. $M = 116$ g/mol. **Find the molecular formula.**'), pause(10)),
      B('Carbon: 0.527 over 44.01 is 0.01197 moles. Hydrogen: two times 0.216 over 18.016, which is 0.02398 moles. Their masses are 0.1438 and 0.0242 grams, so oxygen is 0.0640 grams, or 0.00400 moles.',
        M('\\blue{n_C = 0.01197\\ \\text{mol}} \\qquad \\green{n_H = 0.02398\\ \\text{mol}}'), M('\\orange{m_O = 0.232 - 0.1438 - 0.0242 = 0.0640\\ \\text{g} \\Rightarrow n_O = 0.00400\\ \\text{mol}}')),
      B('Divide by 0.00400: three, six, one. The empirical formula is C3H6O, with a mass of 58.1. And 116 divided by 58.1 is two, so the answer is C6H12O2.',
        M('3 : 6 : 1 \\Rightarrow \\ce{C3H6O}\\ (58.1) \\qquad \\frac{116}{58.1} = 2 \\Rightarrow \\purple{\\ce{C6H12O2}}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. Where does the carbon end up, and the hydrogen? How do you find the oxygen? And how do you go from the empirical formula to the molecular formula? Pause.',
        List(['**1.** Where do the C and the H end up?', '**2.** How do you find the O?', '**3.** Empirical → molecular formula: how?']), pause(7)),
      B('All carbon ends up in carbon dioxide and all hydrogen in water, two per molecule. Oxygen is the sample’s mass minus carbon and hydrogen. Divide the moles by the smallest for the empirical formula, then multiply until the molar mass matches.',
        List(['{blue|**1.** C → CO₂}, {green|H → H₂O (× 2)}', '{orange|**2.** O = sample − C − H}', '{purple|**3.** molar mass ÷ empirical mass = how many copies}'])),
      B('In one line: carbon dioxide counts the carbon, water counts the hydrogen, and oxygen is whatever mass is left.',
        Box('idea', 'In one line', '**{blue|CO₂ counts the carbon}, {green|water counts the hydrogen}, {orange|oxygen is the rest}.**')),
    ),
  ],
};
