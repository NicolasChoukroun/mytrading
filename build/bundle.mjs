/**
 * Builds MyTrading.html — one self-contained file that works when
 * double-clicked (file://), with no server and no network assets.
 *
 * The source stays as plain ES modules. This is a deliberately small,
 * deterministic bundler rather than a general one: the module graph is fixed
 * and every import is a static named import, so each module becomes an IIFE
 * that returns its exports, and imports become destructuring from those
 * namespaces.
 *
 *   node build/bundle.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, basename } from 'node:path';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

/* Modules in dependency order. */
const MODULES = [
  ['indicators.js', 'ind', './assets/js/indicators.js'],
  ['i18n-fr.js', 'i18nfr', './assets/js/i18n-fr.js'],
  ['i18n-es.js', 'i18nes', './assets/js/i18n-es.js'],
  ['i18n-de.js', 'i18nde', './assets/js/i18n-de.js'],
  ['i18n-pt.js', 'i18npt', './assets/js/i18n-pt.js'],
  ['i18n-ru.js', 'i18nru', './assets/js/i18n-ru.js'],
  ['i18n-zh.js', 'i18nzh', './assets/js/i18n-zh.js'],
  ['i18n-ja.js', 'i18nja', './assets/js/i18n-ja.js'],
  ['i18n-hi.js', 'i18nhi', './assets/js/i18n-hi.js'],
  ['i18n-th.js', 'i18nth', './assets/js/i18n-th.js'],
  ['i18n-ar.js', 'i18nar', './assets/js/i18n-ar.js'],
  ['i18n.js', 'i18n', './assets/js/i18n.js'],
  ['scripts-nikko.js', 'sn', './assets/js/scripts-nikko.js'],
  ['momentum-nikko.js', 'mom', './assets/js/momentum-nikko.js'],
  ['regime-radar.js', 'reg', './assets/js/regime-radar.js'],
  ['supertrend.js', 'st', './assets/js/supertrend.js'],
  ['volume-profile.js', 'vp', './assets/js/volume-profile.js'],
  ['vwap.js', 'vwap', './assets/js/vwap.js'],
  ['layout.js', 'lay', './assets/js/layout.js'],
  ['drawings.js', 'drw', './assets/js/drawings.js'],
  ['divergence-overlay.js', 'dov', './assets/js/divergence-overlay.js'],
  ['overlay-primitive.js', 'ovp', './assets/js/overlay-primitive.js'],
  ['store.js', 'store', './assets/js/store.js'],
  ['feed.js', 'feed', './assets/js/feed.js'],
  ['app.js', 'app', './assets/js/app.js'],
];

// Imports are written relative to assets/js, e.g. './indicators.js'.
const byPath = new Map(MODULES.map(([file, ns]) => [`./${file}`, ns]));
const problems = [];

const EXPORT_PATTERNS = [
  /export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g,
  /export\s+(?:const|let)\s+([A-Za-z0-9_$]+)/g,
  /export\s+class\s+([A-Za-z0-9_$]+)/g,
];

function collectExports(source) {
  const names = [];
  for (const re of EXPORT_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source))) names.push(m[1]);
  }
  return [...new Set(names)];
}

// Every module's export list is needed before imports can be validated.
const exportsById = new Map(MODULES.map(([file, , path]) => [path, new Set(collectExports(read(path)))]));

function transform(source, path) {
  let out = source;

  // Static named imports -> destructuring from the dependency namespace.
  out = out.replace(/import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/g, (m, names, from) => {
    const ns = byPath.get(from);
    if (!ns) {
      problems.push(`${path}: unresolved import "${from}"`);
      return m;
    }
    if (/\bas\b/.test(names)) problems.push(`${path}: aliased imports are not supported by this bundler`);
    const wanted = names
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.split(/\s+as\s+/)[0].trim());
    const provided = exportsById.get(`./assets/js/${from.replace('./', '')}`);
    if (provided) {
      for (const name of wanted) {
        if (!provided.has(name)) problems.push(`${path}: "${name}" is not exported by ${from}`);
      }
    }
    return `const { ${wanted.join(', ')} } = __m_${ns};`;
  });

  out = out.replace(/export\s+(?=(?:async\s+)?function|const|let|class)/g, '');
  out = out.replace(/export\s+default\s+/g, () => {
    problems.push(`${path}: default exports are not supported by this bundler`);
    return '';
  });

  if (/^\s*(import|export)\s/m.test(out)) problems.push(`${path}: import/export survived the transform`);

  return { body: out, names: collectExports(source) };
}

/* Every module must parse before it is inlined. A single missing brace once
   produced a "successful" build whose script threw on load — a static page
   that looked like a network failure. `node --check` catches that class of
   mistake in under a second. */
for (const [file, , path] of MODULES) {
  try {
    execFileSync(process.execPath, ['--check', resolve(ROOT, path)], { stdio: 'pipe' });
  } catch (err) {
    console.error(`Bundle failed: ${file} does not parse\n${String(err.stderr || err.message)}`);
    process.exit(1);
  }
}

let bundle = "/* bundle:start */\n(function () {\n'use strict';\n";
for (const [file, ns, path] of MODULES) {
  const { body, names } = transform(read(path), path);
  bundle += `\n/* ---- ${basename(file)} ---- */\n`;
  bundle += `const __m_${ns} = (function () {\n${body}\nreturn { ${names.join(', ')} };\n})();\n`;
}
bundle += '\n})();\n/* bundle:end */\n';

if (problems.length) {
  console.error('Bundle failed:\n  ' + problems.join('\n  '));
  process.exit(1);
}

/* Assemble the HTML: inline CSS, vendor library and the bundle. */
let html = read('index.html');
// Order matters: skins.css defines the palette, app.css consumes it.
const CSS_FILES = ['assets/css/skins.css', 'assets/css/app.css'];
const css = CSS_FILES.map((f) => read(f)).join('\n');
const vendor = read('assets/js/vendor/lightweight-charts.standalone.production.js');

const cssTag = CSS_FILES.map((f) => `<link rel="stylesheet" href="${f}" />`).join('\n');
const jsTag = '<script type="module" src="assets/js/app.js"></script>';
if (!html.includes(cssTag)) {
  console.error(`index.html no longer contains both stylesheet links`);
  process.exit(1);
}
if (!html.includes(jsTag)) {
  console.error(`index.html no longer contains ${jsTag}`);
  process.exit(1);
}

html = html.replace(cssTag, () => `<style>\n${css}\n</style>`);
// Nothing may still point at a local stylesheet: the file has to work from
// file://, where a relative <link> is a dead end.
if (/<link[^>]+href="assets\//.test(html)) {
  console.error('a stylesheet link survived inlining');
  process.exit(1);
}

// The guide's figures are files on disk for the multi-file build and data
// URLs in the single-file build, for the same reason as the CSS.
html = html.replace(/<img\b([^>]*?)src="(assets\/img\/[^"]+)"([^>]*)>/g, (tag, before, path, after) => {
  const buf = readFileSync(resolve(ROOT, path));
  const mime = path.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  return `<img${before}src="data:${mime};base64,${buf.toString('base64')}"${after}>`;
});
if (/<img\b[^>]+src="assets\//.test(html)) {
  console.error('an image src survived inlining');
  process.exit(1);
}
html = html.replace(
  jsTag,
  () =>
    `<script data-vendor="lightweight-charts">\n${vendor}\n</script>\n` +
    `<script data-app="bundle">\n${bundle}</script>`,
);

/* The build id: a hash of everything that went into the page, so an identical
   rebuild keeps the same id and open tabs do not reload for nothing. It goes in
   the <meta name="build"> tag the app polls version.json against; a deploy
   copies it out of this file into that version.json. */
const buildId = createHash('sha256')
  .update(read('index.html'))
  .update(css)
  .update(vendor)
  .update(bundle)
  .digest('hex')
  .slice(0, 12);
if (!html.includes('<meta name="build"')) {
  console.error('index.html no longer carries the <meta name="build"> tag');
  process.exit(1);
}
html = html.replace(/(<meta name="build" content=")[^"]*(")/, `$1${buildId}$2`);

writeFileSync(resolve(ROOT, 'MyTrading.html'), html);
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
console.log(`MyTrading.html written — ${kb(Buffer.byteLength(html))} (vendor ${kb(Buffer.byteLength(vendor))}, bundle ${kb(Buffer.byteLength(bundle))})`);
