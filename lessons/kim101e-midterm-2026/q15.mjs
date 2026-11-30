import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = volume, green = molarity, orange = moles, purple = grams.
const BLUE = 'var(--q-blue)';
const OPTS = ['51.64 g', '0.09 g', '0.16 g', '18.74 g', '37.51 g'];

const flask = `
  <path class="d" d="M190 30 V160 L60 330 Q50 350 75 350 H385 Q410 350 400 330 L270 160 V30" fill="none" stroke="var(--ink)" stroke-width="5"/>
  <line class="d" x1="176" y1="110" x2="284" y2="110" stroke="var(--yellow)" stroke-width="4"/>
  <text class="f" x="300" y="118" font-size="25" fill="var(--yellow)">450 mL mark</text>
  <g id="solid" class="later f"><path d="M150 342 Q230 300 310 342 Z" fill="var(--q-purple)"/></g>
  <text id="solidl" class="later f" x="420" y="330" font-size="24" fill="var(--q-purple)">1. weigh the AgNO₃ in</text>
  <g id="fill" class="later f"><path d="M190 120 V160 L60 330 Q50 350 75 350 H385 Q410 350 400 330 L270 160 V120 Z" fill="rgba(90,184,255,.25)"/>
    <g fill="var(--ink)"><circle cx="160" cy="300" r="6"/><circle cx="230" cy="280" r="6"/><circle cx="300" cy="310" r="6"/><circle cx="230" cy="200" r="6"/><circle cx="200" cy="240" r="6"/></g></g>
  <text id="filll" class="later f" x="420" y="200" font-size="24" fill="${BLUE}">2. add water up to the mark</text>
  <text class="f" x="230" y="400" text-anchor="middle" font-size="25">volumetric flask</text>`;

export default {
  label: 'Question 15',
  topic: 'Molarity: how much solute to weigh out',
  scenes: [
    S('Question 15', 'wide',
      B('Question fifteen. How many grams of pure silver nitrate, AgNO3, are needed to make 450 millilitres of an aqueous solution that is 0.245 molar?',
        T('How many {purple#q1|**grams**} of pure silver nitrate ($\\ce{AgNO3}$) are needed to make {blue#q2|$450$ mL} of an aqueous solution that is {green#q3|$0.245$ M}?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: 'How many grams' }), hl('q2', { at: '450' }), hl('q3', { at: '0.245' })),
      B('So: we want to make a silver nitrate solution of a given strength and volume, and they ask how much solid to weigh out.',
        Box('rule', 'In one line', 'make {blue|450 mL} of a {green|0.245 M} solution · want: the {purple|grams} of solid to weigh out')),
    ),
    S('Picture it: making a solution', 'split',
      B('A solution is a solid, the solute, dissolved evenly in a liquid, the solvent. Aqueous means the solvent is water.',
        Svg(720, 420, flask, { to: 'R', scale: 1.0 }), T('**Solution** = **solute** (here $\\ce{AgNO3}$) dissolved in a **solvent** (water). **Aqueous** = in water.')),
      B('The strength is given as molarity, capital M: moles of solute per litre of solution. So 0.245 molar means 0.245 moles of silver nitrate in every litre.',
        M('\\green{M} = \\frac{\\orange{\\text{moles of solute}}}{\\blue{\\text{litres of solution}}}')),
      B('A puzzle. To make it, do we weigh the solid and then add 450 millilitres of water? Pause and think.',
        Box('warn', 'Puzzle', 'weigh the solid, then add **450 mL of water**. Right?'), pause(5)),
      B('Not quite. Molarity counts litres of solution, not of water. So chemists put the solid in a flask and add water up to the 450 millilitre mark.',
        show('solid', { at: 'put the solid' }), show('solidl', { at: 'put the solid' }), show('fill', { at: 'up to the' }), show('filll', { at: 'up to the' }),
        T('Fill **up to the mark**: the total {blue|solution} is 450 mL')),
    ),
    S('The big idea', 'wide',
      B('If molarity is moles per litre, then moles are molarity times litres. And once we know moles, the molar mass turns moles into grams.',
        Box('idea', 'The big idea', '**{orange|moles} = {green|molarity} × {blue|litres}, then {purple|grams} = {orange|moles} × molar mass.**')),
      B('The plan: one, millilitres to litres. Two, moles. Three, the molar mass. Four, grams.',
        T('**Plan:** ① {blue|mL → L} ② {orange|moles} ③ molar mass ④ {purple|grams}')),
    ),
    S('Solving step by step', 'wide',
      B('Step one: 450 millilitres is 0.450 litres. Step two: moles equal 0.245 moles per litre times 0.450 litres. Pause and multiply.',
        M('\\blue{V = 0.450\\ \\text{L}} \\qquad \\orange{n} = \\green{0.245\\ \\tfrac{\\text{mol}}{\\text{L}}} \\times \\blue{0.450\\ \\text{L}} = \\ ?'), pause(4)),
      B('0.1103 moles. The litres cancel and moles are left.',
        M('\\orange{n = 0.1103\\ \\text{mol}}')),
      B('Step three: the molar mass of silver nitrate. Silver 107.9, nitrogen 14.01, and three oxygens at 16.00. Together, 169.9 grams per mole.',
        M('M_{\\ce{AgNO3}} = 107.9 + 14.01 + 3(16.00) = 169.9\\ \\text{g/mol}')),
      B('Step four. Estimate first: about 0.11 moles times about 170 is roughly 19 grams. Exactly: 0.1103 times 169.9 is 18.73 grams.',
        Box('answer', 'Result', '{purple|$m = 0.1103 \\times 169.9 = 18.73$ g} ✓ close to the 19 g estimate', { id: 'r' }), hl('r', { at: '18.73', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('That’s option D, 18.74 grams. The last digit only depends on how the atomic masses are rounded.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-D', { at: 'option D' })),
      B('0.09 and 0.16 grams are far too small for nearly half a litre of this solution. 37.51 is about double, and 51.64 is far too much.',
        strike('c-B', { at: '0.09' }), strike('c-C', { at: '0.16' }), strike('c-E', { at: '37.51' }), strike('c-A', { at: '51.64' })),
      B('The classic slip is forgetting to change millilitres into litres. That gives eighteen thousand grams, eighteen kilograms of silver nitrate, which is clearly absurd.',
        Box('warn', 'Trap', 'using 450 instead of 0.450 L → **18 kg**: absurd', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A volume and a molarity, and they ask for a mass, or the other way round.',
        Box('rule', 'Clues', 'a **volume** + a **molarity (M)** · asks for grams or moles (or the reverse)')),
      B('The recipe is a chain: litres times molarity gives moles, and moles times molar mass gives grams. To go backwards, divide instead.',
        M('\\blue{\\text{L}} \\xrightarrow{\\times\\, \\green{M}} \\orange{\\text{mol}} \\xrightarrow{\\times\\, \\text{g/mol}} \\purple{\\text{g}}')),
    ),
    S('Your turn', 'wide',
      B('Your turn. How many grams of sodium chloride are needed for 250 millilitres of a 0.100 molar solution? Sodium chloride is 58.44 grams per mole. Pause and solve it.',
        T('$250$ mL of $0.100$ M $\\ce{NaCl}$ ($58.44$ g/mol). **How many grams?**'), pause(8)),
      B('0.250 litres times 0.100 is 0.0250 moles. Times 58.44 is 1.461 grams.',
        M('0.250 \\times 0.100 = 0.0250\\ \\text{mol} \\;\\Rightarrow\\; 0.0250 \\times 58.44 = \\mathbf{1.461\\ g}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What does molarity mean? How do you get moles from it? And why must the volume be in litres? Pause.',
        List(['**1.** What does molarity mean?', '**2.** Moles from molarity?', '**3.** Why litres?']), pause(6)),
      B('Moles per litre of solution. Molarity times litres. And because molarity is defined per litre.',
        List(['{green|**1.** moles per litre of solution}', '{orange|**2.** $n = M \\times V$}', '{blue|**3.** M is per **litre**}'])),
      B('In one line: litres times molarity gives moles, and moles times molar mass gives grams.',
        Box('idea', 'In one line', '**{blue|Litres} × {green|molarity} = {orange|moles}; {orange|moles} × molar mass = {purple|grams}.**')),
    ),
  ],
};
