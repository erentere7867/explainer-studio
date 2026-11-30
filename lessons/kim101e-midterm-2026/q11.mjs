import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: pink = oxygen, blue = nitrogen, purple = the mixture, grey = conditions (P, V, T).
const PINK = 'var(--pink)', BLUE = 'var(--q-blue)', PURPLE = 'var(--q-purple)', GREY = 'var(--q-grey)';
const OPTS = ['4.4 atm', '10.4 atm', '2.5 atm', '8.0 atm', '1.0 atm'];

const dots = (x0, y0, w, h, n, color, seed) => Array.from({ length: n }, (_, i) => {
  const a = Math.sin((i + 1) * 12.9898 * seed) * 43758.5453, b = Math.sin((i + 1) * 78.233 * seed) * 12345.678;
  return `<circle cx="${(x0 + 14 + (a - Math.floor(a)) * (w - 28)).toFixed(1)}" cy="${(y0 + 14 + (b - Math.floor(b)) * (h - 28)).toFixed(1)}" r="8" fill="${color}"/>`;
}).join('');
const mixing = `
  <rect class="d" x="10" y="80" width="160" height="140" rx="12" fill="rgba(255,122,168,.08)" stroke="${PINK}" stroke-width="5"/>
  <g class="f">${dots(10, 80, 160, 140, 8, PINK, 1.3)}</g>
  <text class="f" x="90" y="258" text-anchor="middle" font-size="25" font-weight="700" fill="${PINK}">O₂: 4 L, 2 atm</text>
  <text class="f" x="90" y="290" text-anchor="middle" font-size="23" fill="${GREY}">0 °C</text>
  <rect class="d" x="200" y="50" width="200" height="170" rx="12" fill="rgba(90,184,255,.08)" stroke="${BLUE}" stroke-width="5"/>
  <g class="f">${dots(200, 50, 200, 170, 12, BLUE, 2.7)}</g>
  <text class="f" x="300" y="258" text-anchor="middle" font-size="25" font-weight="700" fill="${BLUE}">N₂: 6 L, 2 atm</text>
  <text class="f" x="300" y="290" text-anchor="middle" font-size="23" fill="${GREY}">0 °C</text>
  <g id="arrow" class="later d"><path d="M420 140 H490 M474 126 L492 140 L474 154" fill="none" stroke="var(--yellow)" stroke-width="6"/></g>
  <g id="mix" class="later f"><rect x="510" y="70" width="190" height="150" rx="12" fill="rgba(224,140,255,.08)" stroke="${PURPLE}" stroke-width="5"/>
    ${dots(510, 70, 190, 150, 8, PINK, 4.1)}${dots(510, 70, 190, 150, 12, BLUE, 5.3)}
    <text x="605" y="258" text-anchor="middle" font-size="25" font-weight="700" fill="${PURPLE}">mixture: 5 L</text>
    <text x="605" y="290" text-anchor="middle" font-size="23" fill="${GREY}">25 °C, P = ?</text></g>`;

export default {
  label: 'Question 11',
  topic: 'Mixing gases: the ideal gas law and partial pressures',
  scenes: [
    S('Question 11', 'wide',
      B('Question eleven. In separate containers, there are 4 litres of oxygen gas and 6 litres of nitrogen gas, each at zero degrees Celsius and 2 atmospheres. These non-reacting gases are mixed in a 5 litre container at 25 degrees Celsius. What is the total pressure of this mixture?',
        T('In separate containers, {pink#q1|$4$ L of $\\ce{O2(g)}$} and {blue#q2|$6$ L of $\\ce{N2(g)}$} are present, each at {grey#q3|$0\\ ^\\circ$C and $2$ atm}. These non-reacting gases are mixed in a {purple#q4|$5$ L container at $25\\ ^\\circ$C}. What is the **total pressure** of this mixture?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '4 litres' }), hl('q2', { at: '6 litres' }), hl('q3', { at: 'zero degrees' }), hl('q4', { at: '5 litre' })),
      B('So: two gases in two boxes, poured together into a new box at a new temperature, and they want the new pressure.',
        Box('rule', 'In one line', 'two gases → mixed in a new box at a new temperature · want: **total pressure**')),
    ),
    S('Picture it', 'wide',
      B('Here are the two containers: oxygen on the left, nitrogen on the right, both at 2 atmospheres and zero degrees.',
        Svg(720, 310, mixing, { scale: 1.6 })),
      B('Now we move both gases into one 5 litre box and warm it to 25 degrees. They don’t react, they just share the space.',
        show('arrow', { at: 'move both' }), show('mix', { at: 'move both' })),
      B('A puzzle. Oxygen and nitrogen are different gases with different molecules. Does it matter, for the pressure, which gas a molecule is? Pause and guess.',
        Box('warn', 'Puzzle', 'does the **kind** of gas matter for the pressure?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Pressure is the push of molecules hitting the walls. For an ideal gas, the molecules are so tiny and far apart that only their number matters, not their kind. So in a mixture each gas pushes as if it were alone, and the pushes add up. This is Dalton’s law.',
        Box('idea', 'The big idea', '**Pressure counts molecules, not their kind. Add up the moles, then use the gas law once.**'),
        M('P_{total} = \\pink{P_{\\ce{O2}}} + \\blue{P_{\\ce{N2}}} \\qquad \\text{(Dalton’s law)}')),
      B('The plan: one, moles of oxygen. Two, moles of nitrogen. Three, add them. Four, the pressure in the new box.',
        T('**Plan:** ① {pink|mol O₂} ② {blue|mol N₂} ③ {purple|total moles} ④ {purple|$P$ in the new box}')),
    ),
    S('The tool: the gas law, and kelvin', 'split',
      B('The ideal gas law: P V equals n R T. To count moles, rearrange: n equals P V over R T.',
        M('PV = nRT \\quad\\Rightarrow\\quad n = \\frac{PV}{RT}'),
        Table([['Symbol', 'Unit'], ['$P$', 'atm'], ['$V$', 'L'], ['$n$', 'mol'], ['$T$', 'K (kelvin!)'], ['$R$', '0.08206 L·atm/(mol·K)']], { to: 'R' })),
      B('Temperature must be in kelvin, which counts from absolute zero. Doubling the kelvin temperature doubles how hard molecules hit; Celsius has no such meaning. Zero Celsius is 273 kelvin, and 25 Celsius is 298 kelvin.',
        M('\\grey{T_1} = 0 + 273 = \\grey{273\\ \\text{K}}'), M('\\grey{T_2} = 25 + 273 = \\grey{298\\ \\text{K}}')),
    ),
    S('Steps 1–3 of 4 · Count the molecules', 'wide',
      B('Step one, oxygen: 2 atmospheres times 4 litres, over 0.08206 times 273. That’s 0.357 moles.',
        M('\\pink{n_{\\ce{O2}}} = \\frac{2 \\times 4}{0.08206 \\times 273} = \\pink{0.357\\ \\text{mol}}')),
      B('Step two, nitrogen: same pressure and temperature, 6 litres. Pause and work it out.',
        M('\\blue{n_{\\ce{N2}}} = \\frac{2 \\times 6}{0.08206 \\times 273} = \\ ?'), pause(5)),
      B('0.536 moles.',
        M('\\blue{n_{\\ce{N2}} = 0.536\\ \\text{mol}}')),
      B('Step three: together, 0.357 plus 0.536 is 0.893 moles of gas.',
        Box('idea', 'Result', '{purple|$n_{total} = 0.357 + 0.536 = 0.893$ mol}', { id: 'n' }), hl('n', { at: 'together' })),
    ),
    S('Step 4 of 4 · The new pressure', 'wide',
      B('First, estimate. 10 litres of gas at 2 atmospheres squeezed into 5 litres doubles the pressure, to 4 atmospheres. And warming it from 273 to 298 kelvin pushes it up a little more. Pause: roughly what do you expect?',
        Box('rule', 'Estimate', '10 L → 5 L doubles 2 atm to **4 atm**; warming 273 → 298 K adds a little → a bit **above 4 atm**'), pause(5)),
      B('Now exactly: P equals n R T over V. 0.893 times 0.08206 times 298, over 5 litres.',
        M('P = \\frac{\\purple{0.893} \\times 0.08206 \\times \\grey{298}}{\\purple{5}} = 4.37\\ \\text{atm} \\approx \\mathbf{4.4\\ atm}', { id: 'r' }), hl('r', { at: 'over 5' , hold: Infinity })),
      B('That is 4.37, about 4.4 atmospheres, just above 4, as estimated.',
        T('^^✓^^ 4.37 atm: a bit above 4, as estimated')),
      B('A shortcut: since n and R don’t change, P V over T is the same before and after. Total P V over T before is 2 times 10 over 273; after, it’s P times 5 over 298. Same answer.',
        M('\\frac{2 \\times 10}{273} = \\frac{P \\times 5}{298} \\;\\Rightarrow\\; P = \\frac{20}{273} \\times \\frac{298}{5} = 4.37\\ \\text{atm}')),
    ),
    S('Answer and sense check', 'split',
      B('4.4 atmospheres: option A.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-A', { at: 'option A' })),
      B('Our estimate rules out the rest: it must be a bit more than 4 atmospheres. Not 10.4, 8, 2.5 or 1.',
        strike('c-B', { at: '10.4' }), strike('c-D', { at: '8' }), strike('c-C', { at: '2.5' }), strike('c-E', { at: 'or 1' }),
        List(['^^✓^^ squeezed (×2) and warmed (a bit more) → just above 4 atm'], { to: 'R' })),
      B('The usual trap is using Celsius in the gas law. With zero degrees in the bottom of the fraction you’d divide by zero, which shows Celsius can’t work.',
        Box('warn', 'Trap', '°C in $PV = nRT$: 0 °C would mean dividing by **zero**. Always kelvin.', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? Gases in separate containers mixed into one, or a gas moved to a new volume or temperature, and they ask for a pressure.',
        Box('rule', 'Clues', 'gases **mixed**, or moved to a new $V$ or $T$ · “non-reacting” · asks for the (total or partial) **pressure**')),
      B('The recipe: kelvin first. Moles of each gas from P V over R T. Add the moles. Then P equals n R T over V in the new box. Or use the shortcut, P V over T stays the same.',
        Table([['', 'Recipe'], ['1', '{grey|°C + 273 → K}'], ['2', '$n = PV/RT$ for each gas'], ['3', 'add the moles (Dalton)'], ['4', '$P = n_{total}RT/V$ · or $\\sum \\frac{PV}{T}$ before = $\\frac{PV}{T}$ after']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. 3 litres of helium at 1 atmosphere and 2 litres of argon at 3 atmospheres, both at 27 degrees Celsius, are mixed in a 4 litre container, also at 27 degrees. What is the total pressure? Pause and solve it.',
        T('$3$ L He at $1$ atm + $2$ L Ar at $3$ atm, both at $27\\ ^\\circ$C → mixed in $4$ L at $27\\ ^\\circ$C. **Total P?**'), pause(10)),
      B('The temperature doesn’t change, so use the shortcut with the same T: P V before is 3 plus 6, which is 9. Divide by the new 4 litres: 2.25 atmospheres.',
        M('P = \\frac{1 \\times 3 + 3 \\times 2}{4} = \\frac{9}{4} = \\mathbf{2.25\\ atm}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. Does the kind of gas matter for pressure? Why must temperature be in kelvin? And how do you find the pressure of a mixture? Pause.',
        List(['**1.** Does the kind of gas matter?', '**2.** Why kelvin?', '**3.** Pressure of a mixture: how?']), pause(7)),
      B('No, only the number of molecules. Because the gas law needs absolute temperature, counted from absolute zero. And add the moles, then P equals n R T over V.',
        List(['**1.** no: only the number of molecules', '{grey|**2.** absolute temperature, from absolute zero}', '{purple|**3.** add moles, then $P = nRT/V$}'])),
      B('In one line: pressure counts molecules, so add up the moles and use the gas law once.',
        Box('idea', 'In one line', '**Pressure counts molecules: add up the moles, use the gas law once.**')),
    ),
  ],
};
