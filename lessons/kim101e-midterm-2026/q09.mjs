import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: orange = positive ions (cations), blue = negative ions (anions), green = soluble, pink = insoluble.
const ORANGE = 'var(--q-orange)', BLUE = 'var(--q-blue)';
const OPTS = ['$\\ce{FeCl3}$', '$\\ce{K2CO3}$', '$\\ce{CaCl2}$', '$\\ce{NaNO3}$', '$\\ce{PbCl2}$'];

const ion = (x, y, s, c) => `<circle cx="${x}" cy="${y}" r="17" fill="${c}"/><text x="${x}" y="${y + 8}" text-anchor="middle" font-size="22" font-weight="800" fill="#0d1322">${s}</text>`;
const plus = (x, y) => ion(x, y, '+', ORANGE), minus = (x, y) => ion(x, y, '−', BLUE);
const beakers = `
  <g class="f">${[0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => ((r + c) % 2 ? minus : plus)(300 + c * 40, 60 + r * 40)).join('')).join('')}</g>
  <text class="f" x="360" y="236" text-anchor="middle" font-size="24">an ionic crystal: + and − ions packed tight</text>
  <g id="b1" class="later d"><path d="M30 290 V500 Q30 520 50 520 H290 Q310 520 310 500 V290" fill="rgba(90,184,255,.10)" stroke="var(--ink)" stroke-width="5"/></g>
  <g id="b1i" class="later f">${plus(80, 340)}${minus(170, 420)}${plus(250, 330)}${minus(110, 470)}${plus(230, 470)}${minus(180, 350)}</g>
  <text id="b1l" class="later f" x="170" y="560" text-anchor="middle" font-size="27" font-weight="700" fill="var(--q-green)">soluble: ions spread out</text>
  <g id="b2" class="later d"><path d="M410 290 V500 Q410 520 430 520 H670 Q690 520 690 500 V290" fill="rgba(90,184,255,.10)" stroke="var(--ink)" stroke-width="5"/></g>
  <g id="b2i" class="later f">${[0, 1, 2, 3, 4, 5].map((i) => (i % 2 ? minus : plus)(460 + i * 36, 496)).join('')}${[0, 1, 2, 3, 4].map((i) => (i % 2 ? plus : minus)(478 + i * 36, 462)).join('')}</g>
  <text id="b2l" class="later f" x="550" y="560" text-anchor="middle" font-size="27" font-weight="700" fill="var(--pink)">insoluble: the solid stays</text>`;

export default {
  label: 'Question 9',
  topic: 'Solubility rules for ionic compounds',
  scenes: [
    S('Question 9', 'wide',
      B('Question nine. Which of the following compounds is insoluble in water at room temperature? Iron three chloride, potassium carbonate, calcium chloride, sodium nitrate, or lead two chloride.',
        T('Which of the following compounds is {pink#q1|**insoluble**} in water at room temperature?'), Opts(OPTS, { id: 'o' }), hl('q1', { at: 'insoluble' })),
      B('So: five salts, and they want the one that does not dissolve in water.',
        Box('rule', 'In one line', 'five ionic compounds · want: the one that **does not dissolve**')),
    ),
    S('Picture it: what dissolving means', 'split',
      B('All five are ionic compounds: crystals built from positive ions and negative ions, packed tightly and held together by their opposite charges.',
        Svg(720, 580, beakers, { to: 'R', scale: 0.95 }), T('**Ionic compound**: a crystal of {orange|+ ions} and {blue|− ions}, held by opposite charges')),
      B('Water molecules are slightly charged at each end, so they tug on the ions. If water wins, it pulls the ions apart and they spread through the water: the compound is soluble.',
        T('Water tugs the ions apart → they spread out → ^^soluble^^'), show('b1', { at: 'spread' }), show('b1i', { at: 'spread' }), show('b1l', { at: 'soluble' })),
      B('If the ions hold each other more tightly than water can pull, the crystal just sits at the bottom: insoluble.',
        T('Ions grip each other harder → the solid stays → ~~insoluble~~'), show('b2', { at: 'sits' }), show('b2i', { at: 'sits' }), show('b2l', { at: 'insoluble' })),
      B('A puzzle. Table salt, sodium chloride, dissolves easily. Silver chloride hardly dissolves at all, though it has the very same chloride ion. Could you have predicted that? Pause and think.',
        Box('warn', 'Puzzle', '$\\ce{NaCl}$ dissolves, $\\ce{AgCl}$ doesn’t, with the **same** $\\ce{Cl-}$. Predictable?'), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Not easily from first principles: it’s a close contest between water’s pull and the crystal’s grip. So chemists summarised thousands of experiments into a short list of solubility rules, and you learn them like vocabulary. The exceptions are what exams test.',
        Box('idea', 'The big idea', '**Solubility is learned from a short list of rules. The exceptions are what get tested.**')),
      B('The plan: one, split each compound into its ions. Two, check the rules. Three, look for an exception.',
        T('**Plan:** ① split into {orange|+} and {blue|−} ions ② check the rules ③ hunt for the **exception**')),
    ),
    S('The tool: splitting compounds into ions', 'wide',
      B('Every ionic compound is a positive ion plus a negative ion. Iron three chloride is one iron three plus and three chlorides. Calcium chloride is one calcium two plus and two chlorides.',
        Table([['Compound', '{orange|cation (+)}', '{blue|anion (−)}'], ['$\\ce{FeCl3}$', '$\\ce{Fe^3+}$', '$3\\,\\ce{Cl-}$'], ['$\\ce{CaCl2}$', '$\\ce{Ca^2+}$', '$2\\,\\ce{Cl-}$'],
          ['$\\ce{NaNO3}$', '$\\ce{Na+}$', '$\\ce{NO3-}$ (nitrate)'], ['$\\ce{PbCl2}$', '$\\ce{Pb^2+}$', '$2\\,\\ce{Cl-}$']])),
      B('Try one. What ions make up potassium carbonate, K2CO3? Pause.',
        T('$\\ce{K2CO3}$ → ? + ?'), pause(4)),
      B('Two potassium ions, K plus, and one carbonate ion, C O three two minus.',
        M('\\ce{K2CO3} \\rightarrow 2\\,\\orange{\\ce{K+}} + \\blue{\\ce{CO3^2-}}')),
    ),
    S('The tool: the rules we need', 'wide',
      B('Rule one. Compounds of group one metals, like sodium and potassium, and of ammonium, are always soluble. No exceptions.',
        Box('rule', 'Rule 1', 'Group 1 ions ($\\ce{Na+}$, $\\ce{K+}$, …) and $\\ce{NH4+}$: ^^always soluble^^')),
      B('Rule two. All nitrates are soluble.',
        Box('rule', 'Rule 2', 'nitrates $\\ce{NO3-}$: ^^always soluble^^')),
      B('Rule three. Chlorides are soluble, except with three metals: lead, silver and mercury one. A handy memory trick: “PAH”, for P b, A g and H g.',
        Box('rule', 'Rule 3', 'chlorides $\\ce{Cl-}$: ^^soluble^^ **except** ~~$\\ce{Pb^2+}$, $\\ce{Ag+}$, $\\ce{Hg2^2+}$~~ (“**PAH**”)', { id: 'r3' })),
      B('Rule four. Carbonates are mostly insoluble, except with group one metals and ammonium, because rule one wins.',
        Box('rule', 'Rule 4', 'carbonates $\\ce{CO3^2-}$: ~~mostly insoluble~~, except with Group 1 and $\\ce{NH4+}$')),
    ),
    S('Solving · check each compound', 'wide',
      B('Now check each one. Pause first and try it yourself, using the four rules.',
        T('Rules: ① Group 1, $\\ce{NH4+}$ always ② nitrates always ③ chlorides except **PAH** ④ carbonates only with Group 1, $\\ce{NH4+}$'), pause(6)),
      B('Iron three chloride: a chloride, and iron is not lead, silver or mercury. Soluble. Potassium carbonate: a carbonate, but potassium is group one, so rule one wins. Soluble.',
        Table([['Compound', 'Rule', 'Verdict'], ['$\\ce{FeCl3}$', 'chloride, Fe not PAH', '^^soluble^^'], ['$\\ce{K2CO3}$', 'carbonate, but K is Group 1', '^^soluble^^'],
          ['$\\ce{CaCl2}$', 'chloride, Ca not PAH', '^^soluble^^'], ['$\\ce{NaNO3}$', 'nitrate and Group 1', '^^soluble^^']])),
      B('Calcium chloride: a chloride, calcium not an exception. Soluble. Sodium nitrate passes two rules at once. Soluble.'),
      B('Lead two chloride: a chloride, but lead is the P in PAH. Insoluble.',
        Box('answer', 'Insoluble', '$\\ce{PbCl2}$: $\\ce{Pb^2+}$ is a chloride **exception** → ~~insoluble~~', { id: 'pb' }), hl('pb', { at: 'Insoluble', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('So the insoluble one is lead two chloride, option E.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-E', { at: 'option E' }), strike('c-A', { at: 'option E' }), strike('c-C', { at: 'option E' }), strike('c-D', { at: 'option E' })),
      B('The trap is potassium carbonate: carbonates are usually insoluble, but group one always wins.',
        strike('c-B', { at: 'potassium carbonate' }), Box('warn', 'Trap', '$\\ce{K2CO3}$: “carbonate” sounds insoluble, but **Group 1 always wins**', { to: 'R' })),
      B('Fine print: lead chloride does dissolve a little, especially in hot water. But at room temperature the rules count it as insoluble.',
        Box('idea', 'Fine print', '$\\ce{PbCl2}$ dissolves slightly (more when hot); the rules class it as **insoluble**', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? They ask which compound is soluble or insoluble, or which one forms a precipitate, a solid, when two solutions are mixed.',
        Box('rule', 'Clues', '“soluble / insoluble” · “which forms a **precipitate**” · a list of ionic compounds')),
      B('The recipe: split into ions, check Group one and ammonium first, then nitrates, then the anion’s rule, and finally its exceptions.',
        Table([['', 'Recipe'], ['1', 'split into {orange|cation} + {blue|anion}'], ['2', 'Group 1 or $\\ce{NH4+}$? → soluble'], ['3', 'nitrate? → soluble'], ['4', 'chloride: soluble unless **PAH** · carbonate: insoluble unless Group 1 / $\\ce{NH4+}$']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. Which of these is insoluble: silver nitrate, silver chloride, sodium chloride, ammonium carbonate, or potassium nitrate? Pause and solve it.',
        T('Which is insoluble? $\\ce{AgNO3}$ · $\\ce{AgCl}$ · $\\ce{NaCl}$ · $\\ce{(NH4)2CO3}$ · $\\ce{KNO3}$'), pause(8)),
      B('Silver chloride. Silver is the A in PAH. Silver nitrate dissolves because all nitrates do, and ammonium carbonate dissolves because ammonium always wins.',
        M('\\ce{AgCl}: \\ce{Ag+} \\in \\text{PAH} \\Rightarrow \\text{insoluble} \\qquad \\ce{AgNO3},\\ \\ce{(NH4)2CO3}: \\text{soluble}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. Which ions always make a compound soluble? What are the chloride exceptions? And when are carbonates soluble? Pause.',
        List(['**1.** Which ions always dissolve?', '**2.** The chloride exceptions?', '**3.** When are carbonates soluble?']), pause(7)),
      B('Group one, ammonium and nitrate. Lead, silver and mercury one: PAH. And carbonates only with group one or ammonium.',
        List(['**1.** Group 1, $\\ce{NH4+}$, $\\ce{NO3-}$', '**2.** PAH: $\\ce{Pb^2+}$, $\\ce{Ag+}$, $\\ce{Hg2^2+}$', '**3.** only with Group 1 or $\\ce{NH4+}$'])),
      B('In one line: split into ions, check the rules, and hunt for the exception.',
        Box('idea', 'In one line', '**Split into ions, check the rules, hunt for the exception.**')),
    ),
  ],
};
