// Bundles index.html + styles.css + app.js into one self-contained file: dist/papercue.html
// Usage: node build.mjs        (Node 18 or newer, no packages to install)
//
// You only need the single file to share it as one attachment or to publish it as a
// claude.ai artifact. Netlify and GitHub Pages can serve this folder as it is.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const here = (name) => new URL("./" + name, import.meta.url);
const html = readFileSync(here("index.html"), "utf8");
const css = readFileSync(here("styles.css"), "utf8");
const js = readFileSync(here("app.js"), "utf8");

const CSS_TAG = '<link rel="stylesheet" href="styles.css">';
const JS_TAG = '<script src="app.js"></script>';
if (!html.includes(CSS_TAG) || !html.includes(JS_TAG)) {
  console.error("index.html must still contain:\n  " + CSS_TAG + "\n  " + JS_TAG);
  process.exit(1);
}
if (js.includes("</script")) {
  console.error('app.js contains "</script", which would end the inlined script early. Split that string, e.g. "</scr" + "ipt>".');
  process.exit(1);
}

const out = html
  .replace(CSS_TAG, () => "<style>\n" + css + "\n</style>")
  .replace(JS_TAG, () => "<script>\n" + js + "\n</script>");

mkdirSync(here("dist"), { recursive: true });
writeFileSync(here("dist/papercue.html"), out);
console.log("Built dist/papercue.html (" + Math.round(out.length / 1024) + " KB)");
