import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = energy levels, purple = the photon (light), orange = energies, green = n.
const BLUE = 'var(--q-blue)', PURPLE = 'var(--q-purple)';
const OPTS = ['3', '7', '5', '6', '4'];

// Hydrogen levels at E_n = -R_H/n²: rungs crowd together towards the top.
const yOf = (n) => 470 - 420 * (1 - 1 / (n * n));
const ladder = `${[1, 2, 3, 4, 5, 6].map((n) => `<g class="f"><line x1="90" y1="${yOf(n)}" x2="430" y2="${yOf(n)}" stroke="${n === 2 || n === 5 ? 'var(--ink)' : BLUE}" stroke-width="${n === 2 || n === 5 ? 5 : 3}"/>
  <text x="20" y="${yOf(n) + 9}" font-size="25" font-weight="700" fill="${n === 2 || n === 5 ? 'var(--ink)' : BLUE}">n=${n}</text></g>`).join('')}
  <line class="f" x1="90" y1="50" x2="430" y2="50" stroke="var(--muted)" stroke-width="2" stroke-dasharray="8 6"/>
  <text class="f" x="440" y="58" font-size="22" fill="var(--muted)">E = 0: electron free</text>
  <text class="f" x="440" y="${yOf(1) + 8}" font-size="22" fill="var(--muted)">lowest energy</text>
  <g id="drop" class="later d"><path d="M250 ${yOf(5) + 6} V${yOf(2) - 6} M236 ${yOf(2) - 22} L250 ${yOf(2) - 4} L264 ${yOf(2) - 22}" fill="none" stroke="var(--yellow)" stroke-width="6"/></g>
  <g id="photon" class="later d"><path d="M270 ${yOf(3) - 10} ${Array.from({ length: 12 }, (_, i) => `q 9 ${i % 2 ? 14 : -14} 18 0`).join(' ')}" fill="none" stroke="#8b7bff" stroke-width="5"/></g>
  <text id="photonl" class="later f" x="440" y="${yOf(3) - 2}" font-size="24" fill="#a99bff">photon, λ = 432 nm</text>`;

export default {
  label: 'Question 18',
  topic: 'The hydrogen atom: energy levels and emitted light',
  scenes: [
    S('Question 18', 'wide',
      B('Question eighteen. An electron in the hydrogen atom makes a transition from an energy state of principal quantum number n i to the n equals 2 state. If the emitted photon has a wavelength of 432 nanometres, what is the value of n i?',
        T('An electron in the hydrogen atom makes a transition from an energy state of principal quantum number {green#q1|$n_i$} to the {blue#q2|$n = 2$} state. If the emitted photon has a wavelength of {purple#q3|$432$ nm}, what is the value of $n_i$?'),
        Opts(OPTS, { id: 'o' }), hl('q2', { at: 'n equals 2' }), hl('q3', { at: '432' }), hl('q1', { at: 'value of' })),
      B('So: hydrogen’s electron drops down to level two and gives out light of a known colour, and they want which level it started from.',
        Box('rule', 'In one line', 'electron drops to {blue|level 2} and emits {purple|432 nm light} · want: the starting level {green|$n_i$}')),
    ),
    S('Picture it: an energy ladder', 'split',
      B('In the Bohr model, hydrogen’s electron can only sit on certain energy levels, like the rungs of a ladder, numbered n equals one, two, three and up. It can’t sit between rungs.',
        Svg(720, 500, ladder, { to: 'R', scale: 1.0 }), T('The electron sits only on **rungs**: {blue|levels} $n = 1, 2, 3, \\dots$')),
      B('The rungs get closer and closer together near the top. At the very top, energy zero, the electron is free of the atom. So all the levels have negative energy: the electron is bound.',
        T('Rungs crowd together near the top. Energies are **negative**: the electron is bound.')),
      B('When the electron drops from a higher rung to a lower one, the atom loses that energy difference as one particle of light, a photon. Here it drops to rung two and the light has a wavelength of 432 nanometres.',
        show('drop', { at: 'drops from' }), show('photon', { at: 'particle of light' }), show('photonl', { at: '432' })),
      B('A puzzle. A bigger drop releases more energy. Does more energy mean a longer wavelength, or a shorter one? Pause and guess.',
        Box('warn', 'Puzzle', 'bigger drop → more energy → **longer** or **shorter** wavelength?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Shorter. A photon’s energy is h c over lambda: the shorter the wavelength, the more energy. Violet light carries more energy than red.',
        M('E_{photon} = \\frac{hc}{\\purple{\\lambda}} \\qquad \\text{shorter } \\lambda \\Rightarrow \\text{more energy}')),
      B('And here’s the whole idea: the photon’s energy must exactly equal the gap between the two rungs. So the colour of the light tells us how big the drop was.',
        Box('idea', 'The big idea', '**Photon energy = the gap between the two rungs. The colour reveals the jump.**')),
      B('The plan: one, photon energy from the wavelength. Two, set it equal to the gap. Three, solve for n i. Four, round to a whole number.',
        T('**Plan:** ① $E = hc/\\lambda$ ② = the gap ③ solve for {green|$n_i$} ④ whole number')),
    ),
    S('The tool: the size of a gap', 'split',
      B('Each rung has energy minus R H over n squared, with R H equal to 2.179 times ten to the minus eighteen joules.',
        M('E_n = -\\frac{R_H}{n^2}, \\qquad R_H = 2.179 \\times 10^{-18}\\ \\text{J}')),
      B('The gap from rung n i down to rung n f is the difference: R H times one over n f squared, minus one over n i squared.',
        M('\\Delta E = R_H\\left(\\frac{1}{n_f^2} - \\frac{1}{n_i^2}\\right)', { id: 'gap' })),
      B('Here n f is two, so the first term is one quarter. Higher starting rungs make the second term smaller and the gap bigger, but the gap can never be more than R H over four.',
        Table([['$n_i$', 'gap ÷ $R_H$'], ['3', '$\\tfrac14 - \\tfrac19 = 0.139$'], ['4', '$\\tfrac14 - \\tfrac1{16} = 0.188$'], ['5', '$\\tfrac14 - \\tfrac1{25} = 0.210$'], ['6', '$\\tfrac14 - \\tfrac1{36} = 0.222$']], { to: 'R' })),
    ),
    S('Step 1 of 4 · The photon’s energy', 'wide',
      B('Convert the wavelength to metres: 432 nanometres is 432 times ten to the minus nine metres.',
        M('\\purple{\\lambda} = 432\\ \\text{nm} = 4.32 \\times 10^{-7}\\ \\text{m}')),
      B('h times c is 6.626 times ten to the minus thirty four, times 2.998 times ten to the eight: 1.986 times ten to the minus twenty five joule metres. Divide by the wavelength.',
        M('E = \\frac{(6.626 \\times 10^{-34})(2.998 \\times 10^{8})}{4.32 \\times 10^{-7}} = \\frac{1.986 \\times 10^{-25}}{4.32 \\times 10^{-7}}')),
      B('That’s 4.598 times ten to the minus nineteen joules.',
        Box('idea', 'Result 1', '$E_{photon} = 4.598 \\times 10^{-19}$ J', { id: 'r1' }), hl('r1', { at: '4.598' })),
    ),
    S('Steps 2–4 of 4 · Which rung did it start on?', 'wide',
      B('Set the photon energy equal to the gap and divide both sides by R H. One quarter minus one over n i squared equals 4.598 times ten to the minus nineteen over 2.179 times ten to the minus eighteen, which is 0.2110.',
        M('\\frac{1}{4} - \\frac{1}{n_i^2} = \\frac{4.598 \\times 10^{-19}}{2.179 \\times 10^{-18}} = 0.2110')),
      B('Now solve for n i. Pause and try.',
        M('\\frac{1}{n_i^2} = 0.25 - 0.2110 = \\ ? \\qquad n_i = \\ ?'), pause(6)),
      B('One over n i squared is 0.0390. Flip it: n i squared is 25.6, and the square root is about 5.06.',
        M('\\frac{1}{n_i^2} = 0.0390 \\;\\Rightarrow\\; n_i^2 = 25.6 \\;\\Rightarrow\\; n_i \\approx 5.06')),
      B('Rungs are whole numbers, so n i is five. Our table agrees: the gap for five is 0.210, right where we are.',
        Box('answer', 'Result', '{green|$n_i = 5$}: rungs are whole numbers', { id: 'r' }), hl('r', { at: 'n i is five', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('Five: option C.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-C', { at: 'option C' })),
      B('Sense check: hydrogen’s visible lines are well known. Three to two gives red light at 656 nanometres, four to two 486, five to two 434, and six to two 410. Our 432 matches five to two.',
        Table([['jump', 'wavelength'], ['3 → 2', '656 nm (red)'], ['4 → 2', '486 nm'], ['**5 → 2**', '**434 nm** ✓'], ['6 → 2', '410 nm'], ['7 → 2', '397 nm']], { to: 'R' }),
        strike('c-A', { at: 'Three to two' }), strike('c-E', { at: 'four to two' }), strike('c-D', { at: 'six to two' }), strike('c-B', { at: 'Our 432' })),
      B('The trap: n i squared came out as 25.6, not exactly 25. That’s just rounding of the data; the level has to be a whole number.',
        Box('warn', 'Trap', '$n_i \\approx 5.06$ is not a problem: **round** to the nearest whole level')),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A hydrogen electron jumping between levels, with a wavelength, frequency or energy of the light, and they ask for a level or the light.',
        Box('rule', 'Clues', 'hydrogen · “transition” between levels $n$ · a photon’s wavelength / frequency / energy')),
      B('The recipe: photon energy from h c over lambda. Set it equal to R H times one over n f squared minus one over n i squared. Solve and round to a whole number. Then check against the known lines.',
        Table([['', 'Recipe'], ['1', '$E = hc/\\lambda$ (λ in metres)'], ['2', '$E = R_H\\left(\\frac{1}{n_f^2} - \\frac{1}{n_i^2}\\right)$'], ['3', 'solve, round to a whole number'], ['4', 'check: bigger jump → shorter λ']])),
    ),
    S('Your turn', 'wide',
      B('Your turn, the other way round. What is the wavelength of the photon emitted when hydrogen’s electron drops from level three to level two? Pause and solve it.',
        T('Hydrogen, $n = 3 \\to 2$. **Find $\\lambda$.**'), pause(10)),
      B('The gap is R H times one quarter minus one ninth, which is 3.026 times ten to the minus nineteen joules. Lambda is h c over that: 656 nanometres. Red light, hydrogen’s famous red line.',
        M('\\Delta E = 2.179 \\times 10^{-18}\\left(\\tfrac14 - \\tfrac19\\right) = 3.026 \\times 10^{-19}\\ \\text{J} \\;\\Rightarrow\\; \\lambda = \\frac{1.986 \\times 10^{-25}}{3.026 \\times 10^{-19}} = \\mathbf{656\\ nm}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What does the photon’s energy equal? How are energy and wavelength linked? And why must the level be a whole number? Pause.',
        List(['**1.** The photon’s energy equals?', '**2.** Energy and wavelength?', '**3.** Why a whole number?']), pause(7)),
      B('The gap between the two rungs. E equals h c over lambda: shorter wavelength, more energy. And because the electron can only sit on rungs.',
        List(['**1.** the gap between the rungs', '{purple|**2.** $E = hc/\\lambda$}', '{green|**3.** only rungs, no in-between}'])),
      B('In one line: the photon’s energy is the gap between the rungs, so the colour reveals the jump.',
        Box('idea', 'In one line', '**Photon energy = the gap between the rungs. The colour reveals the jump.**')),
    ),
  ],
};
