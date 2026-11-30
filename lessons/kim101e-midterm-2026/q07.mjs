import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: green = the gas PH₃, blue = the pure Ca₃P₂, grey = conditions (P, V, T), purple = the percentage.
const GREEN = 'var(--q-green)', BLUE = 'var(--q-blue)', GREY = 'var(--q-grey)';
const OPTS = ['21.3 %', '85.7 %', '63.8 %', '42.5 %', '32.0 %'];

const setup = `
  <path class="d" d="M60 120 V330 Q60 350 80 350 H280 Q300 350 300 330 V120" fill="rgba(90,184,255,.06)" stroke="var(--ink)" stroke-width="5"/>
  <g class="f"><circle cx="110" cy="320" r="12" fill="${BLUE}"/><circle cx="150" cy="326" r="10" fill="var(--muted)"/><circle cx="185" cy="318" r="12" fill="${BLUE}"/>
    <circle cx="225" cy="326" r="10" fill="var(--muted)"/><circle cx="255" cy="320" r="12" fill="${BLUE}"/></g>
  <text class="f" x="180" y="390" text-anchor="middle" font-size="24"><tspan fill="${BLUE}">● Ca₃P₂</tspan>  <tspan fill="var(--muted)">● impurities</tspan></text>
  <text class="f" x="180" y="424" text-anchor="middle" font-size="24">sample: 3.04 g</text>
  <g id="water" class="later d"><path d="M180 30 V96 M168 82 L180 98 L192 82" fill="none" stroke="var(--q-blue)" stroke-width="5"/></g>
  <text id="waterl" class="later f" x="200" y="50" font-size="24" fill="var(--q-blue)">add water</text>
  <g id="bubbles" class="later f" fill="none" stroke="${GREEN}" stroke-width="3"><circle cx="120" cy="250" r="9"/><circle cx="190" cy="220" r="11"/><circle cx="250" cy="260" r="8"/><circle cx="160" cy="170" r="10"/></g>
  <g id="tube" class="later d"><path d="M300 150 H420 V110" fill="none" stroke="var(--ink)" stroke-width="5"/>
    <rect x="400" y="20" width="300" height="90" rx="14" fill="rgba(79,214,166,.14)" stroke="${GREEN}" stroke-width="5"/></g>
  <text id="gasl" class="later f" x="550" y="74" text-anchor="middle" font-size="27" font-weight="700" fill="${GREEN}">PH₃ gas: 701 mL</text>
  <text id="condl" class="later f" x="550" y="150" text-anchor="middle" font-size="24" fill="${GREY}">at 20 °C and 745 mmHg</text>`;

const barometer = `
  <path class="d" d="M120 40 V330" stroke="var(--ink)" stroke-width="4"/><path class="d" d="M170 40 V330" stroke="var(--ink)" stroke-width="4"/>
  <path class="d" d="M120 40 Q145 18 170 40" fill="none" stroke="var(--ink)" stroke-width="4"/>
  <rect class="f" x="122" y="80" width="46" height="300" fill="rgba(168,179,199,.55)"/>
  <path class="d" d="M40 330 H250 V400 H40 Z" fill="rgba(168,179,199,.4)" stroke="var(--ink)" stroke-width="4"/>
  <g class="d"><path d="M60 300 V340 M80 300 V340 M210 300 V340 M230 300 V340" stroke="${GREY}" stroke-width="4"/></g>
  <path class="f" d="M190 80 H230 M190 330 H230 M210 80 V330" stroke="var(--yellow)" stroke-width="3" fill="none"/>
  <text class="f" x="240" y="215" font-size="26" font-weight="700" fill="var(--yellow)">760 mm</text>
  <text class="f" x="145" y="440" text-anchor="middle" font-size="24">the air holds up 760 mm of mercury</text>`;

export default {
  label: 'Question 7',
  topic: 'Ideal gas law and stoichiometry: the purity of a sample',
  scenes: [
    S('Question 7', 'wide',
      B('Question seven. The reaction of 3.04 grams of impure calcium phosphide, Ca3P2, with water resulted in the formation of calcium hydroxide and 701 millilitres of phosphine gas, PH3, at 20 degrees Celsius and 745 millimetres of mercury. Under these conditions phosphine behaves as an ideal gas. Which option correctly states the mass percentage of calcium phosphide in the sample?',
        T('The reaction of {purple#q1|$3.04$ g of **impure** calcium phosphide} ($\\ce{Ca3P2}$) with water resulted in the formation of $\\ce{Ca(OH)2}$ and {green#q2|$701$ mL of $\\ce{PH3}$ gas} at {grey#q3|$20\\ ^\\circ$C and $745$ mmHg}. Under the given conditions, $\\ce{PH3}$ behaves as an **ideal gas**. Which option correctly states the {purple#q4|**mass percentage of $\\ce{Ca3P2}$**} in the sample?'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '3.04' }), hl('q2', { at: '701' }), hl('q3', { at: '20 degrees' }), hl('q4', { at: 'mass percentage' })),
      B('So: a dirty sample reacts with water and makes a gas. We measure the gas, and they want what percent of the sample was really calcium phosphide.',
        Box('rule', 'In one line', 'impure solid + water → {green|gas} · measure the gas · want: **% pure** {blue|Ca₃P₂} in the sample')),
    ),
    S('Picture it', 'wide',
      B('Here is the sample: 3.04 grams, but impure. Some of it is calcium phosphide, and some is other stuff that doesn’t react.',
        Svg(720, 450, setup, { scale: 1.2 })),
      B('We add water. Only the calcium phosphide reacts, making bubbles of phosphine gas. We collect the gas: 701 millilitres, at 20 degrees Celsius and 745 millimetres of mercury.',
        show('water', { at: 'add water' }), show('waterl', { at: 'add water' }), show('bubbles', { at: 'bubbles' }), show('tube', { at: 'collect' }),
        show('gasl', { at: '701' }), show('condl', { at: '20 degrees' })),
      B('A puzzle. We can’t pick the pure calcium phosphide out of the sample and weigh it. So how can measuring a gas tell us how much of it there was? Pause and think.',
        Box('warn', 'Puzzle', 'we can’t weigh the pure {blue|Ca₃P₂} directly. How can the {green|gas} tell us how much there was?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Only the pure calcium phosphide makes gas, and it makes a fixed amount of gas per molecule. So if we count the gas molecules, we can count the calcium phosphide molecules that made them. Like counting cookies from the number of chocolate chips, if every cookie has exactly two.',
        Box('idea', 'The big idea', '**Count the {green|gas} molecules → count the {blue|Ca₃P₂} that made them → weigh it on paper.**')),
      B('The plan: one, moles of gas from the gas law. Two, moles of calcium phosphide from the balanced equation. Three, its mass. Four, the percentage of the sample.',
        T('**Plan:** ① {green|mol PH₃} from $PV = nRT$ ② {blue|mol Ca₃P₂} from the equation ③ {blue|grams} ④ {purple|% of 3.04 g}')),
    ),
    S('The tool: the ideal gas law', 'split',
      B('A gas is a huge number of tiny molecules flying around and hitting the walls. Pressure is the push of all those hits. More molecules, a smaller space, or a higher temperature: more pushing.',
        T('Gas = molecules flying and hitting the walls. **Pressure** = the push of those hits.')),
      B('These are tied together by the ideal gas law: P V equals n R T. P is pressure, V is volume, n is the number of moles, T is the temperature in kelvin, and R is a constant.',
        M('\\grey{P}\\,\\grey{V} = \\green{n}\\,R\\,\\grey{T}'),
        Table([['Symbol', 'Meaning', 'Unit here'], ['$P$', 'pressure', 'atm'], ['$V$', 'volume', 'L'], ['$n$', 'amount of gas', 'mol'], ['$T$', 'temperature', 'K'],
          ['$R$', 'gas constant', '0.08206 L·atm/(mol·K)']], { to: 'R' })),
      B('The trick is units. R is 0.08206 litre atmospheres per mole kelvin, so P must be in atmospheres, V in litres and T in kelvin. Convert first, then calculate.',
        Box('warn', 'Units first', 'with $R = 0.08206$: **atm**, **L**, **K**. Convert before you calculate.')),
    ),
    S('The tool: converting the units', 'split',
      B('Pressure. Air pressure holds up a column of mercury 760 millimetres tall. That is one atmosphere. So 745 millimetres of mercury is 745 over 760: 0.9803 atmospheres.',
        Svg(340, 460, barometer, { to: 'R', scale: 1.1 }), M('\\grey{P} = \\frac{745}{760} = \\grey{0.9803\\ \\text{atm}}')),
      B('Volume: 701 millilitres is 0.701 litres.',
        M('\\grey{V} = 701\\ \\text{mL} = \\grey{0.701\\ \\text{L}}')),
      B('Temperature must be in kelvin, which starts at absolute zero, where molecules stop moving. Add 273 to the Celsius value. What is 20 degrees Celsius in kelvin? Pause.',
        M('\\grey{T} = 20 + 273 = \\ ?'), pause(4)),
      B('293 kelvin.',
        M('\\grey{T = 293\\ \\text{K}}')),
    ),
    S('Step 1 of 4 · Moles of gas', 'wide',
      B('Rearrange the gas law for n: n equals P V over R T.',
        M('\\green{n} = \\frac{\\grey{P}\\,\\grey{V}}{R\\,\\grey{T}}')),
      B('Put in the numbers: 0.9803 times 0.701, divided by 0.08206 times 293.',
        M('\\green{n_{\\ce{PH3}}} = \\frac{0.9803 \\times 0.701}{0.08206 \\times 293} = \\frac{0.6872}{24.04}')),
      B('That is 0.02858 moles of phosphine.',
        Box('idea', 'Result 1', '{green|$n_{\\ce{PH3}} = 0.02858$ mol}', { id: 'r1' }), hl('r1', { at: '0.02858' })),
    ),
    S('Step 2 of 4 · The balanced equation', 'wide',
      B('Now, how much phosphine does each calcium phosphide make? Balance the equation. Calcium phosphide plus water gives calcium hydroxide and phosphine.',
        M('\\blue{\\ce{Ca3P2}} + \\ce{H2O} \\rightarrow \\ce{Ca(OH)2} + \\green{\\ce{PH3}}')),
      B('Three calciums on the left need three calcium hydroxides. Two phosphorus atoms need two phosphines.',
        M('\\blue{\\ce{Ca3P2}} + ?\\,\\ce{H2O} \\rightarrow 3\\,\\ce{Ca(OH)2} + 2\\,\\green{\\ce{PH3}}')),
      B('Hydrogen on the right: three times two, plus two times three, is twelve. That needs six waters, and then the six oxygens match too.',
        M('\\blue{\\ce{Ca3P2}} + 6\\,\\ce{H2O} \\rightarrow 3\\,\\ce{Ca(OH)2} + 2\\,\\green{\\ce{PH3}}', { id: 'eq' })),
      B('So one calcium phosphide makes two phosphines. How many moles of calcium phosphide made our 0.02858 moles of gas? Pause.',
        Box('rule', 'Ratio', '{blue|1 Ca₃P₂} → {green|2 PH₃}   so   $n_{\\ce{Ca3P2}} = \\ ?$'), hl('eq', { at: 'one calcium' }), pause(5)),
      B('Half as many: 0.01429 moles.',
        M('\\blue{n_{\\ce{Ca3P2}}} = \\tfrac{1}{2} \\times 0.02858 = \\blue{0.01429\\ \\text{mol}}')),
    ),
    S('Steps 3–4 of 4 · Grams, then percent', 'wide',
      B('So far: 0.01429 moles of pure calcium phosphide. Its molar mass is three calciums at 40.08 plus two phosphorus at 30.97: 182.18 grams per mole.',
        M('M_{\\ce{Ca3P2}} = 3(40.08) + 2(30.97) = 182.18\\ \\text{g/mol}')),
      B('Step three: mass equals moles times molar mass. 0.01429 times 182.18 is 2.603 grams of pure calcium phosphide.',
        M('\\blue{m} = 0.01429 \\times 182.18 = \\blue{2.603\\ \\text{g}}')),
      B('Step four: the sample weighed 3.04 grams. 2.603 over 3.04, times a hundred, is about 85.6 percent.',
        Box('answer', 'Result', '{purple|$\\dfrac{2.603}{3.04} \\times 100 \\approx 85.6\\,\\%$}', { id: 'res' }), hl('res', { at: '85.6', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('The closest option is B, 85.7 percent. The last digit just depends on how the constants are rounded.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-B', { at: 'option is B' }), strike('c-A', { at: 'option is B' }), strike('c-C', { at: 'option is B' }),
        strike('c-D', { at: 'option is B' }), strike('c-E', { at: 'option is B' })),
      B('Sense check: an impure sample must be less than a hundred percent, and here most of it is the real thing. Believable.',
        List(['^^✓^^ below 100 %, as an impure sample must be', '^^✓^^ 2.6 g of 3.04 g: most of the sample'], { to: 'R' })),
      B('The trap: forget the one to two ratio and you get 5.2 grams of calcium phosphide in a 3.04 gram sample. That’s 171 percent, which is impossible, so the sense check catches it.',
        Box('warn', 'Trap', 'skip the ratio → 5.2 g in a 3.04 g sample = **171 %**: impossible', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? An impure sample makes a gas, and they give the gas’s volume, temperature and pressure. They ask for the purity or the mass of the reacting substance.',
        Box('rule', 'Clues', '“impure” · a gas with **V, T, P** · “ideal gas” · asks for **% purity** or a mass')),
      B('The recipe: convert to atmospheres, litres and kelvin. Moles of gas from P V over R T. Moles of the solid from the balanced equation. Then grams, then percent.',
        Table([['', 'Recipe'], ['1', '{grey|convert: mmHg ÷ 760 → atm, mL → L, °C + 273 → K}'], ['2', '{green|$n_{gas} = PV/RT$}'], ['3', '{blue|balanced equation → mol of the solid → grams}'], ['4', '{purple|% = pure mass ÷ sample mass × 100}']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. A 2.50 gram impure sample of calcium phosphide gives 500 millilitres of phosphine at 25 degrees Celsius and 760 millimetres of mercury. What percent of the sample is calcium phosphide? Pause and solve it.',
        T('{purple|$2.50$ g} impure $\\ce{Ca3P2}$ gives {green|$500$ mL $\\ce{PH3}$} at {grey|$25\\ ^\\circ$C, $760$ mmHg}. **% $\\ce{Ca3P2}$?**'), pause(10)),
      B('One atmosphere, 0.500 litres, 298 kelvin: n is 0.500 over 0.08206 times 298, which is 0.02045 moles of gas. Half of that is 0.01022 moles of calcium phosphide, which weighs 1.862 grams. Over 2.50 grams: 74.5 percent.',
        M('\\green{n = \\tfrac{1 \\times 0.500}{0.08206 \\times 298} = 0.02045} \\Rightarrow \\blue{0.01022\\ \\text{mol} \\times 182.18 = 1.862\\ \\text{g}} \\Rightarrow \\purple{\\mathbf{74.5\\,\\%}}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. Which units does the gas law need? How do you get from moles of gas to moles of solid? And why must the answer be below a hundred percent? Pause.',
        List(['**1.** Units for $PV = nRT$ with $R = 0.08206$?', '**2.** Moles of gas → moles of solid: how?', '**3.** Why below 100 %?']), pause(7)),
      B('Atmospheres, litres and kelvin. The ratio from the balanced equation. And because the sample is impure: only part of it is the real thing.',
        List(['{grey|**1.** atm, L, K}', '{blue|**2.** the ratio in the balanced equation}', '{purple|**3.** impure: only part of it reacts}'])),
      B('In one line: count the gas, use the equation to count the solid that made it, and compare with the sample.',
        Box('idea', 'In one line', '**Count the {green|gas}, use the equation to count the {blue|solid} that made it, compare with the sample.**')),
    ),
  ],
};
