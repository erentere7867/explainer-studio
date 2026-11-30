import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = mass, orange = heat q, green = specific heat c, purple = temperature change ΔT.
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)', PURPLE = 'var(--q-purple)';
const OPTS = ['385 J', '291 J', '6.890 J', '0.163 J', '0.599 J'];

const block = `
  <path class="d" d="M60 120 L160 70 H420 L320 120 Z" fill="#6c7487" stroke="var(--ink)" stroke-width="4"/>
  <path class="d" d="M320 120 L420 70 V190 L320 240 Z" fill="#4c5366" stroke="var(--ink)" stroke-width="4"/>
  <rect class="d" x="60" y="120" width="260" height="120" fill="#5a6275" stroke="var(--ink)" stroke-width="4"/>
  <text class="f" x="190" y="192" text-anchor="middle" font-size="32" font-weight="800" fill="${BLUE}">Fe, 42.3 g</text>
  <g id="flame" class="later f" fill="${ORANGE}"><path d="M120 330 q-22 -30 0 -60 q22 30 0 60z"/><path d="M200 330 q-26 -36 0 -72 q26 36 0 72z"/><path d="M280 330 q-22 -30 0 -60 q22 30 0 60z"/></g>
  <text id="flamel" class="later f" x="200" y="372" text-anchor="middle" font-size="26" fill="${ORANGE}">heat q flows in</text>
  <g class="d"><line x1="500" y1="40" x2="500" y2="260" stroke="var(--ink)" stroke-width="8"/><circle cx="500" cy="276" r="18" fill="${PURPLE}" stroke="${PURPLE}"/></g>
  <text class="f" x="530" y="200" font-size="26">20.5 °C</text>
  <g id="rise" class="later f"><line x1="500" y1="200" x2="500" y2="90" stroke="${PURPLE}" stroke-width="8"/>
    <text x="530" y="96" font-size="26" fill="${PURPLE}">35.8 °C</text></g>`;

export default {
  label: 'Question 14',
  topic: 'Heat, specific heat and temperature change',
  scenes: [
    S('Question 14', 'wide',
      B('Question fourteen. The temperature of a 42.3 gram sample of iron increases from 20.5 to 35.8 degrees Celsius. If the specific heat of iron is 0.450 joules per gram per kelvin, how many joules of heat were absorbed by the iron?',
        T('The temperature of a {blue#q1|$42.3$ g} sample of iron increases from {purple#q2|$20.5\\ ^\\circ$C to $35.8\\ ^\\circ$C}. If the {green#q3|specific heat of iron is $0.450$ J/g·K}, how many joules of {orange#q4|**heat**} were absorbed by iron?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '42.3' }), hl('q2', { at: '20.5' }), hl('q3', { at: 'specific heat' }), hl('q4', { at: 'how many joules' })),
      B('So: a piece of iron warms up, and they want how much heat energy went into it.',
        Box('rule', 'In one line', 'a piece of iron warms up · want: the {orange|heat} it absorbed')),
    ),
    S('Picture it', 'split',
      B('Here is the iron block, 42.3 grams, at 20.5 degrees. Heat is energy that flows from something hot to something colder. We heat the block, energy flows in, and its temperature climbs to 35.8 degrees.',
        Svg(640, 390, block, { to: 'R', scale: 1.05 }), show('flame', { at: 'We heat' }), show('flamel', { at: 'We heat' }), show('rise', { at: 'climbs' }),
        T('{orange|**Heat**}: energy flowing from hot to cold. It goes **into** the iron, so the iron warms.')),
      B('A puzzle. The same flame heats one kilogram of water and one kilogram of iron for the same time. Which one gets hotter? Pause and guess.',
        Box('warn', 'Puzzle', 'same flame, same time, 1 kg of water vs 1 kg of iron: which gets **hotter**?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('The iron gets much hotter. Every material has its own “price” for warming up: the specific heat, the energy needed to warm one gram by one degree. Water’s price is high, 4.184 joules. Iron’s is low, only 0.450.',
        Table([['Material', 'specific heat $c$ (J/g·K)', 'meaning'], ['water', '4.184', 'expensive to warm'], ['iron', '{green|0.450}', 'cheap to warm: gets hot fast']])),
      B('So the heat needed is the price per gram per degree, times the grams, times the degrees.',
        Box('idea', 'The big idea', '{orange|heat} = {blue|grams} × {green|price per gram per degree} × {purple|degrees}'), M('\\orange{q} = \\blue{m} \\times \\green{c} \\times \\purple{\\Delta T}')),
      B('Each part makes sense on its own: twice the mass needs twice the heat, and twice the temperature rise needs twice the heat too.',
        T('Double the {blue|mass} → double the {orange|heat}. Double the {purple|rise} → double the {orange|heat}.')),
    ),
    S('Solving step by step', 'wide',
      B('Step one: the temperature change, after minus before. Pause and work it out.',
        M('\\purple{\\Delta T} = 35.8 - 20.5 = \\ ?'), pause(4)),
      B('15.3 degrees. A change of one degree Celsius is the same as one kelvin, so that’s also 15.3 kelvin, matching the units of the specific heat.',
        M('\\purple{\\Delta T = 15.3\\ ^\\circ\\text{C} = 15.3\\ \\text{K}}')),
      B('Step two: estimate. Roughly 40 grams, times about a half, times about 15. What’s that? Pause.',
        T('Estimate: $40 \\times 0.5 \\times 15 \\approx$ ?'), pause(4)),
      B('About 300 joules. Now exactly: 42.3 grams times 0.450 joules per gram per kelvin times 15.3 kelvin. Grams cancel grams, kelvin cancels kelvin, and joules are left: 291 joules.',
        M('\\orange{q} = \\blue{42.3\\ \\cancel{\\text{g}}} \\times \\green{0.450\\ \\tfrac{\\text{J}}{\\cancel{\\text{g}}\\cdot\\cancel{\\text{K}}}} \\times \\purple{15.3\\ \\cancel{\\text{K}}} = \\orange{291\\ \\text{J}}', { id: 'r' }),
        hl('r', { at: '291 joules', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('291 joules: option B.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-B', { at: 'option B' }), strike('c-A', { at: 'option B' }), strike('c-D', { at: 'option B' }), strike('c-E', { at: 'option B' })),
      B('Sense check: close to our estimate of 300, and positive, because the iron absorbed heat.',
        List(['^^✓^^ ≈ 300 J estimate', '^^✓^^ positive: heat went **in**'], { to: 'R' })),
      B('The trap is C, 6.890 joules: that’s 0.450 times 15.3, the answer if you forget the mass.',
        strike('c-C', { at: 'The trap' }), Box('warn', 'Trap', 'C = $0.450 \\times 15.3$: the **mass was forgotten**', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A mass, a specific heat, and a temperature change, or any three of the four quantities in q equals m c delta T.',
        Box('rule', 'Clues', '“specific heat” · a mass · a temperature change · asks for heat, or for $m$, $c$ or $\\Delta T$')),
      B('The recipe: find delta T as after minus before. Check the units match the specific heat. Multiply, or rearrange if they ask for something else.',
        Table([['', 'Recipe'], ['1', '{purple|$\\Delta T$ = after − before} (°C change = K change)'], ['2', 'units: grams and J/g·K together (or kg and J/kg·K)'],
          ['3', '{orange|$q = mc\\Delta T$}, or rearranged: $\\Delta T = q/(mc)$'], ['4', 'sign: + absorbed, − released']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. How much heat does it take to warm 100.0 grams of water from 25.0 to 30.0 degrees Celsius? Water’s specific heat is 4.184 joules per gram per kelvin. Pause and solve it.',
        T('$100.0$ g of water, $25.0 \\to 30.0\\ ^\\circ$C, $c = 4.184$ J/g·K. **Find $q$.**'), pause(8)),
      B('Delta T is 5.0. So q is 100.0 times 4.184 times 5.0: 2092 joules, about 2.1 kilojoules.',
        M('q = 100.0 \\times 4.184 \\times 5.0 = \\mathbf{2092\\ J} \\approx 2.1\\ \\text{kJ}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What does specific heat mean? What is the formula for heat? And why is a temperature change the same in Celsius and kelvin? Pause.',
        List(['**1.** What is specific heat?', '**2.** The formula for heat?', '**3.** Why is a change the same in °C and K?']), pause(7)),
      B('The energy to warm one gram by one degree. q equals m c delta T. And because both scales have the same step size.',
        List(['{green|**1.** energy for 1 g, 1 degree}', '{orange|**2.** $q = mc\\Delta T$}', '{purple|**3.** same step size, different zero}'])),
      B('In one line: heat equals grams times the price per gram per degree, times the degrees.',
        Box('idea', 'In one line', '**Heat = grams × price per gram per degree × degrees.**')),
    ),
  ],
};
