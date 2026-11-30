import { B, Box, List, M, Opts, S, Svg, T, Table, hl, pause, pick, show, strike } from '../../engine/dsl.mjs';

// Colour key: blue = nitrobenzene, orange = the glycol C₆H₁₄O₄, purple = the product, green = yield.
const BLUE = 'var(--q-blue)', ORANGE = 'var(--q-orange)', PURPLE = 'var(--q-purple)';
const OPTS = ['24 %', '62 %', '100 %', '73 %', '87 %'];

const bread = (x, y) => `<rect x="${x}" y="${y}" width="56" height="44" rx="12" fill="#e0b070" stroke="#a4793c" stroke-width="3"/>`;
const cheese = (x, y) => `<path d="M${x} ${y + 40} L${x + 28} ${y} L${x + 56} ${y + 40} Z" fill="var(--yellow)"/>`;
const sandwich = `
  <g class="f">${Array.from({ length: 10 }, (_, i) => bread(20 + (i % 5) * 66, 30 + Math.floor(i / 5) * 56)).join('')}</g>
  <text class="f" x="185" y="170" text-anchor="middle" font-size="26">10 slices of bread</text>
  <g class="f">${[0, 1, 2].map((i) => cheese(410 + i * 70, 60)).join('')}</g>
  <text class="f" x="515" y="170" text-anchor="middle" font-size="26">3 slices of cheese</text>
  <text class="f" x="20" y="230" font-size="27">recipe: 2 bread + 1 cheese → 1 sandwich</text>
  <text id="s1" class="later f" x="20" y="275" font-size="27">bread: 10 ÷ 2 = 5 sandwiches · cheese: 3 ÷ 1 = 3 sandwiches</text>
  <text id="s2" class="later f" x="20" y="320" font-size="27" font-weight="700" fill="var(--yellow)">cheese runs out first: only 3 sandwiches</text>`;

export default {
  label: 'Question 13',
  topic: 'Limiting reagent and percent yield',
  scenes: [
    S('Question 13', 'wide',
      B('Question thirteen. According to the reaction below, 25 millilitres of nitrobenzene, density 1.20 grams per millilitre, reacted with 30 millilitres of C6H14O4, density 1.12 grams per millilitre, yielding 7.45 grams of the product, C6H5N twice over. What is the percent yield of the reaction?',
        T('According to the reaction below, {blue#q1|$25$ mL of $\\ce{C6H5NO2}$ ($d = 1.20$ g mL$^{-1}$)} reacted with {orange#q2|$30$ mL of $\\ce{C6H14O4}$ ($d = 1.12$ g mL$^{-1}$)}, yielding {purple#q3|$7.45$ g of $\\ce{(C6H5N)2}$}. What is the **percent yield** of the reaction?'),
        M('\\blue{2\\,\\ce{C6H5NO2}} + \\orange{4\\,\\ce{C6H14O4}} \\rightarrow \\purple{\\ce{(C6H5N)2}} + 4\\,\\ce{C6H12O4} + 4\\,\\ce{H2O}'),
        Opts(OPTS, { id: 'o' }), hl('q1', { at: '25 millilitres' }), hl('q2', { at: '30 millilitres' }), hl('q3', { at: '7.45' })),
      B('So: two liquids react, we get 7.45 grams of product, and they want what percent of the maximum possible amount that is.',
        Box('rule', 'In one line', 'two liquid reactants → a product · we got **7.45 g** · want: % of the **maximum possible**')),
    ),
    S('Picture it: recipes run out', 'split',
      B('A chemical equation is a recipe. Two nitrobenzene plus four glycol make one product. Think of sandwiches: two slices of bread and one slice of cheese make one sandwich.',
        Svg(640, 340, sandwich, { to: 'R', scale: 1.15 }), T('An equation is a **recipe** with fixed proportions')),
      B('With ten slices of bread and three slices of cheese, bread is enough for five sandwiches, but cheese only for three. You make three. The cheese runs out first: it limits you.',
        show('s1', { at: 'enough for five' }), show('s2', { at: 'runs out first' }), T('The ingredient that runs out first is the **limiting reagent**')),
      B('Percent yield compares what we really got with the most we could possibly have made. In real labs some product is always lost.',
        M('\\%\\ \\text{yield} = \\frac{\\text{actual}}{\\text{theoretical maximum}} \\times 100')),
      B('A puzzle. We have 30 millilitres of glycol and only 25 of nitrobenzene. Is glycol the one in excess? Pause and guess.',
        Box('warn', 'Puzzle', 'more mL of {orange|glycol} than {blue|nitrobenzene}. Is glycol in **excess**?', { to: 'R' }), pause(5)),
    ),
    S('The big idea', 'wide',
      B('Not necessarily. Recipes count molecules, not millilitres or grams. And this recipe needs twice as many glycol molecules as nitrobenzene molecules.',
        Box('idea', 'The big idea', '**Compare moles ÷ recipe numbers, never millilitres or grams. The smallest runs out first.**')),
      B('The plan: one, millilitres to grams with the density. Two, grams to moles. Three, divide by the recipe numbers to find the limiting reagent. Four, the maximum product. Five, the percent yield.',
        T('**Plan:** ① mL → g ② g → mol ③ ÷ coefficients → limiting ④ maximum product ⑤ % yield')),
    ),
    S('Steps 1–2 of 5 · From millilitres to moles', 'wide',
      B('Density tells us how many grams one millilitre weighs. Mass equals density times volume. Nitrobenzene: 25 times 1.20 is 30.0 grams. Pause and do the glycol.',
        M('m = d \\times V: \\quad \\blue{25 \\times 1.20 = 30.0\\ \\text{g}} \\qquad \\orange{30 \\times 1.12 = \\ ?}'), pause(4)),
      B('33.6 grams of glycol.',
        M('\\orange{30 \\times 1.12 = 33.6\\ \\text{g}}')),
      B('Now moles, mass over molar mass. Nitrobenzene, C6H5NO2, has a molar mass of 123.11. The glycol, C6H14O4, has 150.17.',
        Table([['', 'molar mass (g/mol)', 'moles'], ['{blue|$\\ce{C6H5NO2}$}', '$6(12.01) + 5(1.008) + 14.01 + 2(16.00) = 123.11$', '{blue|$30.0 / 123.11 = 0.2437$}'],
          ['{orange|$\\ce{C6H14O4}$}', '$6(12.01) + 14(1.008) + 4(16.00) = 150.17$', '{orange|$33.6 / 150.17 = 0.2237$}']])),
    ),
    S('Step 3 of 5 · Which one runs out first?', 'wide',
      B('So far: 0.2437 moles of nitrobenzene and 0.2237 of glycol. Now divide each by its number in the recipe: two for nitrobenzene, four for the glycol. Pause and try it.',
        M('\\blue{\\frac{0.2437}{2} = \\ ?} \\qquad \\orange{\\frac{0.2237}{4} = \\ ?}'), pause(5)),
      B('Nitrobenzene: 0.122. Glycol: 0.0559. The glycol’s number is smaller, so the glycol runs out first. It’s the limiting reagent, even though we had more millilitres of it.',
        M('\\blue{0.122} \\quad > \\quad \\orange{0.0559}\\ \\Rightarrow\\ \\orange{\\ce{C6H14O4} \\text{ is limiting}}', { id: 'lim' }), hl('lim', { at: 'runs out first', hold: 5 })),
      B('That number, 0.0559, is how many times we can run the recipe.',
        Box('idea', 'Meaning', '$0.0559$ mol = how many times the recipe can run before the {orange|glycol} is used up')),
    ),
    S('Steps 4–5 of 5 · Maximum product and yield', 'wide',
      B('Each run of the recipe makes one product molecule, so the maximum is 0.0559 moles of product. Its molar mass is twice that of C6H5N: two times 91.11, which is 182.22. So the maximum, the theoretical yield, is 10.19 grams.',
        M('\\purple{n} = \\frac{0.2237}{4} = 0.05593\\ \\text{mol} \\qquad \\purple{m} = 0.05593 \\times 182.22 = \\purple{10.19\\ \\text{g}}')),
      B('First, estimate: we got 7.45 grams out of about 10. Roughly what percent is that? Pause.',
        T('$7.45$ out of about $10$ g ≈ ? %'), pause(4)),
      B('About three quarters. Exactly: 7.45 over 10.19, times a hundred, is 73 percent.',
        Box('answer', 'Result', '{green|$\\%\\ \\text{yield} = \\dfrac{7.45}{10.19} \\times 100 = 73\\,\\%$}', { id: 'r' }), hl('r', { at: '73 percent', hold: Infinity })),
    ),
    S('Answer and sense check', 'split',
      B('73 percent: option D.',
        Opts(OPTS, { id: 'c', cols: 1 }), pick('c-D', { at: 'option D' }), strike('c-A', { at: 'option D' }), strike('c-B', { at: 'option D' }), strike('c-E', { at: 'option D' })),
      B('Sense check: below a hundred percent, as a real reaction must be, and close to our three quarters estimate. A hundred percent, option C, would mean no losses at all.',
        strike('c-C', { at: 'A hundred percent' }), List(['^^✓^^ below 100 %', '^^✓^^ ≈ ¾, as estimated'], { to: 'R' })),
      B('The trap: picking the limiting reagent by millilitres or grams. If you wrongly used nitrobenzene, you’d get about 34 percent, which isn’t even an option.',
        Box('warn', 'Trap', 'judging by mL or grams. Using {blue|nitrobenzene} as limiting gives ≈ 34 %', { to: 'R' })),
    ),
    S('How to spot this type next time', 'wide',
      B('How do you spot this type? Amounts of two or more reactants are given, and they ask for the yield, the amount of product, or what is left over.',
        Box('rule', 'Clues', 'amounts of **two** reactants (g, mL with density, mol) · asks for **yield**, product, or excess')),
      B('The recipe: convert each reactant to moles. Divide by its coefficient. The smallest is limiting. Use it for the theoretical yield, then actual over theoretical.',
        Table([['', 'Recipe'], ['1', 'mL × density → g; g ÷ molar mass → mol'], ['2', 'mol ÷ coefficient: **smallest = limiting**'], ['3', 'theoretical product from the limiting reagent'], ['4', '% yield = actual ÷ theoretical × 100']])),
    ),
    S('Your turn', 'wide',
      B('Your turn. Nitrogen and hydrogen make ammonia: N2 plus 3 H2 gives 2 NH3. From 28.0 grams of nitrogen and 9.0 grams of hydrogen, a chemist gets 30.0 grams of ammonia. What is the percent yield? Pause and solve it.',
        M('\\ce{N2 + 3H2 -> 2NH3}'), T('$28.0$ g $\\ce{N2}$ + $9.0$ g $\\ce{H2}$ → $30.0$ g $\\ce{NH3}$ obtained. **% yield?**'), pause(10)),
      B('Nitrogen: 28.0 over 28.02 is 1.00 mole, divided by one is 1.00. Hydrogen: 9.0 over 2.016 is 4.46 moles, divided by three is 1.49. Nitrogen is limiting. The maximum is two moles of ammonia, 34.06 grams. 30.0 over 34.06 is 88.1 percent.',
        M('\\ce{N2}: 1.00 \\div 1 = \\mathbf{1.00} \\qquad \\ce{H2}: 4.46 \\div 3 = 1.49 \\;\\Rightarrow\\; \\ce{N2} \\text{ limiting}'),
        M('2.00\\ \\text{mol} \\times 17.03 = 34.06\\ \\text{g} \\;\\Rightarrow\\; \\frac{30.0}{34.06} = \\mathbf{88.1\\,\\%}')),
    ),
    S('Recap: say it back', 'wide',
      B('Test yourself out loud. What is a limiting reagent? How do you find it? And what is percent yield? Pause.',
        List(['**1.** What is a limiting reagent?', '**2.** How do you find it?', '**3.** What is percent yield?']), pause(7)),
      B('The reactant that runs out first. Divide moles by the recipe numbers and take the smallest. And actual over theoretical, times a hundred.',
        List(['**1.** the one that runs out first', '**2.** moles ÷ coefficient: smallest', '**3.** actual ÷ theoretical × 100'])),
      B('In one line: compare moles divided by recipe numbers, never millilitres or grams.',
        Box('idea', 'In one line', '**Compare moles ÷ recipe numbers, never millilitres or grams.**')),
    ),
  ],
};
