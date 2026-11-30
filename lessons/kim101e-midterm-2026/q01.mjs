import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key, used in text, formulas and drawings: blue = total energy change (ΔU) and the bomb's data,
// orange = heat (ΔH), wavy arrows; green = work (PΔV), straight push arrows; purple = volume (ΔV); grey = air/pressure.
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)', GREEN = 'var(--q-green)', PURPLE = 'var(--q-purple)', GREY = 'var(--q-grey)';
const OPTS = ['48.35 L', '12.01 L', '6.18 L', '24.13 L', '19.74 L'];

const wavy = (x, y, len, color) =>
  `<path d="M${x} ${y} ${Array.from({ length: Math.round(len / 20) }, (_, i) => `q 10 ${i % 2 ? 12 : -12} 20 0`).join(' ')}" fill="none" stroke="${color}" stroke-width="5"/>
   <path d="M${x + len - 14} ${y - 12} L${x + len + 4} ${y} L${x + len - 14} ${y + 12}" fill="none" stroke="${color}" stroke-width="5"/>`;
const down = (x, y1, y2, color) => `<path d="M${x} ${y1} V${y2} M${x - 12} ${y2 - 16} L${x} ${y2} L${x + 12} ${y2 - 16}" fill="none" stroke="${color}" stroke-width="5"/>`;
const up = (x, y1, y2, color) => `<path d="M${x} ${y1} V${y2} M${x - 12} ${y2 + 16} L${x} ${y2} L${x + 12} ${y2 + 16}" fill="none" stroke="${color}" stroke-width="5"/>`;

// Board 2: the two containers, built part by part as the narrator names them.
const containers = `
  <rect class="d" x="40" y="120" width="320" height="260" rx="16" fill="rgba(90,184,255,.12)" stroke="${BLUE}" stroke-width="5"/>
  <rect class="d" x="125" y="190" width="150" height="150" rx="22" fill="#2a3348" stroke="var(--ink)" stroke-width="10"/>
  <g class="f" fill="var(--ink)"><circle cx="150" cy="200" r="6"/><circle cx="200" cy="200" r="6"/><circle cx="250" cy="200" r="6"/></g>
  <path class="f" d="M200 318 q-20 -28 0 -58 q20 30 0 58z" fill="${ORANGE}"/>
  <text class="f" x="60" y="368" font-size="22" fill="${BLUE}">water</text>
  <g class="d"><line x1="320" y1="40" x2="320" y2="300" stroke="var(--ink)" stroke-width="8"/><circle cx="320" cy="316" r="15" fill="${BLUE}" stroke="${BLUE}"/></g>
  <g id="rise" class="later d"><line x1="320" y1="300" x2="320" y2="140" stroke="${BLUE}" stroke-width="8"/></g>
  <text id="risel" class="later f" x="304" y="118" text-anchor="end" font-size="30" font-weight="800" fill="${BLUE}">+18 °C</text>
  <text class="f" x="200" y="420" text-anchor="middle" font-size="28" font-weight="700">Bomb calorimeter</text>
  <text class="f" x="200" y="454" text-anchor="middle" font-size="24" fill="var(--yellow)">sealed and rigid: volume can't change</text>
  <g id="cyl" class="later d"><path d="M540 60 V380 H820 V60" fill="none" stroke="var(--ink)" stroke-width="8"/>
    <rect x="544" y="232" width="272" height="144" fill="rgba(255,138,76,.16)" stroke="none"/>
    <rect x="544" y="214" width="272" height="18" fill="#8a94a8" stroke="#8a94a8"/></g>
  <g id="air" class="later d">${down(600, 70, 140, GREY)}${down(680, 70, 140, GREY)}${down(760, 70, 140, GREY)}</g>
  <text id="airl" class="later f" x="680" y="52" text-anchor="middle" font-size="24" fill="${GREY}">air presses: 1 atm, constant</text>
  <g id="heat2" class="later d">${wavy(826, 300, 60, ORANGE)}</g>
  <text id="heat2l" class="later f" x="830" y="352" font-size="22" fill="${ORANGE}">72.16 kJ</text>
  <text id="heat2l2" class="later f" x="830" y="378" font-size="22" fill="${ORANGE}">heat out</text>
  <g id="dv" class="later f"><rect x="544" y="166" width="272" height="48" fill="rgba(224,140,255,.35)" stroke="none"/>
    <rect x="544" y="148" width="272" height="18" fill="none" stroke="var(--ink)" stroke-width="3" stroke-dasharray="10 7"/></g>
  <text id="dvl" class="later f" x="680" y="198" text-anchor="middle" font-size="28" font-weight="800" fill="${PURPLE}">ΔV = ?</text>
  <text id="cyll" class="later f" x="680" y="420" text-anchor="middle" font-size="28" font-weight="700">Cylinder with a piston</text>
  <text id="cyll2" class="later f" x="680" y="454" text-anchor="middle" font-size="24" fill="var(--yellow)">lid can slide up and down</text>`;

// Board 3: energy leaves the chemicals as heat (wavy) or as work (straight push).
const ways = `
  <rect class="d" x="250" y="110" width="220" height="150" rx="22" fill="rgba(90,184,255,.12)" stroke="${BLUE}" stroke-width="5"/>
  <g class="f" fill="var(--ink)" stroke="var(--muted)" stroke-width="3">
    <circle cx="310" cy="160" r="14"/><circle cx="350" cy="160" r="14"/><line x1="324" y1="160" x2="336" y2="160"/>
    <circle cx="380" cy="215" r="14"/><circle cx="420" cy="205" r="14"/><line x1="394" y1="212" x2="406" y2="208"/>
    <circle cx="300" cy="222" r="14"/></g>
  <text class="f" x="360" y="296" text-anchor="middle" font-size="26" fill="${BLUE}">chemicals: energy U stored inside</text>
  <g id="hw" class="later d"><path d="M246 185 q-10 -12 -20 0 q-10 12 -20 0 q-10 -12 -20 0 q-10 12 -20 0 q-10 -12 -20 0 q-10 12 -20 0 q-10 -12 -20 0" fill="none" stroke="${ORANGE}" stroke-width="5"/>
    <path d="M118 173 L100 185 L118 197" fill="none" stroke="${ORANGE}" stroke-width="5"/></g>
  <text id="hwl" class="later f" x="40" y="150" font-size="30" font-weight="800" fill="${ORANGE}">heat</text>
  <text id="hwl2" class="later f" x="40" y="240" font-size="23" fill="var(--muted)">warms things up</text>
  <g id="ww" class="later d"><path d="M470 185 H600" stroke="${GREEN}" stroke-width="6"/><path d="M584 171 L602 185 L584 199" fill="none" stroke="${GREEN}" stroke-width="6"/>
    <rect x="606" y="150" width="60" height="70" rx="6" fill="#59606f" stroke="var(--ink)" stroke-width="3"/></g>
  <text id="wwl" class="later f" x="540" y="150" text-anchor="middle" font-size="30" font-weight="800" fill="${GREEN}">work</text>
  <text id="wwl2" class="later f" x="560" y="250" text-anchor="middle" font-size="23" fill="var(--muted)">pushes something</text>`;

// Energy bars: the same total in both containers; in the cylinder part of it is work.
const bars = (nums) => `
  <text class="f" x="0" y="94" font-size="28" font-weight="700">Bomb</text>
  <rect class="d" x="170" y="60" width="620" height="54" rx="8" fill="${ORANGE}" stroke="${ORANGE}"/>
  <text class="f" x="480" y="97" text-anchor="middle" font-size="26" font-weight="800" fill="#0d1322">${nums ? 'heat 74.16 kJ' : 'all heat'}</text>
  <g id="tot${nums ? 2 : 1}" class="later d"><path d="M170 46 V30 H790 V46" fill="none" stroke="${BLUE}" stroke-width="5"/></g>
  <text id="totl${nums ? 2 : 1}" class="later f" x="480" y="22" text-anchor="middle" font-size="25" font-weight="700" fill="${BLUE}">total energy lost${nums ? ': 74.16 kJ' : ''}</text>
  <text class="f" x="0" y="214" font-size="28" font-weight="700">Cylinder</text>
  <rect class="d" x="170" y="180" width="536" height="54" rx="8" fill="${ORANGE}" stroke="${ORANGE}"/>
  <text class="f" x="438" y="217" text-anchor="middle" font-size="26" font-weight="800" fill="#0d1322">heat${nums ? ' 72.16 kJ' : ''}</text>
  <g id="wk${nums ? 2 : 1}" class="later d"><rect x="706" y="180" width="84" height="54" rx="8" fill="${GREEN}" stroke="${GREEN}"/></g>
  <text id="wkl${nums ? 2 : 1}" class="later f" x="748" y="272" text-anchor="middle" font-size="25" font-weight="800" fill="${GREEN}">work${nums ? ' 2.00 kJ' : ' (pushing)'}</text>
  <g id="same${nums ? 2 : 1}" class="later d"><line x1="790" y1="40" x2="790" y2="250" stroke="${BLUE}" stroke-width="3" stroke-dasharray="8 6"/></g>`;

// Board 4: Celsius and kelvin ladders have the same rung spacing.
const ladders = (() => {
  const y = (i) => 400 - i * 17;
  const ticks = (x) => Array.from({ length: 21 }, (_, i) => `<line x1="${x}" y1="${y(i)}" x2="${x + (i % 10 ? 22 : 40)}" y2="${y(i)}" stroke="var(--muted)" stroke-width="3"/>`).join('');
  return `
  <g class="d"><line x1="120" y1="400" x2="120" y2="60" stroke="var(--ink)" stroke-width="4"/>${ticks(120)}</g>
  <g class="f"><text x="104" y="${y(0) + 8}" text-anchor="end" font-size="24">0 °C</text><text x="104" y="${y(10) + 8}" text-anchor="end" font-size="24">10 °C</text><text x="104" y="${y(20) + 8}" text-anchor="end" font-size="24">20 °C</text></g>
  <g class="d"><line x1="380" y1="400" x2="380" y2="60" stroke="var(--ink)" stroke-width="4"/>${ticks(380)}</g>
  <g class="f"><text x="440" y="${y(0) + 8}" font-size="24">273 K</text><text x="440" y="${y(10) + 8}" font-size="24">283 K</text><text x="440" y="${y(20) + 8}" font-size="24">293 K</text></g>
  <g id="span18" class="later d"><path d="M190 ${y(0)} H210 V${y(18)} H190" fill="none" stroke="${BLUE}" stroke-width="5"/><path d="M350 ${y(0)} H330 V${y(18)} H350" fill="none" stroke="${BLUE}" stroke-width="5"/></g>
  <text id="span18l" class="later f" x="270" y="${y(9) + 10}" text-anchor="middle" font-size="25" font-weight="800" fill="${BLUE}">18 steps</text>
  <text class="f" x="250" y="450" text-anchor="middle" font-size="25" fill="var(--yellow)">same step size, different zero</text>`;
})();

// Board 6: work = force × distance = P × A × d = P × ΔV.
const piston = `
  <path class="d" d="M80 60 V420 H420 V60" fill="none" stroke="var(--ink)" stroke-width="8"/>
  <rect class="f" x="84" y="262" width="332" height="154" fill="rgba(255,138,76,.14)"/>
  <rect class="d" x="84" y="244" width="332" height="18" fill="#8a94a8" stroke="#8a94a8"/>
  <g id="pa" class="later d">${down(150, 40, 140, GREY)}${down(250, 40, 140, GREY)}${down(350, 40, 140, GREY)}</g>
  <text id="pal" class="later f" x="250" y="22" text-anchor="middle" font-size="26" fill="${GREY}">air: pressure P on every m²</text>
  <text id="area" class="later f" x="250" y="300" text-anchor="middle" font-size="26" font-weight="700" fill="var(--yellow)">piston area A</text>
  <g id="lift" class="later f"><rect x="84" y="174" width="332" height="70" fill="rgba(224,140,255,.35)"/>
    <rect x="84" y="156" width="332" height="18" fill="none" stroke="var(--ink)" stroke-width="3" stroke-dasharray="10 7"/></g>
  <g id="dist" class="later d">${up(460, 252, 168, PURPLE)}</g>
  <text id="distl" class="later f" x="478" y="218" font-size="30" font-weight="800" fill="${PURPLE}">d</text>
  <text id="sweptl" class="later f" x="250" y="218" text-anchor="middle" font-size="26" font-weight="800" fill="${PURPLE}">A × d = ΔV</text>`;

// Board 7: 1 m³ holds 10 × 10 × 10 one-litre cubes.
const cube = (() => {
  const s = 30, x0 = 60, y0 = 120;
  const grid = Array.from({ length: 11 }, (_, i) => `<line x1="${x0 + i * s}" y1="${y0}" x2="${x0 + i * s}" y2="${y0 + 10 * s}"/><line x1="${x0}" y1="${y0 + i * s}" x2="${x0 + 10 * s}" y2="${y0 + i * s}"/>`).join('');
  return `
  <g class="d"><rect x="${x0}" y="${y0}" width="${10 * s}" height="${10 * s}" fill="rgba(224,140,255,.08)" stroke="var(--ink)" stroke-width="4"/>
    <path d="M${x0} ${y0} L${x0 + 80} ${y0 - 70} H${x0 + 10 * s + 80} V${y0 + 10 * s - 70} L${x0 + 10 * s} ${y0 + 10 * s} M${x0 + 10 * s} ${y0} L${x0 + 10 * s + 80} ${y0 - 70}" fill="none" stroke="var(--ink)" stroke-width="4"/></g>
  <text class="f" x="${x0 + 5 * s}" y="${y0 + 10 * s + 40}" text-anchor="middle" font-size="26" font-weight="700">1 m</text>
  <g id="row" class="later f"><rect x="${x0}" y="${y0 + 9 * s}" width="${10 * s}" height="${s}" fill="rgba(224,140,255,.55)"/></g>
  <text id="rowl" class="later f" x="${x0 + 10 * s + 100}" y="${y0 + 9 * s + 24}" font-size="25" fill="${PURPLE}">10 litre cubes in a row</text>
  <g id="layer" class="later f"><rect x="${x0}" y="${y0}" width="${10 * s}" height="${10 * s}" fill="rgba(224,140,255,.3)"/><g stroke="rgba(255,255,255,.35)" stroke-width="1.5">${grid}</g></g>
  <text id="layerl" class="later f" x="${x0 + 10 * s + 100}" y="${y0 + 5 * s}" font-size="25" fill="${PURPLE}">10 × 10 = 100 in a layer</text>
  <text id="stackl" class="later f" x="${x0 + 10 * s + 100}" y="${y0 + 5 * s + 44}" font-size="25" fill="${PURPLE}">× 10 layers = 1000 L</text>
  <text class="f" x="${x0 + 5 * s + 40}" y="${y0 + 10 * s + 84}" text-anchor="middle" font-size="24" fill="var(--muted)">1 L = a 10 cm cube (a milk carton)</text>`;
})();

export default {
  label: 'Question 1',
  topic: 'Heat, work, ΔU and ΔH',
  scenes: [
    S('Question 1', 'wide',
      B('Question one. A reaction occurs in a bomb calorimeter with a heat capacity of 4.12 kilojoules per kelvin, resulting in an observed temperature increase of 18 degrees Celsius.',
        T('A reaction occurs in a {blue#q1|**bomb calorimeter**} with a heat capacity of {blue#q2|$4.12$ kJ K$^{-1}$}, resulting in an observed temperature increase of {blue#q3|$18\\ ^\\circ$C}. The identical reaction is then performed in an {grey#q4|**expandable container** under **constant pressure of 1 atm**}, releasing {orange#q5|$72.16$ kJ of heat} to the surroundings. Calculate the {purple#q6|**volume expansion**} in the cylinder.'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: 'bomb calorimeter' }), hl('q2', { at: '4.12' }), hl('q3', { at: '18 degrees' })),
      B('The identical reaction is then performed in an expandable container under constant pressure of one atmosphere, releasing 72.16 kilojoules of heat to the surroundings.',
        hl('q4', { at: 'expandable' }), hl('q5', { at: '72.16' })),
      B('Calculate the volume expansion in the cylinder.', hl('q6', { at: 'volume' })),
      B('So: one reaction, two containers, a heat clue from each, and they want a volume.',
        Box('rule', 'In one line', '1 reaction · 2 containers · a heat clue from each · want: a **volume**')),
    ),
    S('Picture it: same reaction, two containers', 'wide',
      B('On the left, the bomb calorimeter: a sealed, thick steel container standing in water. Its walls can’t move, so its volume can’t change. The reaction’s energy warms the water by 18 degrees.',
        Svg(900, 470, containers, { scale: 1.25 }), show('rise', { at: 'warms' }), show('risel', { at: 'warms' })),
      B('On the right, a cylinder with a sliding lid, called a piston. The air presses down on it at a steady one atmosphere. Here the reaction gives off 72.16 kilojoules of heat, and pushes the piston up.',
        show('cyl', { at: 'On the right' }), show('cyll', { at: 'On the right' }), show('cyll2', { at: 'piston' }), show('air', { at: 'air presses' }),
        show('airl', { at: 'air presses' }), show('heat2', { at: '72.16' }), show('heat2l', { at: '72.16' }), show('heat2l2', { at: '72.16' })),
      B('The new space under the piston is what they want: [[ΔV|delta V]]. V is volume, and delta, the little triangle, means “change in”: after minus before.',
        show('dv', { at: 'new space' }), show('dvl', { at: 'new space' })),
      B('Here’s a puzzle. It’s the same reaction in both. Do both containers give out the same heat? If not, which gives less, and where does the rest go? Pause and guess.',
        Box('warn', 'Puzzle', 'Same heat from both? If not, **which gives less**, and **where does the rest go**?'), pause(5)),
    ),
    S('Where can a reaction’s energy go?', 'split',
      B('Chemicals store energy in their bonds and in the jiggling of their molecules. All of it together is called internal energy, U. [[ΔU|Delta U]] is how much it changes in the reaction, in kilojoules.',
        Svg(700, 310, ways, { to: 'R', scale: 1.15 }),
        List(['{blue|$U$ = **internal energy**}: all the energy stored in the chemicals (kJ)', '{blue|$\\Delta U$ = $U_{after} - U_{before}$}'])),
      B('Energy can leave the chemicals in only two ways. As heat, which warms things up. Or as work, which pushes something.',
        List(['{orange|**heat**}: warms things up (wavy arrow)', '{green|**work**}: pushes something (straight arrow)']),
        show('hw', { at: 'As heat' }), show('hwl', { at: 'As heat' }), show('hwl2', { at: 'As heat' }), show('ww', { at: 'as work' }),
        show('wwl', { at: 'as work' }), show('wwl2', { at: 'as work' })),
      B('So the total energy the chemicals lose equals the heat out plus the work out.',
        Box('rule', 'Energy budget', '{blue|total lost} = {orange|heat out} + {green|work out}')),
    ),
    S('The big idea', 'wide',
      B('Now the puzzle. In the bomb, nothing can move, so there’s no work: everything comes out as heat.',
        Svg(800, 290, bars(false), { scale: 1.6 }), show('tot1', { at: 'everything' }), show('totl1', { at: 'everything' })),
      B('In the cylinder, the gas has to shove the piston, and the air above it, out of the way. That costs energy, so less comes out as heat. Same reaction, so the same total.',
        show('wk1', { at: 'shove' }), show('wkl1', { at: 'shove' }), show('same1', { at: 'same total' })),
      B('That’s the whole idea. Bomb heat is everything. Cylinder heat is everything minus the pushing.',
        Box('idea', 'The big idea', '**Bomb heat = everything. Cylinder heat = everything − pushing.**')),
      B('Our plan: the total from the bomb, the heat from the cylinder, the difference is the work, and the work gives the volume.',
        T('**Plan:** ① bomb → {blue|total} ② cylinder → {orange|heat} ③ difference → {green|work} ④ work → {purple|volume}')),
    ),
    S('Step 1 of 4 · How much energy did the reaction lose in total?', 'split',
      B('Step one: the bomb. The water warmed by 18 degrees. To turn degrees into energy we need the heat capacity, C: the energy it takes to warm the whole calorimeter, steel and water, by one degree.',
        T('{blue|$C$ = **heat capacity**} = energy to warm the calorimeter by 1 degree: the **“price” of one degree**'), Svg(520, 470, ladders, { to: 'R', scale: 1.1 })),
      B('Here C is 4.12 kilojoules per kelvin. That’s what “K to the minus one” means. Think of it as a price: each degree costs 4.12 kilojoules.',
        M('C = \\blue{4.12\\ \\text{kJ K}^{-1}} = 4.12\\ \\text{kJ per kelvin}')),
      B('The rise is in Celsius, but a Celsius degree and a kelvin are the same size. The scales only start at different zeros. So a rise of 18 degrees Celsius is a rise of 18 kelvin.',
        M('\\Delta T = 18\\ ^\\circ\\text{C} = \\blue{18\\ \\text{K}}'), show('span18', { at: 'same size' }), show('span18l', { at: 'same size' })),
      B('Heat is written q. It’s C times the temperature change: 4.12 times 18. Pause and work it out.',
        M('q = C \\times \\Delta T = 4.12\\ \\tfrac{\\text{kJ}}{\\text{K}} \\times 18\\ \\text{K} = \\ ?', { id: 'qq' }), pause(5)),
      B('74.16 kilojoules. The kelvins cancel, leaving kilojoules.',
        M('q = 74.16\\ \\text{kJ}')),
      B('The water gained that energy, so the reaction lost it. We keep the books from the reaction’s side, like a bank account: energy out is negative. With no work in the bomb, that heat is all the energy lost. [[ΔU|Delta U]] is minus 74.16 kilojoules.',
        Box('idea', 'Result 1', 'books kept from the **reaction’s side**: energy out → minus. {blue|$\\Delta U = -74.16$ kJ}', { id: 'r1' }), hl('r1', { at: 'minus 74.16', hold: 4 })),
    ),
    S('Steps 2–3 · The cylinder’s heat, and the missing energy', 'wide',
      B('So the reaction loses 74.16 kilojoules in total. In the cylinder, only 72.16 came out as heat.',
        Svg(800, 290, bars(true), { scale: 1.25 }), show('tot2', { at: 'in total' }), show('totl2', { at: 'in total' })),
      B('Heat given out at constant pressure has its own name: the enthalpy change, [[ΔH|delta H]]. Think of it as the heat a reaction gives out when it’s open to the air, like a beaker on a bench. Released, so negative: [[ΔH|delta H]] is minus 72.16 kilojoules.',
        T('{orange|$\\Delta H$ = **enthalpy change** = heat at constant pressure} = {orange|$-72.16$ kJ}')),
      B('Compare the bars: 2.00 kilojoules are missing. That’s the work of pushing the piston.',
        show('wk2', { at: 'missing' }), show('wkl2', { at: 'missing' }), show('same2', { at: 'Compare' })),
      B('In plain amounts: heat out equals total out minus work. 72.16 equals 74.16 minus 2.00.',
        M('\\orange{\\text{heat out}} = \\blue{\\text{total out}} - \\green{\\text{work}} \\qquad \\orange{72.16} = \\blue{74.16} - \\green{2.00}')),
      B('Now give the released energies their minus signs. Minus 72.16 equals minus 74.16 plus 2.00. Look: the work became a plus.',
        M('\\orange{-72.16} = \\blue{-74.16} + \\green{2.00}', { id: 'signed' }), hl('signed', { at: 'plus 2.00' })),
      B('In symbols: [[ΔH|delta H]] equals [[ΔU|delta U]] plus the work. You’ve just built the key equation of this topic, and the work is plus 2.00 kilojoules.',
        M('\\orange{\\Delta H} = \\blue{\\Delta U} + \\green{\\text{work}} \\qquad \\green{\\text{work} = +2.00\\ \\text{kJ}}', { id: 'key' }), hl('key', { at: 'key equation', hold: 4 })),
    ),
    S('Why the work is P × ΔV', 'split',
      B('Textbooks write this work as P times [[ΔV|delta V]]. Here’s why.',
        M('\\green{\\text{work}} = P \\times \\Delta V\\ ?'), Svg(560, 440, piston, { to: 'R', scale: 1.15 })),
      B('P is pressure: a force spread over an area. Its unit, the pascal, means one newton pushing on every square metre. One atmosphere is 101 thousand 325 pascals, about the weight of ten tonnes on each square metre.',
        List(['{grey|$P$ = **pressure** = force ÷ area}', '1 Pa = 1 N on each m²', '{grey|1 atm = 101 325 Pa} ≈ 10 tonnes on each m²']),
        show('pa', { at: 'pressure' }), show('pal', { at: 'pressure' })),
      B('So the air pushes on the piston with a force of pressure times area. Lifting the piston a distance d takes work: force times distance. That’s P times A times d.',
        M('\\text{force} = P \\times A'), M('\\green{\\text{work}} = \\text{force} \\times d = P \\times A \\times d'),
        show('area', { at: 'times area' }), show('dist', { at: 'distance d' }), show('distl', { at: 'distance d' })),
      B('But area times distance is just the volume the piston swept out: [[ΔV|delta V]]. So the work is P [[ΔV|delta V]].',
        Box('idea', 'Work of pushing', '$A \\times d = \\purple{\\Delta V}$, so {green|work $= P\\,\\Delta V$}'), show('lift', { at: 'swept' }), show('sweptl', { at: 'swept' })),
      B('So the textbook equation, [[ΔH|delta H]] equals [[ΔU|delta U]] plus P [[ΔV|delta V]], says: the heat you see at constant pressure is the total energy change, plus the energy spent pushing back the air.',
        M('\\underbrace{\\orange{\\Delta H}}_{\\text{heat at const. }P} = \\underbrace{\\blue{\\Delta U}}_{\\text{total change}} + \\underbrace{\\green{P\\Delta V}}_{\\text{pushing the air}}')),
    ),
    S('Step 4 of 4 · From work to volume', 'wide',
      B('We know the work, P [[ΔV|delta V]], is 2.00 kilojoules, and P is one atmosphere. So [[ΔV|delta V]] is the work divided by the pressure.',
        M('\\green{P\\Delta V = 2.00\\ \\text{kJ}} \\qquad \\grey{P = 1\\ \\text{atm} = 101\\,325\\ \\text{Pa}} \\qquad \\Rightarrow\\quad \\purple{\\Delta V} = \\green{P\\Delta V} \\div \\grey{P}')),
      B('Pascals go with joules, so use 2000 joules. And joules divided by pascals is a volume: a joule is a newton times a metre, a pascal is a newton per square metre, the newtons cancel, and cubic metres are left.',
        M('2.00\\ \\text{kJ} = 2000\\ \\text{J} \\qquad \\frac{\\text{J}}{\\text{Pa}} = \\frac{\\cancel{\\text{N}}\\cdot\\text{m}}{\\cancel{\\text{N}}/\\text{m}^2} = \\text{m}^3')),
      B('First, estimate. Pushing back the air by one litre costs about 100 joules. We have 2000 joules. Pause: about how many litres?',
        Box('rule', 'Rule of thumb', 'pushing back **1 L** of air at 1 atm costs **≈ 100 J**. So 2000 J → ≈ ? L'), pause(5)),
      B('About 20. Exactly: 2000 divided by 101 thousand 325 is 0.01974 cubic metres.',
        M('\\purple{\\Delta V} = \\frac{2000\\ \\text{J}}{101\\,325\\ \\text{Pa}} = \\purple{0.01974\\ \\text{m}^3} \\qquad (\\text{estimate} \\approx 20\\ \\text{L})')),
    ),
    S('Step 4 of 4 · Cubic metres to litres', 'split',
      B('We have [[ΔV|delta V]] in cubic metres, 0.01974, and the options are in litres. A cubic metre is a box one metre on each side. A litre is a box ten centimetres on each side, about a milk carton.',
        M('\\purple{\\Delta V = 0.01974\\ \\text{m}^3} \\rightarrow\\ ?\\ \\text{L}'), Svg(760, 520, cube, { to: 'R', scale: 1.05 })),
      B('Ten litre cubes fit along each edge. So ten times ten times ten: one cubic metre is a thousand litres.',
        M('1\\ \\text{m}^3 = 10 \\times 10 \\times 10 = 1000\\ \\text{L}'),
        show('row', { at: 'Ten litre' }), show('rowl', { at: 'Ten litre' }), show('layer', { at: 'ten times ten' }), show('layerl', { at: 'ten times ten' }),
        show('stackl', { at: 'thousand litres' })),
      B('0.01974 times a thousand is 19.74 litres, right next to our estimate of 20.',
        Box('answer', 'Result', '{purple|$\\Delta V = 0.01974 \\times 1000 = 19.74$ L} ✓ close to 20', { id: 'res' }), hl('res', { at: '19.74', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('19.74 litres: option E.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-E', { at: 'option E' }), strike('c-A', { at: 'option E' }), strike('c-B', { at: 'option E' }),
        strike('c-C', { at: 'option E' }), strike('c-D', { at: 'option E' })),
      B('Check it. The work is positive, so the gas pushed outward and the volume grew, as “expansion” says. The cylinder gave out less heat than the bomb, as it must when energy goes into pushing. And 20 litres is about one water-cooler bottle of gas. Believable.',
        List(['^^✓^^ work $> 0$ → volume grew → “expansion”', '^^✓^^ cylinder heat < bomb heat → some energy pushed', '^^✓^^ ≈ 20 L ≈ one water-cooler bottle'], { to: 'R' })),
      B('Subtract the wrong way round and you get minus 2 kilojoules: a shrinking volume. The word “expansion” catches that slip.',
        Box('warn', 'Trap', '$\\Delta U - \\Delta H = -2.00$ kJ → shrinking ≠ “expansion”', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? The same reaction in two settings: one sealed and rigid, a bomb, at constant volume. One at constant pressure, under a piston or open to the air. And they ask for work, volume, [[ΔH|delta H]] or [[ΔU|delta U]].',
        Box('rule', 'Clues', 'same reaction, two settings · **bomb / sealed / rigid** = constant V · **piston / open / 1 atm** = constant P · asks for work, ΔV, ΔH or ΔU')),
      B('The recipe never changes. The bomb’s heat, C times [[ΔT|delta T]], gives [[ΔU|delta U]]. The constant pressure heat is [[ΔH|delta H]]. [[ΔH|Delta H]] minus [[ΔU|delta U]] is the pushing work, P [[ΔV|delta V]]. Divide by the pressure in pascals, using joules, and turn cubic metres into litres.',
        Table([['', 'Recipe'], ['1', '{blue|bomb: $q = C\\,\\Delta T$ → $\\Delta U$ (reaction’s sign)}'], ['2', '{orange|constant P: heat → $\\Delta H$}'],
          ['3', '{green|$\\Delta H - \\Delta U = P\\Delta V$ (pushing work)}'], ['4', '{purple|$\\Delta V = P\\Delta V \\div P$}: kJ → J, atm → Pa, m³ × 1000 → L']])),
      B('And if the cylinder gives out more heat than the bomb, the work is negative: the air pushed the piston in, and the volume shrank.',
        T('Variant: cylinder heat **>** bomb heat → $P\\Delta V < 0$ → volume **shrinks**')),
    ),
    S('Your turn', 'wide',
      B('Your turn. A bomb calorimeter with heat capacity 3.00 kilojoules per kelvin warms by 15 degrees Celsius. The same reaction at one atmosphere releases 44.00 kilojoules of heat. Find the volume change. Pause and solve it.',
        T('Bomb: {blue|$C = 3.00$ kJ K$^{-1}$}, warms by {blue|$15\\ ^\\circ$C}. Same reaction at {grey|1 atm} releases {orange|$44.00$ kJ} of heat. **Find $\\Delta V$.**'),
        T('Recipe: ① $C\\Delta T$ → $\\Delta U$ ② heat → $\\Delta H$ ③ $\\Delta H - \\Delta U = P\\Delta V$ ④ ÷ Pa, × 1000'), pause(9)),
      B('[[ΔU|Delta U]] is minus 45.00 kilojoules. [[ΔH|Delta H]] is minus 44.00. So P [[ΔV|delta V]] is plus 1.00 kilojoule, which is 1000 joules. Divided by 101 thousand 325 pascals: 0.00987 cubic metres, or 9.87 litres. About 10, just as the rule of thumb says.',
        M('\\blue{\\Delta U = -(3.00 \\times 15) = -45.00\\ \\text{kJ}} \\qquad \\orange{\\Delta H = -44.00\\ \\text{kJ}}'),
        M('\\green{P\\Delta V = -44.00 - (-45.00) = +1.00\\ \\text{kJ} = 1000\\ \\text{J}}'),
        M('\\purple{\\Delta V = 1000 \\div 101\\,325 = 0.00987\\ \\text{m}^3 = 9.87\\ \\text{L}} \\ ✓ \\approx 10')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself, out loud. What does the bomb measure, and why? Why does the cylinder give out less heat? How do you turn the work into litres? Pause.',
        List(['**1.** What does the bomb measure, and why?', '**2.** Why does the cylinder give out less heat?', '**3.** How do you turn the work into litres?']), pause(7)),
      B('The bomb can’t expand, so there’s no work: its heat is the total, [[ΔU|delta U]]. The cylinder spends some energy pushing back the air, so its heat, [[ΔH|delta H]], is smaller. The difference is the work: divide by the pressure in pascals, then times a thousand for litres.',
        List(['{blue|**1.** no work → heat $= \\Delta U$}', '{orange|**2.** some energy pushes → heat ($\\Delta H$) smaller}', '{purple|**3.** $P\\Delta V$ ÷ Pa → m³ → × 1000 → L}'])),
      B('In one line: bomb heat is everything. Cylinder heat is everything minus the pushing. And the pushing divided by the pressure is the volume.',
        Box('idea', 'In one line', '**Bomb heat = {blue|everything}. Cylinder heat = everything − {green|pushing}. Pushing ÷ pressure = {purple|volume}.**')),
    ),
  ],
};
