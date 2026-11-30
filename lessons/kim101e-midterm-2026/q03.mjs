import { B, Box, List, M, Mol, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: green = bonding pairs (atoms), purple = lone pairs, blue = the central atom, orange = shape names.
const GREEN = 'var(--q-green)', PURPLE = 'var(--q-purple)', BLUE = 'var(--q-blue)';
const OPTS = ['Trigonal pyramidal – Tetrahedral', 'T shape – Square planar', 'Trigonal planar – Trigonal pyramidal',
  'Trigonal planar – Square planar', 'Linear – V shape'];

// Balloons tied together spread as far apart as they can: 2 → line, 3 → triangle, 4 → tetrahedron.
const balloon = (cx, cy, ang, c = 'rgba(79,214,166,.35)') => {
  const r = (ang * Math.PI) / 180, x = cx + Math.cos(r) * 62, y = cy - Math.sin(r) * 62;
  return `<ellipse cx="${x}" cy="${y}" rx="44" ry="30" transform="rotate(${-ang} ${x} ${y})" fill="${c}" stroke="${GREEN}" stroke-width="3"/>`;
};
const balloons = `
  <g class="f">${balloon(110, 150, 0)}${balloon(110, 150, 180)}<circle cx="110" cy="150" r="9" fill="var(--ink)"/></g>
  <text class="f" x="110" y="300" text-anchor="middle" font-size="25">2: a line, 180°</text>
  <g class="f">${balloon(380, 150, 90)}${balloon(380, 150, 210)}${balloon(380, 150, 330)}<circle cx="380" cy="150" r="9" fill="var(--ink)"/></g>
  <text class="f" x="380" y="300" text-anchor="middle" font-size="25">3: a triangle, 120°</text>
  <g class="f">${balloon(650, 150, 90)}${balloon(650, 150, 200)}${balloon(650, 150, 340)}${balloon(650, 150, 270, 'rgba(79,214,166,.18)')}<circle cx="650" cy="150" r="9" fill="var(--ink)"/></g>
  <text class="f" x="650" y="300" text-anchor="middle" font-size="25">4: a tetrahedron, 109.5°</text>`;

// Trigonal bipyramid: two axial positions (90° from three neighbours) and three equatorial (more room).
const tbp = `
  <ellipse class="d" cx="250" cy="200" rx="170" ry="52" fill="rgba(255,209,102,.07)" stroke="var(--yellow)" stroke-width="3" stroke-dasharray="10 8"/>
  <g class="d"><line x1="250" y1="200" x2="250" y2="40" stroke="var(--ink)" stroke-width="5"/><line x1="250" y1="200" x2="250" y2="360" stroke="var(--ink)" stroke-width="5"/></g>
  <g class="d"><line x1="250" y1="200" x2="420" y2="200" stroke="var(--ink)" stroke-width="5"/><line x1="250" y1="200" x2="150" y2="245" stroke="var(--ink)" stroke-width="5"/><line x1="250" y1="200" x2="160" y2="160" stroke="var(--ink)" stroke-width="5"/></g>
  <g class="f"><circle cx="250" cy="40" r="20" fill="var(--q-grey)"/><circle cx="250" cy="360" r="20" fill="var(--q-grey)"/>
    <circle cx="420" cy="200" r="20" fill="var(--yellow)"/><circle cx="150" cy="245" r="20" fill="var(--yellow)"/><circle cx="160" cy="160" r="20" fill="var(--yellow)"/>
    <circle cx="250" cy="200" r="24" fill="${BLUE}"/></g>
  <text class="f" x="280" y="46" font-size="25" fill="var(--q-grey)">axial: 90° from 3 neighbours</text>
  <text class="f" x="300" y="290" font-size="25" fill="var(--yellow)">equatorial: 120° apart → more room</text>`;

const clf3 = { atoms: [{ el: 'Cl', p: [0, 0, 0] }, { el: 'F', p: [0, 1.75, 0] }, { el: 'F', p: [0, -1.75, 0] }, { el: 'F', p: [1.75, 0, 0] }],
  bonds: [[0, 1], [0, 2], [0, 3]], lonePairs: [{ on: 0, dir: [-0.5, 0, 0.87] }, { on: 0, dir: [-0.5, 0, -0.87] }], height: 500, tilt: 0.15 };
const xef4 = { atoms: [{ el: 'Xe', p: [0, 0, 0] }, { el: 'F', p: [1.9, 0, 0] }, { el: 'F', p: [-1.9, 0, 0] }, { el: 'F', p: [0, 0, 1.9] }, { el: 'F', p: [0, 0, -1.9] }],
  bonds: [[0, 1], [0, 2], [0, 3], [0, 4]], lonePairs: [{ on: 0, dir: [0, 1, 0] }, { on: 0, dir: [0, -1, 0] }], height: 500, tilt: 0.45 };

export default {
  label: 'Question 3',
  topic: 'Molecular shapes with VSEPR: ClF₃ and XeF₄',
  scenes: [
    S('Question 3', 'wide',
      B('Question three. According to the VSEPR rule, which option correctly lists the geometric structures of the [[ClF₃|C L F three]] and [[XeF₄|X E F four]] molecules, respectively?',
        T('According to the **VSEPR rule**, which option correctly lists the **geometric structures** of the {blue#q1|$\\ce{ClF3}$} and {blue#q2|$\\ce{XeF4}$} molecules, respectively?'),
        Opts(OPTS, { id: 'o', cols: 1 }), hl('q1', { at: 'ClF₃' }), hl('q2', { at: 'XeF₄' })),
      B('So: two molecules, chlorine trifluoride and xenon tetrafluoride, and they want the shape of each, first chlorine trifluoride, then xenon tetrafluoride.',
        Box('rule', 'In one line', 'two molecules · want: the **3D shape** of each, in this order: ClF₃, then XeF₄')),
    ),
    S('Picture it: why molecules have shapes', 'wide',
      B('A molecule is not flat writing on paper. It is a 3D object: a central atom with other atoms attached around it, and the angles between them give it a shape.',
        T('A molecule is a **3D object**: a {blue|central atom} with atoms around it. The angles give it a **shape**.')),
      B('VSEPR stands for valence shell electron pair repulsion. Valence shell means the outer electrons. Electron pairs, because electrons around an atom go in pairs. Repulsion, because pairs are all negative, so they push each other away.',
        List(['**V**alence **S**hell: the **outer** electrons', '**E**lectron **P**air: electrons come in **pairs**', '**R**epulsion: all negative, so they **push each other away**'])),
      B('Think of balloons tied together at the knot. Two balloons point opposite ways, three make a triangle, four make a tetrahedron. They spread out as far as they can. Electron pairs do exactly the same.',
        Svg(760, 320, balloons, { scale: 1.05 })),
      B('A puzzle. Boron trifluoride, BF3, has three fluorines and is a flat triangle. Chlorine trifluoride also has three fluorines. Is it a flat triangle too? Pause and guess.',
        Box('warn', 'Puzzle', '$\\ce{BF3}$ (3 F) is a flat triangle. Is $\\ce{ClF3}$ (also 3 F) a flat triangle too?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('No, it isn’t. Chlorine has extra electrons that are not used in bonds. They form lone pairs: pairs that belong only to the central atom.',
        T('{purple|**Lone pair**}: a pair of electrons on the central atom that is **not** a bond. Invisible in the formula!')),
      B('Lone pairs are invisible in the formula, but they still take up space, like extra balloons. In fact they’re fatter than bonding pairs, so they push harder and take the roomiest spots.',
        Box('rule', 'Lone pairs', '{purple|take up space} like extra balloons, and push **harder** than {green|bonding pairs}')),
      B('So here is the whole idea. Count all the electron pairs, lone pairs included, to find the arrangement. But name the shape from the atoms only.',
        Box('idea', 'The big idea', '**Count all pairs (lone pairs too) for the arrangement. Name the shape from the atoms only.**')),
      B('The plan: one, count the pairs. Two, find their arrangement. Three, put the lone pairs where there’s most room. Four, name the shape from the atoms.',
        T('**Plan:** ① count {green|bonds} + {purple|lone pairs} ② arrangement ③ place {purple|lone pairs} ④ name from the **atoms**')),
    ),
    S('The tool: counting electron pairs', 'split',
      B('Step one needs the valence electrons of the central atom: its outer electrons. For these elements, that’s the last digit of the group number. Chlorine is in group 17, so it has 7. Xenon is in group 18, so 8.',
        Table([['Central atom', 'Group', 'Valence e⁻'], ['{blue|Cl}', '17', '**7**'], ['{blue|Xe}', '18', '**8**']], { to: 'R' }),
        T('valence electrons = **last digit of the group** number')),
      B('Each fluorine makes one single bond, and uses one electron of the central atom for it. The rest of the central atom’s electrons pair up as lone pairs.',
        M('\\purple{\\text{lone pairs}} = \\frac{\\text{valence } e^- - \\green{\\text{bonds}}}{2}')),
      B('The number of bonds plus lone pairs is called the steric number. It’s simply how many balloons the central atom has.',
        M('SN = \\green{\\text{bonds}} + \\purple{\\text{lone pairs}}')),
      B('Try it for chlorine trifluoride: seven electrons, three bonds. How many lone pairs, and what’s the steric number? Pause.',
        Box('rule', 'Try it', '$\\ce{ClF3}$: $\\dfrac{7 - 3}{2} = \\ ?$ lone pairs, $SN = \\ ?$'), pause(5)),
    ),
    S('Steps 1–3 · ClF₃', 'model',
      B('Seven minus three is four, divided by two: two lone pairs. Three bonds plus two lone pairs gives a steric number of five.',
        M('\\purple{\\tfrac{7-3}{2} = 2\\ \\text{lone pairs}}'), M('SN = \\green{3} + \\purple{2} = 5'), Svg(560, 380, tbp, { to: 'R', scale: 1.15 })),
      B('Five pairs spread into a shape called a trigonal bipyramid: two positions top and bottom, called axial, and three around the middle, called equatorial.',
        T('5 pairs → **trigonal bipyramid**: 2 axial (top, bottom) + 3 equatorial (middle)')),
      B('The equatorial spots have more room: their neighbours are a hundred and twenty degrees away, while the axial ones have three neighbours at only ninety degrees. So the two fat lone pairs take two equatorial spots.',
        Box('rule', 'Lone pairs go', 'to the **equatorial** spots (120° apart = more room)')),
    ),
    S('Step 4 · ClF₃ is T-shaped', 'model',
      B('So far: chlorine has five pairs, two of them lone pairs in the middle ring. Here is the model. The purple clouds are the lone pairs.',
        T('{blue|Cl}: 3 {green|bonds} + 2 {purple|lone pairs} (equatorial)'), Mol(clf3, { to: 'R' })),
      B('Now name the shape from the atoms only. Fluorines above, below, and on one side: like the letter T. Chlorine trifluoride is T-shaped. Not a flat triangle, because the lone pairs pushed the fluorines into a T.',
        Box('answer', 'ClF₃', 'atoms only: **T shape** (not trigonal planar!)', { id: 'a1' }), hl('a1', { at: 'T-shaped', hold: 5 })),
    ),
    S('Steps 1–4 · XeF₄', 'model',
      B('Now xenon tetrafluoride. Eight electrons, four bonds: eight minus four over two is two lone pairs. Steric number: four plus two is six.',
        M('\\purple{\\tfrac{8-4}{2} = 2\\ \\text{lone pairs}}'), M('SN = \\green{4} + \\purple{2} = 6'), Mol(xef4, { to: 'R' })),
      B('Six pairs point to the six corners of an octahedron: up, down, left, right, front and back, all at ninety degrees.',
        T('6 pairs → **octahedron**: all six positions are 90° apart')),
      B('The two lone pairs repel each other most, so they get as far apart as possible: one straight up and one straight down.',
        Box('rule', 'Two lone pairs', 'sit **opposite** each other (180°)')),
      B('That leaves the four fluorines in one flat square around xenon. Xenon tetrafluoride is square planar.',
        Box('answer', 'XeF₄', 'atoms only: **square planar**', { id: 'a2' }), hl('a2', { at: 'square planar', hold: 5 })),
    ),
    S('Answer and sense check', 'split',
      B('T shape, then square planar: option B.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-B', { at: 'option B' }), strike('c-A', { at: 'option B' }), strike('c-C', { at: 'option B' }), strike('c-E', { at: 'option B' })),
      B('Notice option D, trigonal planar for chlorine trifluoride. That’s exactly what you’d get if you forgot the lone pairs, like boron trifluoride. It’s the trap this question sets.',
        strike('c-D', { at: 'option D' }), Box('warn', 'Trap', 'forgetting the {purple|lone pairs} turns ClF₃ into a flat triangle (D)', { to: 'R' })),
      B('Sense check: both molecules have two lone pairs, and both end up with atoms in one plane. That’s the lone pairs at work.',
        List(['^^✓^^ both have 2 lone pairs → both have all atoms in one plane'], { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? They ask for a shape or a geometry, or mention VSEPR, for a central atom surrounded by other atoms.',
        Box('rule', 'Clues', '“shape”, “geometry” or “VSEPR” · a central atom with atoms around it')),
      B('The recipe is always the same four steps, and these are the names you’ll need for five and six pairs.',
        Table([['Pairs (SN)', '0 lone pairs', '1 lone pair', '2 lone pairs', '3 lone pairs'], ['4', 'tetrahedral', 'trigonal pyramidal', 'bent (V)', '–'],
          ['5', 'trigonal bipyramidal', 'seesaw', '**T shape**', 'linear'], ['6', 'octahedral', 'square pyramidal', '**square planar**', '–']])),
      B('Remember the order: count, arrange, place lone pairs, then name from the atoms.',
        T('Recipe: ① count {green|bonds} + {purple|lone pairs} ② arrangement from $SN$ ③ {purple|lone pairs} to the roomiest spots ④ name from the **atoms**')),
    ),
    S('Your turn', 'wide',
      B('Your turn. Find the shapes of xenon difluoride, [[XeF₂|X E F two]], and bromine trifluoride, [[BrF₃|B R F three]]. Bromine is in group seventeen. Pause and solve it.',
        T('Find the shapes of {blue|$\\ce{XeF2}$} and {blue|$\\ce{BrF3}$}. (Xe: group 18, Br: group 17)'), pause(10)),
      B('Xenon difluoride: eight minus two, over two, is three lone pairs. Steric number five. The three lone pairs take all three equatorial spots, so the fluorines sit top and bottom: linear.',
        M('\\ce{XeF2}: \\purple{\\tfrac{8-2}{2} = 3}, \\ SN = 5 \\Rightarrow \\textbf{linear}')),
      B('Bromine trifluoride: seven minus three, over two, is two lone pairs, steric number five. Just like chlorine trifluoride: T-shaped.',
        M('\\ce{BrF3}: \\purple{\\tfrac{7-3}{2} = 2}, \\ SN = 5 \\Rightarrow \\textbf{T shape}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself, out loud. What is a lone pair, and why does it matter? How do you find the number of lone pairs? And what do you name the shape from? Pause.',
        List(['**1.** What is a lone pair, and why does it matter?', '**2.** How many lone pairs does a central atom have?', '**3.** The shape name comes from what?']), pause(7)),
      B('A lone pair is a non-bonding pair on the central atom; it takes up space and pushes hardest. Lone pairs are valence electrons minus bonds, over two. And the shape is named from the atoms only.',
        List(['{purple|**1.** a non-bonding pair: takes space, pushes hardest}', '**2.** (valence $e^-$ − bonds) ÷ 2', '**3.** from the **atoms only**'])),
      B('In one line: count all pairs for the arrangement, and name the shape from the atoms.',
        Box('idea', 'In one line', '**Count all pairs (lone pairs too) for the arrangement. Name the shape from the atoms only.**')),
    ),
  ],
};
