// KaTeX as the app uses it. It is a plain script (about half the bytes of katex.mjs, which has no minified build) that runs after
// the app's own code (index.html), so a page without maths does not wait for it. A formula asked for before it is here stands
// as its source until it comes.
const waiting = [];
export function setMath(src, el, options) {
  if (globalThis.katex) return void globalThis.katex.render(src, el, options);
  el.textContent = src;
  waiting.push([src, el, options]);
}
addEventListener('load', () => { for (const formula of waiting.splice(0)) globalThis.katex?.render(...formula); });
