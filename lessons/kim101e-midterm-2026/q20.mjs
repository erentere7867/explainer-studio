import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: purple = photon energy, orange = work function (the exit fee), green = leftover kinetic energy.
const PURPLE = 'var(--q-purple)', ORANGE = 'var(--q-orange)', GREEN = 'var(--q-green)';
const OPTS = ['No electrons are emitted.', 'Electrons are emitted with zero kinetic energy.', 'The energy of light is insufficient for photoelectric effect.',
  'Emission occurs only if the surface is heated.', 'Electrons are emitted with nonzero kinetic energy.'];

const wavy = (x, y, len, c) => `<path d="M${x} ${y} ${Array.from({ length: Math.round(len / 18) }, (_, i) => `q 9 ${i % 2 ? 12 : -12} 18 0`).join(' ')}" fill="none" stroke="${c}" stroke-width="5"/>`;
const plate = `
  <rect class="d" x="380" y="40" width="40" height="320" fill="#8a94a8" stroke="var(--ink)" stroke-width="3"/>
  <text class="f" x="400" y="392" text-anchor="middle" font-size="25">metal</text>
  <g class="f"><circle cx="400" cy="120" r="9" fill="var(--yellow)"/><circle cx="400" cy="200" r="9" fill="var(--yellow)"/><circle cx="400" cy="280" r="9" fill="var(--yellow)"/></g>
  <g id="light" class="later d">${wavy(40, 120, 330, PURPLE)}${wavy(40, 200, 330, PURPLE)}${wavy(40, 280, 330, PURPLE)}</g>
  <text id="lightl" class="later f" x="40" y="80" font-size="25" fill="${PURPLE}">light: a stream of photons</text>
  <g id="out" class="later d"><path d="M430 120 L560 70" stroke="${GREEN}" stroke-width="4" stroke-dasharray="8 6"/><path d="M430 200 L580 200" stroke="${GREEN}" stroke-width="4" stroke-dasharray="8 6"/><path d="M430 280 L560 330" stroke="${GREEN}" stroke-width="4" stroke-dasharray="8 6"/>
    <circle cx="560" cy="70" r="9" fill="var(--yellow)"/><circle cx="580" cy="200" r="9" fill="var(--yellow)"/><circle cx="560" cy="330" r="9" fill="var(--yellow)"/></g>
  <text id="outl" class="later f" x="600" y="206" font-size="25" fill="${GREEN}">electrons fly out</text>`;

// Energy bars at 1 px per 1e-21 J: photon at 300 nm (662), exit fee from the 400 nm threshold (497), leftover (166).
const bars = `
  <text class="f" x="0" y="74" font-size="26" font-weight="700" fill="${PURPLE}">photon (300 nm)</text>
  <rect class="d" x="240" y="44" width="662" height="46" rx="8" fill="${PURPLE}" stroke="${PURPLE}"/>
  <text class="f" x="571" y="76" text-anchor="middle" font-size="24" font-weight="800" fill="#0d1322">6.62 × 10⁻¹⁹ J</text>
  <text class="f" x="0" y="164" font-size="26" font-weight="700" fill="${ORANGE}">exit fee Φ</text>
  <rect class="d" x="240" y="134" width="497" height="46" rx="8" fill="${ORANGE}" stroke="${ORANGE}"/>
  <text class="f" x="488" y="166" text-anchor="middle" font-size="24" font-weight="800" fill="#0d1322">4.97 × 10⁻¹⁹ J (400 nm)</text>
  <g id="left" class="later d"><rect x="737" y="134" width="165" height="46" rx="8" fill="${GREEN}" stroke="${GREEN}"/></g>
  <text id="leftl" class="later f" x="820" y="220" text-anchor="middle" font-size="24" font-weight="800" fill="${GREEN}">left over: 1.66 × 10⁻¹⁹ J</text>`;

export default {
  label: 'Question 20',
  topic: 'The photoelectric effect',
  scenes: [
    S('Question 20', 'wide',
      B('Question twenty. A metal surface is illuminated with light of wavelength 300 nanometres. The threshold wavelength of the metal is 400 nanometres. Using this information, which of the following statements is correct?',
        T('A metal surface is illuminated with light of wavelength {purple#q1|$300$ nm}. The {orange#q2|threshold wavelength of the metal is $400$ nm}. Using this information, which of the following statements is correct?'),
        Opts(OPTS, { id: 'o', cols: 1 }), hl('q1', { at: '300' }), hl('q2', { at: 'threshold' })),
      B('So: light shines on a metal, and they want to know what happens to the metal’s electrons.',
        Box('rule', 'In one line', 'light ({purple|300 nm}) on a metal (threshold {orange|400 nm}) · want: what happens to its **electrons**')),
    ),
    S('Picture it: light knocking electrons out', 'split',
      B('A metal has electrons that are loosely held. If light shines on it, the light can knock some of them out. This is the photoelectric effect, the idea that won Einstein his Nobel prize.',
        Svg(760, 410, plate, { to: 'R', scale: 1.0 }), show('light', { at: 'If light' }), show('lightl', { at: 'If light' }), show('out', { at: 'knock' }), show('outl', { at: 'knock' }),
        T('**Photoelectric effect**: light knocks electrons out of a metal')),
      B('Einstein’s key insight: light arrives in packets called photons. Each photon hits one electron, one kick each, and its energy is h c over lambda.',
        M('E_{photon} = \\frac{hc}{\\purple{\\lambda}}')),
      B('The threshold wavelength is the longest wavelength that can still free an electron. Here, light of 400 nanometres has just enough energy, and nothing to spare.',
        T('{orange|**Threshold wavelength**} (400 nm): the longest wavelength that can **just** free an electron')),
      B('A puzzle. Light at 400 nanometres just barely frees electrons. What happens with 300 nanometre light? Pause and guess.',
        Box('warn', 'Puzzle', '400 nm just barely frees electrons. What does **300 nm** light do?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Think of it as an exit fee. An electron must pay a minimum energy to leave the metal, called the work function, phi. It’s exactly the energy of a threshold photon.',
        M('\\orange{\\Phi} = \\frac{hc}{\\orange{\\lambda_{threshold}}}')),
      B('If a photon brings more than the fee, the electron leaves, and the leftover energy becomes its kinetic energy, the energy of motion. Shorter wavelength means more energy, so more left over.',
        Box('idea', 'The big idea', '**{purple|photon energy} − {orange|exit fee} = {green|leftover kinetic energy}. Shorter λ → more energy.**'),
        M('\\green{KE} = \\purple{\\frac{hc}{\\lambda}} - \\orange{\\Phi}')),
      B('The plan: one, the photon’s energy. Two, the exit fee. Three, the leftover. Four, read the statements.',
        T('**Plan:** ① {purple|photon energy} ② {orange|exit fee} ③ {green|leftover} ④ judge each statement')),
    ),
    S('Steps 1–3 · Compare the energies', 'wide',
      B('h c is 1.986 times ten to the minus twenty five joule metres. The photon at 300 nanometres has 1.986 times ten to the minus twenty five over 300 times ten to the minus nine: 6.62 times ten to the minus nineteen joules.',
        M('\\purple{E} = \\frac{1.986 \\times 10^{-25}}{300 \\times 10^{-9}} = \\purple{6.62 \\times 10^{-19}\\ \\text{J}}')),
      B('The exit fee comes from the 400 nanometre threshold. Pause and work it out.',
        M('\\orange{\\Phi} = \\frac{1.986 \\times 10^{-25}}{400 \\times 10^{-9}} = \\ ?'), pause(5)),
      B('4.97 times ten to the minus nineteen joules. The photon brings more than the fee.',
        Svg(910, 240, bars, { scale: 1.25 }), M('\\orange{\\Phi = 4.97 \\times 10^{-19}\\ \\text{J}}')),
      B('Left over: 6.62 minus 4.97, which is 1.66 times ten to the minus nineteen joules, about one electronvolt. That’s the electrons’ kinetic energy: more than zero.',
        show('left', { at: 'Left over' }), show('leftl', { at: 'Left over' }),
        Box('answer', 'Result', '{green|$KE = 1.66 \\times 10^{-19}$ J $> 0$}: electrons fly out **with speed**', { id: 'r' }), hl('r', { at: 'more than zero', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('So electrons are emitted with nonzero kinetic energy: option E.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-E', { at: 'option E' })),
      B('A and C would be true for light longer than 400 nanometres, which has too little energy. B, zero kinetic energy, happens only at exactly 400. And D: heating has nothing to do with it; each photon’s energy is what counts.',
        strike('c-A', { at: 'A and C' }), strike('c-C', { at: 'and C' }), strike('c-B', { at: 'B, zero' }), strike('c-D', { at: 'And D' })),
      B('Shortcut for next time: you didn’t even need numbers. Shorter than the threshold means more energy than the fee, so electrons come out with energy to spare.',
        Box('rule', 'Shortcut', '$\\lambda <$ threshold → electrons out, $KE > 0$ · $\\lambda =$ threshold → $KE = 0$ · $\\lambda >$ threshold → none', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? Light on a metal, a threshold wavelength, frequency or work function, and a question about electrons or their kinetic energy.',
        Box('rule', 'Clues', 'light on a **metal** · “threshold” wavelength/frequency or “work function” · electrons emitted? their **kinetic energy**?')),
      B('The recipe: compare the light with the threshold. Shorter wavelength, or higher frequency, than the threshold means emission. For numbers, kinetic energy is h c over lambda minus the work function. And brightness only changes how many electrons, never whether they come out.',
        Table([['', 'Recipe'], ['1', 'compare λ with the threshold λ'], ['2', '{purple|$E = hc/\\lambda$}, {orange|$\\Phi = hc/\\lambda_{threshold}$}'], ['3', '{green|$KE = E - \\Phi$} (negative → no emission)'],
          ['4', 'brighter light = **more** electrons, not faster ones']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. A metal has a threshold wavelength of 500 nanometres. Very bright light of 600 nanometres shines on it. Are electrons emitted? Pause and decide.',
        T('Threshold $500$ nm. **Very bright** light of $600$ nm. **Electrons emitted?**'), pause(8)),
      B('No. 600 nanometres is longer than the threshold, so each photon brings less energy than the exit fee. Making the light brighter only sends more of these too-weak photons. No electrons come out.',
        Box('answer', 'Answer', '**No emission**: each 600 nm photon is below the exit fee; brightness doesn’t help')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What is the work function? What happens to a photon’s leftover energy? And does brighter light help if the wavelength is too long? Pause.',
        List(['**1.** What is the work function?', '**2.** Where does the leftover energy go?', '**3.** Does brighter light help?']), pause(7)),
      B('The minimum energy to free an electron, the exit fee. It becomes the electron’s kinetic energy. And no: brightness adds photons, not energy per photon.',
        List(['{orange|**1.** the exit fee, $hc/\\lambda_{threshold}$}', '{green|**2.** the electron’s kinetic energy}', '**3.** no: more photons, not stronger ones'])),
      B('In one line: each photon pays the exit fee, and whatever is left over becomes the electron’s speed.',
        Box('idea', 'In one line', '**Each photon pays the {orange|exit fee}; the {green|leftover} becomes the electron’s speed.**')),
    ),
  ],
};
