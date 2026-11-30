import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: orange = dichromate (the known solution), green = iron, blue = electrons, purple = the result (%).
const ORANGE = 'var(--q-orange)', GREEN = 'var(--q-green)', BLUE = 'var(--q-blue)';
const OPTS = ['26.58 %', '68.42 %', '53.23 %', '35.60 %', '71.20 %'];

const titration = `
  <rect class="d" x="200" y="10" width="44" height="300" rx="6" fill="rgba(255,138,76,.08)" stroke="var(--ink)" stroke-width="4"/>
  <rect class="f" x="204" y="70" width="36" height="236" fill="rgba(255,138,76,.6)"/>
  <g class="f" stroke="var(--muted)" stroke-width="2">${Array.from({ length: 9 }, (_, i) => `<line x1="200" y1="${40 + i * 30}" x2="218" y2="${40 + i * 30}"/>`).join('')}</g>
  <path class="d" d="M214 310 V350 H230 V310" fill="none" stroke="var(--ink)" stroke-width="4"/>
  <rect class="d" x="190" y="326" width="64" height="12" rx="4" fill="var(--muted)" stroke="var(--muted)"/>
  <circle class="f" cx="222" cy="372" r="7" fill="${ORANGE}"/>
  <path class="d" d="M180 400 L130 520 Q125 540 150 540 H294 Q319 540 314 520 L264 400 Z" fill="rgba(79,214,166,.16)" stroke="var(--ink)" stroke-width="4"/>
  <text class="f" x="270" y="56" font-size="25" fill="${ORANGE}">burette: K₂Cr₂O₇, known molarity</text>
  <text class="f" x="270" y="90" font-size="23" fill="var(--muted)">read how many mL were used</text>
  <text class="f" x="330" y="470" font-size="25" fill="${GREEN}">flask: Fe²⁺ from the dissolved ore</text>
  <text id="endp" class="later f" x="330" y="510" font-size="23" fill="var(--yellow)">stop when all Fe²⁺ has reacted</text>`;

export default {
  label: 'Question 5',
  topic: 'Redox titration: how much iron is in an ore?',
  scenes: [
    S('Question 5', 'wide',
      B('Question five. An iron ore sample weighing 0.6825 grams is dissolved in hydrochloric acid, and the iron is obtained as iron two plus. This solution is then titrated with 28.72 millilitres of 0.02525 molar potassium dichromate. What is the mass percent of iron in the ore sample?',
        T('An iron ore sample weighing {purple#q1|$0.6825$ g} is dissolved in $\\ce{HCl(aq)}$, and the iron is obtained as {green#q2|$\\ce{Fe^2+(aq)}$}. This solution is then titrated with {orange#q3|$28.72$ mL of $0.02525$ M $\\ce{K2Cr2O7}$}. What is the **mass percent of iron** in the ore sample?'),
        M('\\green{\\ce{Fe^2+}} + \\orange{\\ce{Cr2O7^2-}} \\rightarrow \\ce{Fe^3+} + \\ce{Cr^3+} \\qquad (\\text{unbalanced})'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '0.6825' }), hl('q2', { at: 'iron two plus' }), hl('q3', { at: '28.72' })),
      B('So: the iron in a rock is turned into iron ions, we measure how much dichromate reacts with them, and they want what percent of the rock is iron.',
        Box('rule', 'In one line', 'ore → {green|Fe²⁺} · react it with a measured amount of {orange|dichromate} · want: **% iron** in the ore')),
    ),
    S('Picture it: a titration', 'split',
      B('This is a titration. The flask holds the dissolved ore, with its iron two plus ions. The burette above holds potassium dichromate solution, whose concentration we know exactly.',
        Svg(640, 560, titration, { to: 'R', scale: 1.0 }), T('**Titration**: add a solution of **known** concentration until the unknown has just all reacted.')),
      B('We add dichromate drop by drop until all the iron two plus has reacted, then read how much we used: 28.72 millilitres.',
        show('endp', { at: 'until all' }), T('used: {orange|$28.72$ mL} of dichromate')),
      B('Concentration is given as molarity, capital M: moles per litre. 0.02525 molar means 0.02525 moles of dichromate in every litre.',
        Box('rule', 'Molarity', '$M = \\dfrac{\\text{moles}}{\\text{litres}}$ → so moles $n = M \\times V$ (V in **litres**)')),
      B('A puzzle. The equation they gave is unbalanced. So how many iron ions does one dichromate ion deal with? One? Two? Pause and guess.',
        Box('warn', 'Puzzle', 'one {orange|$\\ce{Cr2O7^2-}$} reacts with how many {green|$\\ce{Fe^2+}$}?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('This is a redox reaction: electrons jump from one species to the other. Iron gives electrons away, chromium takes them. Electrons can’t vanish, so every electron one side loses, the other side must gain.',
        Box('idea', 'The big idea', '**Electrons lost = electrons gained.** Count {blue|electrons} to find the ratio.')),
      B('Each iron two plus gives away just one electron to become iron three plus. Each dichromate takes six. So one dichromate needs six iron ions. Let’s see where that six comes from.',
        M('\\green{\\ce{Fe^2+} \\rightarrow \\ce{Fe^3+} + 1\\,e^-} \\qquad \\orange{\\ce{Cr2O7^2-}} + \\blue{6\\,e^-} \\rightarrow 2\\,\\ce{Cr^3+}')),
      B('The plan: one, moles of dichromate from molarity and volume. Two, times six for moles of iron. Three, grams of iron. Four, percent of the ore.',
        T('**Plan:** ① {orange|$n = M \\times V$} ② × 6 → {green|mol Fe} ③ × 55.85 → {green|g Fe} ④ ÷ ore × 100 → %')),
    ),
    S('The tool: oxidation numbers count electrons', 'split',
      B('Losing electrons is called oxidation. Gaining electrons is reduction. A handy memory aid: OIL RIG, oxidation is loss, reduction is gain.',
        Box('rule', 'OIL RIG', '**O**xidation **I**s **L**oss · **R**eduction **I**s **G**ain (of electrons)')),
      B('To see how many electrons chromium gains, we use oxidation numbers: the charge each atom would carry if all bonds were ionic. Oxygen counts as minus two, and the numbers must add up to the ion’s charge.',
        T('**Oxidation number**: the charge an atom would have if every bond were ionic. O = −2; the sum = the charge.')),
      B('In dichromate, two chromiums plus seven oxygens add up to minus two. What is chromium’s oxidation number? Pause and solve it.',
        M('2x + 7(-2) = -2 \\quad\\Rightarrow\\quad x = \\ ?'), pause(5)),
      B('Two x equals twelve, so chromium is plus six. It ends up as chromium three plus: each chromium gains three electrons, and there are two of them. Six electrons per dichromate.',
        M('x = +6 \\qquad \\ce{Cr}: +6 \\rightarrow +3 \\quad 2 \\times 3 = \\blue{6\\ e^-}')),
    ),
    S('The balanced equation', 'wide',
      B('If you balance it fully in acid, you get this. Seven waters balance the oxygens, fourteen H plus balance the hydrogens, and six electrons balance the charge.',
        M('\\orange{\\ce{Cr2O7^2-}} + 14\\,\\ce{H+} + \\blue{6\\,e^-} \\rightarrow 2\\,\\ce{Cr^3+} + 7\\,\\ce{H2O}')),
      B('Six iron ions supply those six electrons. Adding the two halves gives the balanced equation.',
        M('\\orange{\\ce{Cr2O7^2-}} + 14\\,\\ce{H+} + \\green{6\\,\\ce{Fe^2+}} \\rightarrow 2\\,\\ce{Cr^3+} + 6\\,\\ce{Fe^3+} + 7\\,\\ce{H2O}', { id: 'bal' })),
      B('All we need from it is the ratio: one dichromate to six iron.',
        Box('idea', 'Key ratio', '{orange|1 $\\ce{Cr2O7^2-}$} : {green|6 $\\ce{Fe^2+}$}'), hl('bal', { at: 'ratio' })),
    ),
    S('Steps 1–2 of 4 · Moles of dichromate, then of iron', 'wide',
      B('Step one. Moles equal molarity times volume, with the volume in litres. 28.72 millilitres is 0.02872 litres. Pause and multiply.',
        M('\\orange{n_{\\ce{Cr2O7^2-}}} = 0.02525\\ \\tfrac{\\text{mol}}{\\text{L}} \\times 0.02872\\ \\text{L} = \\ ?'), pause(5)),
      B('7.252 times ten to the minus four moles of dichromate.',
        M('\\orange{n_{\\ce{Cr2O7^2-}} = 7.252 \\times 10^{-4}\\ \\text{mol}}')),
      B('Step two. Each dichromate takes six iron ions, so multiply by six: 4.351 times ten to the minus three moles of iron.',
        M('\\green{n_{\\ce{Fe}}} = 6 \\times 7.252 \\times 10^{-4} = \\green{4.351 \\times 10^{-3}\\ \\text{mol}}', { id: 'nfe' }), hl('nfe', { at: 'multiply by six' })),
    ),
    S('Steps 3–4 of 4 · Grams of iron, then percent', 'wide',
      B('So far: 4.351 times ten to the minus three moles of iron.',
        M('\\green{n_{\\ce{Fe}} = 4.351 \\times 10^{-3}\\ \\text{mol}}')),
      B('Step three. Multiply by iron’s molar mass, 55.85 grams per mole: 0.2430 grams of iron.',
        M('\\green{m_{\\ce{Fe}}} = 4.351 \\times 10^{-3} \\times 55.85 = \\green{0.2430\\ \\text{g}}')),
      B('Step four. Percent means part over whole, times a hundred. 0.2430 grams of iron in a 0.6825 gram rock is 35.60 percent.',
        Box('answer', 'Result', '$\\%\\,\\ce{Fe} = \\dfrac{0.2430}{0.6825} \\times 100 = 35.60\\,\\%$', { id: 'res' }), hl('res', { at: '35.60', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('35.60 percent: option D.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-D', { at: 'option D' }), strike('c-A', { at: 'option D' }), strike('c-B', { at: 'option D' }),
        strike('c-C', { at: 'option D' }), strike('c-E', { at: 'option D' })),
      B('Sense check: 0.24 grams out of 0.68 is a bit over a third, so about 35 percent. And notice 71.20 is exactly double our answer, the kind of number a doubled ratio produces.',
        List(['^^✓^^ 0.24 g of 0.68 g ≈ a third ≈ 35 %', '~~!~~ 71.20 % = exactly 2 × our answer'], { to: 'R' })),
      B('The trap would be to use the unbalanced equation as if it were one to one. That gives about six percent, which is not even an option. Always balance the electrons first.',
        Box('warn', 'Trap', 'treating the unbalanced equation as 1 : 1 gives ≈ 6 % → **balance first**', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A titration with a known molarity and volume, a redox equation, often marked unbalanced, and a question about the amount or percent of something.',
        Box('rule', 'Clues', '“titrated with … mL of … M” · a redox equation (often “unbalanced”) · asks for moles, mass or **% of a sample**')),
      B('The recipe: moles of titrant from molarity times litres. The mole ratio from electrons lost equals electrons gained. Then moles of the unknown, its grams, and the percent.',
        Table([['', 'Recipe'], ['1', '{orange|$n = M \\times V$ (litres!)}'], ['2', 'ratio from **electrons lost = electrons gained**'], ['3', '{green|moles of unknown → grams}'], ['4', '% = part ÷ whole × 100']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. A 0.5000 gram ore sample is dissolved, and its iron two plus needs 20.00 millilitres of 0.02000 molar dichromate. What percent of the ore is iron? Pause and solve it.',
        T('{purple|$0.5000$ g} ore · its {green|$\\ce{Fe^2+}$} needs {orange|$20.00$ mL of $0.02000$ M $\\ce{Cr2O7^2-}$}. **% Fe?**'), pause(10)),
      B('Dichromate: 0.02000 times 0.02000 litres is 4.000 times ten to the minus four moles. Times six: 2.400 times ten to the minus three moles of iron. Times 55.85: 0.1340 grams. Over 0.5000 grams, that’s 26.81 percent.',
        M('\\orange{4.000 \\times 10^{-4}} \\xrightarrow{\\times 6} \\green{2.400 \\times 10^{-3}\\ \\text{mol}} \\xrightarrow{\\times 55.85} \\green{0.1340\\ \\text{g}} \\xrightarrow{\\div 0.5000} \\mathbf{26.81\\,\\%}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. How do you get moles from a titration? Where does the one to six ratio come from? And how do you turn grams into a percent? Pause.',
        List(['**1.** Moles from a titration?', '**2.** Why 1 dichromate : 6 iron?', '**3.** Grams → percent?']), pause(7)),
      B('Molarity times volume in litres. Each dichromate gains six electrons and each iron gives one. And part over whole, times a hundred.',
        List(['{orange|**1.** $n = M \\times V$ (in litres)}', '{blue|**2.** Cr₂O₇²⁻ gains 6 e⁻, each Fe²⁺ loses 1}', '**3.** part ÷ whole × 100'])),
      B('In one line: in a redox titration, electrons lost equal electrons gained, and that gives the ratio.',
        Box('idea', 'In one line', '**Electrons lost = electrons gained. That gives the ratio.**')),
    ),
  ],
};
