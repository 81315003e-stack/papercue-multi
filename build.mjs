// Bundles standalone single-file HTML builds into dist/:
//   - dist/papercue.html     (index.html + styles.css + audio-core.js + app.js)
//   - dist/papercue-emi.html (emi.html   + styles.css + audio-core.js + emi.js)
// Usage: node build.mjs        (Node 18 or newer, no packages to install)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const here = (name) => new URL("./" + name, import.meta.url);
const css = readFileSync(here("styles.css"), "utf8");
const audioCore = readFileSync(here("audio-core.js"), "utf8");

function bundle(htmlFile, jsFile, outFile) {
  const html = readFileSync(here(htmlFile), "utf8");
  const js = readFileSync(here(jsFile), "utf8");

  const CSS_TAG = '<link rel="stylesheet" href="styles.css">';
  const AUDIO_TAG = '<script src="audio-core.js"></script>';
  const JS_TAG = `<script src="${jsFile}"></script>`;

  if (!html.includes(CSS_TAG) || !html.includes(AUDIO_TAG) || !html.includes(JS_TAG)) {
    console.error(`${htmlFile} must contain:\n  ${CSS_TAG}\n  ${AUDIO_TAG}\n  ${JS_TAG}`);
    process.exit(1);
  }
  for (const [name, src] of [["audio-core.js", audioCore], [jsFile, js]]) {
    if (src.includes("</script")) {
      console.error(`${name} contains "</script", which would end the inlined script early.`);
      process.exit(1);
    }
  }

  const out = html
    .replace(CSS_TAG, () => "<style>\n" + css + "\n</style>")
    .replace(AUDIO_TAG, () => "<script>\n" + audioCore + "\n</script>")
    .replace(JS_TAG, () => "<script>\n" + js + "\n</script>");

  mkdirSync(here("dist"), { recursive: true });
  writeFileSync(here("dist/" + outFile), out);
  console.log(`Built dist/${outFile} (${Math.round(out.length / 1024)} KB)`);
}

bundle("index.html", "app.js", "papercue.html");
bundle("emi.html", "emi.js", "papercue-emi.html");
