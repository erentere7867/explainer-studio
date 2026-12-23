export const ELEMENT_NAMES = Object.fromEntries((
  'H hydrogen,He helium,Li lithium,Be beryllium,B boron,C carbon,N nitrogen,O oxygen,' +
  'F fluorine,Ne neon,Na sodium,Mg magnesium,Al aluminium,Si silicon,P phosphorus,S sulfur,Cl chlorine,Ar argon,K potassium,' +
  'Ca calcium,Sc scandium,Ti titanium,V vanadium,Cr chromium,Mn manganese,Fe iron,Co cobalt,Ni nickel,Cu copper,Zn zinc,' +
  'Ga gallium,Ge germanium,As arsenic,Se selenium,Br bromine,Kr krypton,Rb rubidium,Sr strontium,Y yttrium,Zr zirconium,' +
  'Nb niobium,Mo molybdenum,Tc technetium,Ru ruthenium,Rh rhodium,Pd palladium,Ag silver,Cd cadmium,In indium,Sn tin,' +
  'Sb antimony,Te tellurium,I iodine,Xe xenon,Cs caesium,Ba barium,La lanthanum,Ce cerium,Pr praseodymium,Nd neodymium,' +
  'Pm promethium,Sm samarium,Eu europium,Gd gadolinium,Tb terbium,Dy dysprosium,Ho holmium,Er erbium,Tm thulium,' +
  'Yb ytterbium,Lu lutetium,Hf hafnium,Ta tantalum,W tungsten,Re rhenium,Os osmium,Ir iridium,Pt platinum,Au gold,' +
  'Hg mercury,Tl thallium,Pb lead,Bi bismuth,Po polonium,At astatine,Rn radon,Fr francium,Ra radium,Th thorium,' +
  'U uranium,Pu plutonium'
).split(',').map((x) => x.split(' ')));

const NUM_W = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
export const inWords = (n) => (n < 20 ? NUM_W[n]
  : n < 100 ? `${TENS[Math.floor(n / 10) - 2]}${n % 10 ? `-${NUM_W[n % 10]}` : ''}`
    : String(n).split('').map((d) => NUM_W[d]).join(' '));

const FORMULA_NAMES = Object.fromEntries((
  'H2O water,CO2 carbon dioxide,O2 oxygen,O3 ozone,H2 hydrogen,N2 nitrogen,Cl2 chlorine,F2 fluorine,' +
  'Br2 bromine,I2 iodine,NaCl sodium chloride,KCl potassium chloride,HCl hydrochloric acid,HBr hydrobromic acid,HF hydrofluoric acid,' +
  'NaOH sodium hydroxide,KOH potassium hydroxide,H2SO4 sulfuric acid,HNO3 nitric acid,H3PO4 phosphoric acid,NH3 ammonia,CH4 methane,' +
  'C2H6 ethane,C3H8 propane,C4H10 butane,C2H4 ethene,C2H2 ethyne,C6H12O6 glucose,C2H5OH ethanol,CH3OH methanol,CH3COOH acetic acid,' +
  'CaCO3 calcium carbonate,MgCO3 magnesium carbonate,Na2CO3 sodium carbonate,NaHCO3 sodium bicarbonate,CaO calcium oxide,' +
  'MgO magnesium oxide,Al2O3 aluminium oxide,Fe2O3 iron three oxide,KMnO4 potassium permanganate,K2Cr2O7 potassium dichromate,' +
  'MnO2 manganese dioxide,CaC2O4 calcium oxalate,H2C2O4 oxalic acid,Na2C2O4 sodium oxalate,H2O2 hydrogen peroxide,' +
  'NO2 nitrogen dioxide,N2O nitrous oxide,SO2 sulfur dioxide,SO3 sulfur trioxide,AgCl silver chloride,AgNO3 silver nitrate,' +
  'BaSO4 barium sulfate,CuSO4 copper sulfate,Mg(NO3)2 magnesium nitrate,Ca(OH)2 calcium hydroxide,NH4Cl ammonium chloride,' +
  'MgCl2 magnesium chloride,CaCl2 calcium chloride,FeCl3 iron three chloride,H2CO3 carbonic acid,' +
  'H^+ hydrogen ion,H3O^+ hydronium,OH^- hydroxide,Cl^- chloride,F^- fluoride,Br^- bromide,I^- iodide,Na^+ sodium ion,' +
  'K^+ potassium ion,Ag^+ silver ion,Ca^2+ calcium ion,Mg^2+ magnesium ion,NH4^+ ammonium,NO3^- nitrate,NO2^- nitrite,' +
  'SO4^2- sulfate,SO3^2- sulfite,CO3^2- carbonate,HCO3^- bicarbonate,PO4^3- phosphate,C2O4^2- oxalate,MnO4^- permanganate,' +
  'Cr2O7^2- dichromate,CrO4^2- chromate,ClO3^- chlorate,ClO4^- perchlorate,ClO^- hypochlorite,CN^- cyanide,O^2- oxide,S^2- sulfide'
).split(',').map((x) => [x.slice(0, x.indexOf(' ')), x.slice(x.indexOf(' ') + 1)]));

export const SUB = '₀₁₂₃₄₅₆₇₈₉', SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
export const SUP_MAP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻' };
/** Powers typed in plain text, as they are read: 10^-9 → 10⁻⁹, x^2 → x². */
export const raised = (s) => String(s).replace(/(?<=[\w)])\^\(?([-−+]?\d+)\)?/g, (_, p) => [...p].map((c) => SUP_MAP[c]).join(''));
export const SUP_REV = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+' };
export const SUB_REV = Object.fromEntries([...SUB].map((c, i) => [c, String(i)]));
const FORMULA = /(?<![\w(^])([A-Z][a-z]?(?:[A-Z][a-z]?|[0-9₀-₉]+|\((?:[A-Z][a-z]?[0-9₀-₉]*)+\)[0-9₀-₉]*)*)(\^?[0-9⁰¹²³⁴-⁹]*[+\-−⁺⁻](?![\w(]))?(?![\w(₀-₉⁰¹²³⁴-⁹])/g;

export const shownText = (say) => say.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$1');
export const spokenText = (say) => say.replace(/\[\[([^|\]]*)\|([^\]]*)\]\]/g, '$2');
export const mapSpoken = (s, fn) => s.split(/(\[\[[^\]]*\]\])/).map((p) => (p.startsWith('[[') ? p : fn(p))).join('');

export function spokenFormula(token, body, charge = '') {
  const plain = [...body].map((c) => (SUB.includes(c) ? SUB.indexOf(c) : c)).join('');
  let sign = '', count = '';
  if (charge) {
    const c = [...charge].map((x) => (SUP.includes(x) ? SUP.indexOf(x) : x === '⁺' ? '+' : x === '⁻' || x === '−' ? '-' : x)).join('').replace('^', '');
    sign = c.at(-1); count = c.slice(0, -1);
  }
  const parts = plain.match(/[A-Z][a-z]?|\d+|[()]/g) || [];
  if (parts.join('') !== plain || !parts.every((p) => /\d|[()]/.test(p) || ELEMENT_NAMES[p])) return null;
  const els = parts.filter((p) => ELEMENT_NAMES[p]);
  let formula = plain;
  if (sign && !count && !/\^/.test(charge) && /\d$/.test(plain) && (els.length === 1 || !FORMULA_NAMES[`${plain}^${sign}`])) {
    const m = /^(.*?)(\d)$/.exec(plain);
    if (els.length === 1 || FORMULA_NAMES[`${m[1]}^${m[2]}${sign}`]) {
      formula = els.length === 1 ? els[0] : m[1];
      count = els.length === 1 ? plain.slice(els[0].length) : m[2];
    }
  }
  const key = sign ? `${formula}^${count}${sign}` : formula;
  if (FORMULA_NAMES[key]) return FORMULA_NAMES[key];
  const cw = sign ? `${count && count !== '1' ? `${inWords(Number(count))} ` : ''}${sign === '+' ? 'plus' : 'minus'}` : '';
  if (sign && els.length === 1 && formula === els[0]) return `${ELEMENT_NAMES[formula]} ${cw}`;
  if (els.length < 2 || /[()]/.test(formula) || !(/\d/.test(formula) || sign) || token !== `${body}${charge}`) return null;
  const said = formula.match(/[A-Z][a-z]?|\d+/g).map((p) => (/\d/.test(p) ? inWords(Number(p)) : [...p].join(' ').toUpperCase())).join(' ');
  return sign ? `${said} ${cw}` : said;
}

export function speakFormulas(say) {
  const changed = [];
  const out = mapSpoken(say, (p) => p.replace(FORMULA, (m, body, charge = '') => {
    if (!/[0-9₀-₉⁰¹²³⁴-⁹]/.test(m) && !charge && !(body.match(/[A-Z]/g)?.length > 1 && FORMULA_NAMES[body])) return m;
    const spoken = spokenFormula(m, body, charge);
    if (!spoken) return m;
    changed.push(m);
    return `[[${m}|${spoken}]]`;
  }));
  return { say: out, changed };
}

export function speakSymbols(plan) {
  const fixes = [];
  for (const b of plan.boards || []) for (const beat of b.beats || []) {
    if (typeof beat?.say !== 'string') continue;
    beat.say = mapSpoken(beat.say, (p) => p.replace(/\b([A-Z][a-z]?)-(\d{1,3})\b/g, (m, el, n) => {
      const name = ELEMENT_NAMES[el] || (/^[XZ]$/.test(el) && el);
      if (!name) return m;
      fixes.push(m);
      return `[[${m}|${name} ${n}]]`;
    }));
  }
  return fixes;
}

const SYMBOL_WORDS = {
  'π': 'pi', '∞': 'infinity', 'θ': 'theta', 'λ': 'lambda', 'μ': 'micro', 'µ': 'micro',
  'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'σ': 'sigma', 'ω': 'omega',
  '÷': 'divided by', '±': 'plus or minus', '≈': 'approximately', '≤': 'less than or equal to',
  '≥': 'greater than or equal to', '≠': 'not equal to', '→': 'gives', '⇒': 'gives', '←': 'from',
  '⇌': 'in equilibrium with', '√': 'square root of ', '²': 'squared', '³': 'cubed',
  '×': 'times', 'Δ': 'delta ', '∆': 'delta ', '°': 'degrees', '∑': 'sum of ', '∫': 'integral of ',
};

export const SPOKEN_SYMBOL = /(-?\d[\d.,]*)\s*°\s*C\b|°\s*C\b|[Δ∆×÷±≈≤≥≠→⇒←⇌√π∞θλμµαβγσω²³]/g;

export function spokenSymbol(m, n, offset, str) {
  if (n) return `[[${m}|${n} degrees Celsius]]`;
  if (/C$/.test(m)) return `[[${m}|degrees Celsius]]`;
  const prev = offset > 0 ? str[offset - 1] : '';
  const lead = prev && !/\s/.test(prev) && (m === '²' || m === '³' || (/[A-Za-z0-9]/.test(prev) && /[πθλμµαβγσω]/.test(m))) ? ' ' : '';
  return `[[${m}|${lead}${SYMBOL_WORDS[m]}]]`;
}

const POWER = { '²': 'squared', '³': 'cubed' };
const superWord = (c) => (c === '⁺' ? 'plus' : c === '⁻' ? 'minus' : NUM_W[SUP.indexOf(c)]);

/** Last resort for symbols the voice would read literally: each is shown as written and said in words. */
export const sayAloud = (say) => mapSpoken(say, (p) => p
  .replace(/([A-Za-z]*)([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)/g, (m, base, sup) => `[[${m}|${base ? `${base} ` : ''}${POWER[sup] || `${base ? 'to the ' : ''}${[...sup].map(superWord).join(' ')}`}]]`)
  .replace(/[A-Za-z]+[₀-₉][A-Za-z₀-₉]*/g, (m) => `[[${m}|${[...m].map((c) => (SUB.includes(c) ? ` ${SUB.indexOf(c)} ` : c)).join('').replace(/\s+/g, ' ').trim()}]]`)
  .replace(new RegExp(`[${Object.keys(SYMBOL_WORDS).filter((c) => !POWER[c]).join('')}]`, 'g'), (c) => `[[${c}|${SYMBOL_WORDS[c].trim()}]]`));

export const sayMarkup = (s) => mapSpoken(s, (p) => p
  .replace(/\{[a-z]+(?:#[\w-]+)?\|([^{}]*)\}/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/==([^=]+)==/g, '$1')
  .replace(/\$([\w .,%]+)\$/g, '$1'));

// "(smiling)"; not a point or an interval, which a sentence may start with: "(1, 0) is in the set".
export const STAGE_DIRECTION = /^\s*(?:\((?=[^)]*[A-Za-z]{3})[^)]{1,40}\)|\[(?=[^\]|]*[A-Za-z]{3})[^\]|]{1,40}\]|\*[^*]{1,40}\*)\s*[:,-]?\s*/;
export const VOICE_DIRECTION = /^\s*(?:say|read|speak)(?: (?:it|this|that|the following))?(?:,? (?:and )?(?:\w+ly|aloud|with (?:enthusiasm|energy|emphasis|feeling|a smile)|in an? [\w -]{1,25}(?:tone|voice)))+\s*:/i;
