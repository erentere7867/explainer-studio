// KaTeX (+ mhchem's \ce) as one module. index.html loads the minified builds as deferred classic scripts, which run
// before any module, so this hands their global to the app: about half the bytes of katex.mjs, which has no minified build.
export default globalThis.katex;
