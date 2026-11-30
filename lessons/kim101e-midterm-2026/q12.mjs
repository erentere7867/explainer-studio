import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = wavelength λ, orange = mass m, green = speed v, grey = Planck's constant h.
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)', GREEN = 'var(--q-green)';
const OPTS = ['$1.16 \\times 10^6$ m/s', '$0.88 \\times 10^6$ m/s', '$1.56 \\times 10^6$ m/s', '$0.34 \\times 10^6$ m/s', '$0.62 \\times 10^6$ m/s'];

const wave = (() => {
  const pts = Array.from({ length: 241 }, (_, i) => `${20 + i * 3},${140 - 55 * Math.sin((i / 80) * 2 * Math.PI)}`).join(' ');
  return `
  <polyline class="d" points="${pts}" fill="none" stroke="${BLUE}" stroke-width="5"/>
  <g class="f"><circle cx="20" cy="140" r="20" fill="var(--yellow)"/><text x="20" y="149" text-anchor="middle" font-size="24" font-weight="800" fill="#0d1322">e⁻</text></g>
  <g id="lam" class="later d"><path d="M80 44 H320" stroke="var(--yellow)" stroke-width="4"/><path d="M80 32 V56 M320 32 V56" stroke="var(--yellow)" stroke-width="4"/></g>
  <text id="laml" class="later f" x="200" y="26" text-anchor="middle" font-size="30" font-weight="800" fill="var(--yellow)">λ: crest to crest</text>
  <g class="d"><path d="M560 262 H720 M704 250 L722 262 L704 274" fill="none" stroke="${GREEN}" stroke-width="5"/></g>
  <text class="f" x="560" y="248" font-size="24" fill="${GREEN}">moving with speed v</text>`;
})();

export default {
  label: 'Question 12',
  topic: 'Matter waves: the de Broglie wavelength of an electron',
  scenes: [
    S('Question 12', 'wide',
      B('Question twelve. Calculate the speed of an electron with a de Broglie wavelength of 628 picometres. The mass of an electron is 9.11 times ten to the minus thirty one kilograms.',
        T('Calculate the {green#q1|**speed**} of an electron with a **de Broglie wavelength** of {blue#q2|$628$ pm}. (mass of electron is {orange#q3|$9.11 \\times 10^{-31}$ kg})'),
        Opts(OPTS, { id: 'o', cols: 3 }), hl('q2', { at: '628' }), hl('q3', { at: '9.11' }), hl('q1', { at: 'speed' })),
      B('So: an electron behaves like a wave with a known wavelength, and they want how fast it moves.',
        Box('rule', 'In one line', 'an electron as a **wave** of known {blue|wavelength} · want: its {green|speed}')),
    ),
    S('Picture it: particles that are also waves', 'wide',
      B('In 1924, Louis de Broglie suggested something strange: every moving particle also behaves like a wave. Experiments later proved it: beams of electrons spread out and interfere, exactly like waves.',
        Svg(760, 290, wave, { scale: 1.6 })),
      B('The wavelength, written with the Greek letter lambda, is the distance from one crest of the wave to the next. Here it is 628 picometres. A picometre is a trillionth of a metre, about the size of an atom.',
        show('lam', { at: 'wavelength' }), show('laml', { at: 'wavelength' }), T('{blue|$\\lambda$ = wavelength}: crest to crest. $1\\ \\text{pm} = 10^{-12}$ m, atom-sized')),
      B('A puzzle. If every moving thing is a wave, a thrown baseball is a wave too. So why do we never notice baseballs spreading out like waves? Pause and think.',
        Box('warn', 'Puzzle', 'a baseball is a wave too. Why don’t we ever notice?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('The answer is in de Broglie’s formula. The wavelength is Planck’s constant divided by the momentum, and momentum is mass times speed.',
        M('\\blue{\\lambda} = \\frac{\\grey{h}}{\\orange{m}\\,\\green{v}}', { id: 'db' })),
      B('Heavier or faster means a shorter wavelength. Planck’s constant is incredibly small, so for a baseball, a hundred and forty five grams thrown at 40 metres per second, the wavelength is about ten to the minus thirty four metres: far too small ever to notice. An electron is so light that its wavelength becomes atom-sized.',
        Table([['Object', 'mass', 'wavelength'], ['baseball (40 m/s)', '0.145 kg', '≈ $10^{-34}$ m: invisible'], ['electron', '$9.11 \\times 10^{-31}$ kg', '≈ $10^{-10}$ m: atom-sized']])),
      B('So the big idea: wavelength and speed are tied together by the mass. Know one, and you get the other.',
        Box('idea', 'The big idea', '**$\\lambda = h/(mv)$: know the {blue|wavelength} and the {orange|mass}, and the {green|speed} follows.**')),
      B('The plan: one, put everything in SI units. Two, rearrange for v. Three, calculate, handling the powers of ten separately. Four, sense check.',
        T('**Plan:** ① SI units ② rearrange for {green|$v$} ③ calculate (powers of ten apart) ④ sense check')),
    ),
    S('Step 1 of 4 · SI units', 'wide',
      B('Planck’s constant is 6.626 times ten to the minus thirty four joule seconds. A joule is a kilogram metre squared per second squared, so a joule second is a kilogram metre squared per second.',
        M('\\grey{h} = 6.626 \\times 10^{-34}\\ \\text{J s}, \\qquad \\text{J s} = \\text{kg m}^2\\,\\text{s}^{-1}')),
      B('So the mass must be in kilograms, which it already is, and the wavelength in metres. Convert 628 picometres to metres. Pause.',
        M('628\\ \\text{pm} = \\ ?\\ \\text{m}'), pause(4)),
      B('628 times ten to the minus twelve, which is 6.28 times ten to the minus ten metres.',
        M('\\blue{\\lambda} = 628 \\times 10^{-12}\\ \\text{m} = \\blue{6.28 \\times 10^{-10}\\ \\text{m}}')),
    ),
    S('Steps 2–3 of 4 · Rearrange and calculate', 'wide',
      B('Rearrange lambda equals h over m v for v. Pause and try.',
        M('\\blue{\\lambda} = \\frac{h}{m\\,\\green{v}} \\quad\\Rightarrow\\quad \\green{v} = \\ ?'), pause(4)),
      B('Swap lambda and v: v equals h over m lambda. And the units work out: kilogram metre squared per second, over kilograms times metres, leaves metres per second.',
        M('\\green{v} = \\frac{h}{m\\,\\blue{\\lambda}} \\qquad \\frac{\\cancel{\\text{kg}}\\,\\text{m}^{\\cancel{2}}\\,\\text{s}^{-1}}{\\cancel{\\text{kg}}\\cdot\\cancel{\\text{m}}} = \\text{m/s}')),
      B('Now the numbers. Handle the ordinary numbers and the powers of ten separately. The numbers: 6.626 divided by 9.11 times 6.28, which is 0.1158.',
        M('\\frac{6.626}{9.11 \\times 6.28} = \\frac{6.626}{57.21} = 0.1158')),
      B('The powers: ten to the minus thirty four, over ten to the minus thirty one times ten to the minus ten. Below, the exponents add to minus forty one. Minus thirty four minus minus forty one is plus seven.',
        M('\\frac{10^{-34}}{10^{-31} \\times 10^{-10}} = \\frac{10^{-34}}{10^{-41}} = 10^{7}')),
      B('Together: 0.1158 times ten to the seven, which is 1.16 times ten to the six metres per second.',
        Box('answer', 'Result', '{green|$v = 0.1158 \\times 10^{7} = 1.16 \\times 10^{6}$ m/s}', { id: 'r' }), hl('r', { at: '1.16', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('1.16 times ten to the six metres per second: option A.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-A', { at: 'option A' }), strike('c-B', { at: 'option A' }), strike('c-C', { at: 'option A' }),
        strike('c-D', { at: 'option A' }), strike('c-E', { at: 'option A' })),
      B('Sense check: over a thousand kilometres every second, yet still less than half a percent of the speed of light. A reasonable speed for an electron.',
        List(['^^✓^^ ≈ 1000 km every second', '^^✓^^ still < 0.5 % of light speed ($3 \\times 10^8$ m/s)'], { to: 'R' })),
      B('The trap: forgetting to turn picometres into metres. That makes the answer a trillion times too big.',
        Box('warn', 'Trap', 'skipping pm → m: answer off by $10^{12}$', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A particle with a wavelength, “de Broglie” or “matter wave”, together with a mass and a speed or momentum.',
        Box('rule', 'Clues', '“de Broglie” · a **particle** with a **wavelength** · a mass and a speed (or momentum)')),
      B('The recipe: convert to kilograms, metres and seconds. Rearrange lambda equals h over m v for the unknown. Calculate the numbers and the powers of ten separately, then sense check.',
        Table([['', 'Recipe'], ['1', 'SI units: pm or nm → m, g → kg'], ['2', '$\\lambda = h/(mv)$, rearranged for the unknown'], ['3', 'numbers and powers of ten separately'], ['4', 'sense check: below light speed']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. An electron has a de Broglie wavelength of 1.00 nanometre. How fast is it moving? A nanometre is ten to the minus nine metres. Pause and solve it.',
        T('An electron has $\\lambda = 1.00$ nm $= 1.00 \\times 10^{-9}$ m. **Find $v$.**'), pause(9)),
      B('v equals 6.626 times ten to the minus thirty four, over 9.11 times ten to the minus thirty one times ten to the minus nine. That’s 7.27 times ten to the five metres per second: a bit slower, because its wavelength is longer.',
        M('v = \\frac{6.626 \\times 10^{-34}}{9.11 \\times 10^{-31} \\times 1.00 \\times 10^{-9}} = \\mathbf{7.27 \\times 10^{5}\\ m/s}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What is the de Broglie formula? Why don’t we notice a baseball’s wave? And what must you do with picometres? Pause.',
        List(['**1.** The de Broglie formula?', '**2.** Why no baseball waves?', '**3.** Picometres?']), pause(7)),
      B('Lambda equals h over m v. Its mass is so big that its wavelength is unimaginably small. And convert them to metres first.',
        List(['**1.** $\\lambda = h/(mv)$', '**2.** big mass → tiny wavelength', '**3.** convert to metres first'])),
      B('In one line: lambda equals h over m v, so a light, fast particle has a short but noticeable wave.',
        Box('idea', 'In one line', '**$\\lambda = h/(mv)$: wavelength and speed are tied together by the mass.**')),
    ),
  ],
};
