import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: orange = protons (the pull of the nucleus), blue = electron shells (the size), purple = the order.
const ORANGE = 'var(--q-orange)', BLUE = 'var(--q-blue)';
const OPTS = ['$\\ce{Cl-} > \\ce{Ar} > \\ce{S} > \\ce{Ne}$', '$\\ce{Cl-} > \\ce{Ar} > \\ce{Ne} > \\ce{S}$',
  '$\\ce{Ar} > \\ce{Cl-} > \\ce{S} > \\ce{Ne}$', '$\\ce{Cl-} > \\ce{S} > \\ce{Ar} > \\ce{Ne}$', '$\\ce{S} > \\ce{Cl-} > \\ce{Ne} > \\ce{Ar}$'];

// An atom drawn as a nucleus (+protons) inside its electron shells.
const shells = (cx, cy, name, protons, radii, { id, sub = '' } = {}) => `<g ${id ? `id="${id}" class="later f"` : 'class="f"'}>
  ${radii.map((r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${BLUE}" stroke-width="3" stroke-dasharray="${r === radii.at(-1) ? '0' : '6 6'}"/>`).join('')}
  <circle cx="${cx}" cy="${cy}" r="20" fill="${ORANGE}"/><text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="20" font-weight="800" fill="#0d1322">+${protons}</text>
  <text x="${cx}" y="${cy + radii.at(-1) + 38}" text-anchor="middle" font-size="27" font-weight="800">${name}</text>
  <text x="${cx}" y="${cy + radii.at(-1) + 70}" text-anchor="middle" font-size="22" fill="var(--muted)">${sub}</text></g>`;

const cell = (x, y, sym, z, color) => `<g class="f"><rect x="${x}" y="${y}" width="110" height="100" rx="10" fill="rgba(255,255,255,.05)" stroke="${color}" stroke-width="4"/>
  <text x="${x + 12}" y="${y + 28}" font-size="21" fill="var(--muted)">${z}</text><text x="${x + 55}" y="${y + 76}" text-anchor="middle" font-size="40" font-weight="800">${sym}</text></g>`;
const table = `
  <text class="f" x="185" y="26" text-anchor="middle" font-size="22" fill="var(--muted)">16</text><text class="f" x="305" y="26" text-anchor="middle" font-size="22" fill="var(--muted)">17</text>
  <text class="f" x="425" y="26" text-anchor="middle" font-size="22" fill="var(--muted)">18</text>
  <text class="f" x="60" y="94" text-anchor="middle" font-size="22" fill="var(--muted)">period 2</text><text class="f" x="60" y="204" text-anchor="middle" font-size="22" fill="var(--muted)">period 3</text>
  ${cell(130, 40, 'O', 8, 'var(--line)')}${cell(250, 40, 'F', 9, 'var(--line)')}${cell(370, 40, 'Ne', 10, BLUE)}
  ${cell(130, 150, 'S', 16, 'var(--yellow)')}${cell(250, 150, 'Cl', 17, 'var(--pink)')}${cell(370, 150, 'Ar', 18, 'var(--q-green)')}`;

// To scale (pm): Cl⁻ 181, S ≈ 104, Ar ≈ 71 (bonding-type radius), Ne ≈ 38; 0.42 px per pm.
const sizes = [['Cl⁻', 181, 'var(--pink)'], ['S', 104, 'var(--yellow)'], ['Ar', 71, 'var(--q-green)'], ['Ne', 38, BLUE]];
let x = 0;
const circles = sizes.map(([s, r, c], i) => {
  const R = r * 0.42; x += R + 24;
  const g = `<g id="sz${i}" class="later f"><circle cx="${x}" cy="100" r="${R}" fill="rgba(255,255,255,.06)" stroke="${c}" stroke-width="5"/>
    <text x="${x}" y="110" text-anchor="middle" font-size="30" font-weight="800">${s}</text><text x="${x}" y="${100 + R + 34}" text-anchor="middle" font-size="22" fill="var(--muted)">${r} pm</text></g>`;
  x += R + 24;
  return g;
}).join('');

export default {
  label: 'Question 8',
  topic: 'Periodic trends: the sizes of atoms and ions',
  scenes: [
    S('Question 8', 'wide',
      B('Question eight. Which of the following correctly represents the order of decreasing atomic, or ionic, radius for the species S, Cl minus, Ar and Ne?',
        T('Which of the following correctly represents the order of **decreasing** atomic (ionic) radius for the species {purple#q1|$\\ce{S}$, $\\ce{Cl-}$, $\\ce{Ar}$, and $\\ce{Ne}$}?'),
        Opts(OPTS, { id: 'o', cols: 1 }), hl('q1', { at: 'species' })),
      B('So: four particles, three atoms and one ion, and they want them sorted from biggest to smallest.',
        Box('rule', 'In one line', 'sulfur, the chloride ion, argon, neon · want: **biggest → smallest**')),
    ),
    S('Picture it: what sets the size of an atom', 'split',
      B('An atom is a tiny positive nucleus, made of protons, with electrons around it in shells, like the layers of an onion. The size of the atom is how far out its outermost shell sits.',
        Svg(520, 360, shells(260, 160, 'an atom', '?', [55, 95, 135]), { to: 'R', scale: 1.0 }),
        T('{orange|**Nucleus**}: protons, positive, pulls the electrons in. {blue|**Shells**}: layers of electrons. **Size** = how far out the outer shell is.')),
      B('An ion is an atom that has gained or lost electrons. Cl minus has gained one extra electron: same nucleus, one more electron.',
        T('$\\ce{Cl-}$: a chlorine atom that **gained 1 electron** (17 protons, 18 electrons)')),
      B('Here are our four on the periodic table: neon in period two, and sulfur, chlorine and argon next to each other in period three.',
        Svg(560, 270, table, { scale: 1.05 })),
      B('A puzzle. The chloride ion and argon both have exactly 18 electrons. Are they the same size? Pause and guess.',
        Box('warn', 'Puzzle', '$\\ce{Cl-}$ and $\\ce{Ar}$ both have **18 electrons**. Same size?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('No. Size is a tug of war between two things. The number of shells pushes the size out. The number of protons pulls the electrons in.',
        Box('idea', 'The big idea', '**Size = {blue|shells} pushing out vs {orange|protons} pulling in.**')),
      B('Argon has 18 protons pulling on 18 electrons. The chloride ion has only 17 protons pulling on the same 18 electrons. Weaker pull, so the chloride ion is bigger.',
        M('\\ce{Ar}: \\orange{18\\ p^+} \\text{ on } 18\\ e^- \\qquad \\ce{Cl-}: \\orange{17\\ p^+} \\text{ on } 18\\ e^- \\;\\Rightarrow\\; \\ce{Cl-} \\text{ bigger}')),
      B('The plan: one, compare the number of shells. Two, for the same shells, compare the protons. Three, handle the ion.',
        T('**Plan:** ① more {blue|shells} → bigger ② same shells: more {orange|protons} → smaller ③ the ion')),
    ),
    S('Rule 1 · More shells, bigger atom', 'split',
      B('Going down a group, each element has one more shell. Neon, in period two, has two shells. Argon, in period three, has three. A whole extra layer: argon is bigger than neon.',
        Svg(560, 330, shells(130, 140, 'Ne', 10, [50, 90], { sub: '2 shells' }) + shells(400, 140, 'Ar', 18, [45, 80, 115], { sub: '3 shells' }), { to: 'R', scale: 1.0 }),
        Box('rule', 'Down a group', 'one more {blue|shell} each period → **bigger**:  $\\ce{Ar} > \\ce{Ne}$')),
      B('In fact neon is the smallest of our four: it’s the only one with just two shells.',
        T('$\\ce{Ne}$: the only one with **2 shells** → the **smallest**')),
    ),
    S('Rule 2 · Same shells, more protons, smaller', 'split',
      B('Sulfur and argon are in the same period, so their outer electrons are in the same shell. But sulfur has 16 protons and argon has 18.',
        Svg(560, 330, shells(130, 140, 'S', 16, [45, 80, 125], { sub: '16 protons' }) + shells(400, 140, 'Ar', 18, [42, 74, 105], { sub: '18 protons' }), { to: 'R', scale: 1.0 })),
      B('More protons means a stronger pull on the same shell, so the shell is pulled in tighter. Going across a period from left to right, atoms get smaller. So sulfur is bigger than argon.',
        Box('rule', 'Across a period', 'same {blue|shell}, more {orange|protons} → pulled tighter → **smaller**:  $\\ce{S} > \\ce{Ar}$')),
    ),
    S('Rule 3 · Negative ions are big', 'split',
      B('Now the chloride ion. Compared with sulfur, it has one more proton. But it carries an extra electron, and with fewer protons per electron the cloud swells: negative ions are much bigger than neutral atoms of the same period.',
        Box('rule', 'Anions', 'extra electrons, same pull → the cloud **swells**: anions are **big**')),
      B('Measured, the chloride ion is about 181 picometres, while sulfur, as a bonded atom, is only about 104. So the chloride ion is the biggest of all.',
        Table([['Species', 'Protons', 'Electrons', 'Radius (pm)'], ['$\\ce{Cl-}$', '17', '18', '≈ 181'], ['$\\ce{S}$', '16', '16', '≈ 104'], ['$\\ce{Ar}$', '18', '18', '≈ 71'], ['$\\ce{Ne}$', '10', '10', '≈ 38']], { to: 'R' })),
      B('Which order do you get? Pause and write it down.',
        T('Biggest → smallest: ? > ? > ? > ?'), pause(5)),
    ),
    S('The order, to scale', 'wide',
      B('Here they are, drawn to scale. Chloride ion, then sulfur, then argon, then neon.',
        Svg(780, 260, circles, { scale: 1.6 }), show('sz0', { at: 'Chloride' }), show('sz1', { at: 'sulfur' }), show('sz2', { at: 'argon' }), show('sz3', { at: 'neon' })),
      B('Chloride ion is bigger than sulfur, sulfur is bigger than argon, and argon is bigger than neon.',
        Box('answer', 'Order', '$\\ce{Cl-} > \\ce{S} > \\ce{Ar} > \\ce{Ne}$', { id: 'ord' }), hl('ord', { at: 'Chloride ion is', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('That order is option D.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-D', { at: 'option D' })),
      B('Option A puts argon above sulfur, breaking the across-a-period rule. B puts neon above sulfur, but neon has fewer shells. C puts argon first. E puts sulfur above the chloride ion.',
        strike('c-A', { at: 'Option A' }), strike('c-B', { at: 'B puts' }), strike('c-C', { at: 'C puts' }), strike('c-E', { at: 'E puts' })),
      B('A fine-print note: noble gases don’t bond, so their radii are measured a different way. Exam questions like this one expect the simple trends, and those give option D.',
        Box('warn', 'Fine print', 'noble-gas radii are measured differently; the exam expects the **trends**', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? A list of atoms or ions to order by size, radius or ionic radius.',
        Box('rule', 'Clues', '“order of atomic / ionic **radius**” or “size” · a list of atoms and ions')),
      B('The recipe: first compare shells, more shells is bigger. Then, in the same shell, more protons is smaller. Then charge: negative ions are bigger and positive ions smaller than their atoms. And if particles have the same number of electrons, the one with the fewest protons is biggest.',
        Table([['', 'Recipe'], ['1', 'more {blue|shells} → bigger (down a group)'], ['2', 'same shell: more {orange|protons} → smaller (across a period)'], ['3', 'anion > its atom > its cation'],
          ['4', 'same number of electrons: fewer {orange|protons} → bigger']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. These four all have 18 electrons: the sulfide ion, S two minus, the chloride ion, argon, and the potassium ion, K plus. Order them from biggest to smallest. Pause and solve it.',
        T('Order by size: $\\ce{S^2-}$, $\\ce{Cl-}$, $\\ce{Ar}$, $\\ce{K+}$ (all have 18 electrons)'), pause(9)),
      B('Same electrons, so compare protons: 16, 17, 18 and 19. Fewest protons, weakest pull, biggest. So sulfide is biggest, then chloride, then argon, then the potassium ion.',
        M('\\orange{16} < \\orange{17} < \\orange{18} < \\orange{19}\\ \\text{protons} \\;\\Rightarrow\\; \\ce{S^2-} > \\ce{Cl-} > \\ce{Ar} > \\ce{K+}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What makes an atom bigger down a group? Why do atoms shrink across a period? And why is a negative ion big? Pause.',
        List(['**1.** Why bigger down a group?', '**2.** Why smaller across a period?', '**3.** Why are anions big?']), pause(7)),
      B('More shells. More protons pulling the same shell. And extra electrons with the same pull, so the cloud swells.',
        List(['{blue|**1.** more shells}', '{orange|**2.** more protons, same shell}', '**3.** extra electrons, same pull → swells'])),
      B('In one line: shells push the size out, protons pull it in.',
        Box('idea', 'In one line', '**{blue|Shells} push the size out, {orange|protons} pull it in.**')),
    ),
  ],
};
