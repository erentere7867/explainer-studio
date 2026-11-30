import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = silver-107, orange = silver-109, yellow = the average, purple = the answer (fraction).
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)';
const OPTS = ['51.8 %', '48.2 %', '90.4 %', '24.2 %', '75.7 %'];

const nucleus = (cx, cy, n, label, color) => {
  const dots = Array.from({ length: 34 }, (_, i) => {
    const a = i * 2.39996, r = 9 * Math.sqrt(i);
    return `<circle cx="${(cx + r * Math.cos(a)).toFixed(1)}" cy="${(cy + r * Math.sin(a)).toFixed(1)}" r="8" fill="${i % 2 ? 'var(--q-grey)' : 'var(--q-orange)'}" opacity=".85"/>`;
  }).join('');
  return `<g class="f">${dots}</g><text class="f" x="${cx}" y="${cy + 100}" text-anchor="middle" font-size="30" font-weight="800" fill="${color}">${label}</text>
    <text class="f" x="${cx}" y="${cy + 134}" text-anchor="middle" font-size="24">47 protons + ${n} neutrons</text>`;
};
const nuclei = `${nucleus(150, 80, 60, '¹⁰⁷Ag', BLUE)}${nucleus(470, 80, 62, '¹⁰⁹Ag', ORANGE)}
  <text class="f" x="310" y="270" text-anchor="middle" font-size="23" fill="var(--muted)">● protons  ● neutrons (not to scale)</text>`;

const X = (m) => 60 + ((m - 106.90509) / (108.90475 - 106.90509)) * 640;
const line = `
  <line class="d" x1="${X(106.90509)}" y1="150" x2="${X(108.90475)}" y2="150" stroke="var(--ink)" stroke-width="6"/>
  <g class="f"><circle cx="${X(106.90509)}" cy="150" r="16" fill="${BLUE}"/><text x="${X(106.90509)}" y="110" text-anchor="middle" font-size="30" font-weight="800" fill="${BLUE}">¹⁰⁷Ag</text>
    <text x="${X(106.90509)}" y="206" text-anchor="middle" font-size="24">106.905</text></g>
  <g class="f"><circle cx="${X(108.90475)}" cy="150" r="16" fill="${ORANGE}"/><text x="${X(108.90475)}" y="110" text-anchor="middle" font-size="30" font-weight="800" fill="${ORANGE}">¹⁰⁹Ag</text>
    <text x="${X(108.90475)}" y="206" text-anchor="middle" font-size="24">108.905</text></g>
  <g id="mid" class="later f"><line x1="${X(107.9049)}" y1="128" x2="${X(107.9049)}" y2="172" stroke="var(--muted)" stroke-width="3" stroke-dasharray="6 5"/>
    <text x="${X(107.9049)}" y="250" text-anchor="middle" font-size="22" fill="var(--muted)">halfway</text></g>
  <g id="avg" class="later f"><path d="M${X(107.8682)} 52 V138" stroke="var(--yellow)" stroke-width="5"/>
    <path d="M${X(107.8682) - 12} 122 L${X(107.8682)} 140 L${X(107.8682) + 12} 122" fill="var(--yellow)"/>
    <text x="${X(107.8682)}" y="40" text-anchor="middle" font-size="26" font-weight="700" fill="var(--yellow)">average 107.868</text></g>
  <g id="dists" class="later f"><path d="M${X(106.90509)} 290 H${X(107.8682)}" stroke="${BLUE}" stroke-width="5"/><text x="${(X(106.90509) + X(107.8682)) / 2}" y="320" text-anchor="middle" font-size="23" fill="${BLUE}">0.963</text>
    <path d="M${X(107.8682)} 290 H${X(108.90475)}" stroke="${ORANGE}" stroke-width="5"/><text x="${(X(107.8682) + X(108.90475)) / 2}" y="320" text-anchor="middle" font-size="23" fill="${ORANGE}">1.037</text></g>`;

export default {
  label: 'Question 10',
  topic: 'Isotopes and average atomic mass',
  scenes: [
    S('Question 10', 'wide',
      B('Question ten. Silver has two isotopes in nature. The atomic weight of the silver 107 isotope is 106.90509 atomic mass units, and of the silver 109 isotope 108.90475. The atomic weight of silver in the periodic table is 107.8682. Which option gives the percentage abundance of silver 107 in nature?',
        T('Silver has two isotopes in nature. The atomic weight of the {blue#q1|$^{107}$Ag isotope is $106.90509$ amu}, and the atomic weight of the {orange#q2|$^{109}$Ag isotope is $108.90475$ amu}. The atomic weight of the Ag atom in the periodic table is {yellow#q3|$107.8682$ amu}. In this case, which option correctly gives the **percentage abundance of the $^{107}$Ag isotope** in nature?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: 'silver 107 isotope' }), hl('q2', { at: 'silver 109 isotope' }), hl('q3', { at: '107.8682' })),
      B('So: two kinds of silver atom with known masses, their average mass, and they want what share of silver atoms is the lighter kind.',
        Box('rule', 'In one line', 'two kinds of silver atom + their **average** mass · want: the share of {blue|silver-107}')),
    ),
    S('Picture it: isotopes', 'split',
      B('Every silver atom has 47 protons: that’s what makes it silver. But the number of neutrons can differ. Silver 107 has 60 neutrons, silver 109 has 62. These versions are called isotopes.',
        Svg(620, 280, nuclei, { to: 'R', scale: 1.05 }), T('**Isotopes**: same element (same protons), different numbers of **neutrons** → different masses')),
      B('The number after the name is the mass number: protons plus neutrons. The masses are in atomic mass units, amu. One amu is about the mass of one proton or neutron.',
        T('**Mass number** = protons + neutrons. **amu** ≈ the mass of one proton or neutron')),
      B('Natural silver is a mixture of both, and the periodic table lists their average: 107.868. Here’s a puzzle. Is silver 107 more or less than half of natural silver? Pause and guess.',
        Box('warn', 'Puzzle', 'average 107.868, between 106.905 and 108.905. Is {blue|silver-107} more or less than **half**?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('The periodic table value is a weighted average: the more common isotope pulls the average towards its own mass. So the average sits closer to whichever isotope is more common.',
        Box('idea', 'The big idea', '**The average leans towards the more common isotope.**')),
      B('The plan: one, estimate from a picture. Two, write the weighted average as an equation. Three, solve it.',
        T('**Plan:** ① estimate from the number line ② weighted-average equation ③ solve for the fraction')),
    ),
    S('The tool: the weighted average', 'wide',
      B('A weighted average gives more weight to the things there are more of. Say a bag has three apples of 100 grams and one apple of 200 grams. What is the average apple? Pause and work it out.',
        T('3 apples of 100 g and 1 apple of 200 g. Average apple = ?'), pause(5)),
      B('Total mass 500 grams, over four apples: 125 grams. Closer to 100, because most apples are 100 grams. In fractions: three quarters times 100, plus one quarter times 200.',
        M('\\frac{3 \\times 100 + 1 \\times 200}{4} = \\tfrac{3}{4}(100) + \\tfrac{1}{4}(200) = 125\\ \\text{g}')),
      B('For isotopes it is the same: each mass times its fraction, added up. The fractions add up to one.',
        M('\\bar{M} = \\blue{x}\\,m_{107} + \\orange{(1 - x)}\\,m_{109}', { id: 'wa' })),
    ),
    S('Step 1 · Estimate from a picture', 'wide',
      B('Put the two masses on a number line: 106.905 and 108.905, two units apart. Halfway would be 107.905.',
        Svg(760, 340, line, { scale: 1.6 }), show('mid', { at: 'Halfway' })),
      B('The average, 107.868, is just a little left of halfway, slightly closer to silver 107.',
        show('avg', { at: 'The average' })),
      B('So silver 107 must be slightly more common: a bit more than half. That already rules out most options.',
        show('dists', { at: 'slightly more' }), Box('rule', 'Estimate', '{blue|silver-107}: **a bit more than 50 %**')),
    ),
    S('Steps 2–3 · The exact value', 'wide',
      B('Let x be the fraction of silver 107. Then the rest, one minus x, is silver 109. Write the weighted average.',
        M('106.90509\\,\\blue{x} + 108.90475\\,\\orange{(1 - x)} = 107.8682')),
      B('Multiply out the bracket: 108.90475 minus 108.90475 x. Collect the x terms: 106.90509 x minus 108.90475 x is minus 1.99966 x.',
        M('108.90475 - 1.99966\\,\\blue{x} = 107.8682')),
      B('Now solve for x. Pause and try.',
        M('\\blue{x} = \\ ?'), pause(5)),
      B('Move things across: 1.99966 x equals 1.03655, so x equals 0.5184. That’s 51.8 percent.',
        M('1.99966\\,\\blue{x} = 1.03655 \\;\\Rightarrow\\; \\blue{x} = 0.5184 = \\mathbf{51.8\\,\\%}', { id: 'r' }), hl('r', { at: '51.8', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('51.8 percent: option A.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-A', { at: 'option A' }), strike('c-C', { at: 'option A' }), strike('c-D', { at: 'option A' }), strike('c-E', { at: 'option A' })),
      B('Sense check: just over half, exactly as the number line said.',
        List(['^^✓^^ a bit above 50 %, as the picture predicted'], { to: 'R' })),
      B('The trap is B, 48.2 percent. That’s the share of silver 109: the right numbers, answering the wrong isotope.',
        strike('c-B', { at: 'The trap' }), Box('warn', 'Trap', 'B, 48.2 %, is the share of {orange|silver-109}', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? Two isotopes with their masses, the average atomic mass, and a question about abundance, or the other way round.',
        Box('rule', 'Clues', 'isotope masses · the **average** (periodic-table) mass · asks for an **abundance** (or the average)')),
      B('The recipe: estimate with the number line, then solve x times m1 plus one minus x times m2 equals the average. There’s also a shortcut: the fraction of isotope one is the distance from the average to isotope two, divided by the distance between the isotopes.',
        Table([['', 'Recipe'], ['1', 'number line: the average leans to the more common isotope'], ['2', '$x\\,m_1 + (1 - x)\\,m_2 = \\bar M$'],
          ['3', 'shortcut: $x = \\dfrac{m_2 - \\bar M}{m_2 - m_1}$']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. Chlorine has two isotopes: chlorine 35, mass 34.969, and chlorine 37, mass 36.966. The average atomic mass is 35.453. What percent of chlorine is chlorine 35? Pause and solve it.',
        T('$^{35}$Cl: $34.969$ amu · $^{37}$Cl: $36.966$ amu · average $35.453$ amu. **% $^{35}$Cl?**'), pause(10)),
      B('The average is much closer to 35, so expect well over half. With the shortcut: 36.966 minus 35.453, over 36.966 minus 34.969, is 1.513 over 1.997: 0.758, so 75.8 percent.',
        M('x = \\frac{36.966 - 35.453}{36.966 - 34.969} = \\frac{1.513}{1.997} = 0.758 \\Rightarrow \\mathbf{75.8\\,\\%}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What is an isotope? Which way does the average lean? And what equation finds the fraction? Pause.',
        List(['**1.** What is an isotope?', '**2.** Which way does the average lean?', '**3.** The equation for the fraction?']), pause(7)),
      B('Same element, different neutrons. Towards the more common isotope. And x times m1 plus one minus x times m2 equals the average.',
        List(['**1.** same protons, different neutrons', '**2.** towards the more common isotope', '**3.** $x\\,m_1 + (1-x)\\,m_2 = \\bar M$'])),
      B('In one line: the average leans towards the more common isotope.',
        Box('idea', 'In one line', '**The average leans towards the more common isotope.**')),
    ),
  ],
};
