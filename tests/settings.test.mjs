/**
 * Cross-checks the settings dialog against the tables that read it.
 *
 * app.js fills and reads the dialog from SETTINGS_BOOLS / SETTINGS_NUMBERS.
 * A key declared in one place but missing in the other fails silently — the
 * dialog opens, the switch simply is not there, and nothing complains. That is
 * how an indicator option goes missing without a single test turning red, so
 * the two lists are compared here.
 *
 * Run: node tests/settings.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const app = readFileSync(resolve(ROOT, 'assets/js/app.js'), 'utf8');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/* Inputs that exist in the dialog's form. */
const dialogInputs = new Set([...html.matchAll(/<input[^>]*name="([^"]+)"/g)].map((m) => m[1]));

/* Keys the app declares. */
const boolBlock = /const SETTINGS_BOOLS = \[([\s\S]*?)\];/.exec(app);
const numBlock = /const SETTINGS_NUMBERS = \{([\s\S]*?)\n\};/.exec(app);
check('SETTINGS_BOOLS table found', Boolean(boolBlock));
check('SETTINGS_NUMBERS table found', Boolean(numBlock));

const bools = boolBlock ? [...boolBlock[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map((m) => m[1]) : [];
const nums = numBlock ? [...numBlock[1].matchAll(/^\s*([A-Za-z0-9_]+):/gm)].map((m) => m[1]) : [];

check('boolean switches declared', bools.length > 20, `${bools.length}`);
check('numeric inputs declared', nums.length > 8, `${nums.length}`);

const missingBools = bools.filter((k) => !dialogInputs.has(k));
const missingNums = nums.filter((k) => !dialogInputs.has(k));
check('every declared switch has a checkbox in Settings', missingBools.length === 0, missingBools.join(', '));
check('every declared number has an input in Settings', missingNums.length === 0, missingNums.join(', '));

/* Checkboxes in the dialog must be declared, or they are dead markup that
   silently does nothing when saved. Attribute order varies in the markup, so
   match whole tags and inspect them rather than assuming `type` comes first. */
const checkboxNames = [...html.matchAll(/<input\b[^>]*>/g)]
  .map((m) => m[0])
  .filter((tag) => /type="checkbox"/.test(tag))
  .map((tag) => /name="([^"]+)"/.exec(tag))
  .filter(Boolean)
  .map((m) => m[1]);
const undeclared = checkboxNames.filter((k) => !bools.includes(k));
check('every checkbox is read back on save', checkboxNames.length > 20 && undeclared.length === 0, undeclared.join(', ') || `${checkboxNames.length} checkboxes`);

/* Defaults in the markup match the ones in DEFAULT_SETTINGS, so a fresh
   install behaves like the recommended defaults. */
const defaults = /const DEFAULT_SETTINGS = \{([\s\S]*?)\n\};/.exec(app);
check('DEFAULT_SETTINGS found', Boolean(defaults));
if (defaults) {
  for (const k of bools) {
    const m = new RegExp(`\\b${k}:\\s*(true|false)`).exec(defaults[1]);
    if (!m) {
      check(`default declared for ${k}`, false);
      continue;
    }
    const markup = new RegExp(`name="${k}"[^>]*type="checkbox"[^>]*(checked)?|type="checkbox"[^>]*name="${k}"[^>]*(checked)?`).exec(html);
    const markupChecked = Boolean(markup && /checked/.test(markup[0]));
    check(`default for ${k} matches the dialog`, String(markupChecked) === m[1], `app ${m[1]} vs dialog ${markupChecked}`);
  }
}

/* ── Scoping ─────────────────────────────────────────────────────── */

/* The dialog is filtered by panel. Every group of inputs has to name one, and
   the scope names have to be the ones the pane gears ask for — a typo in
   `data-scope` would silently drop that group from every local dialog. */
const SCOPE_IDS = ['price', 'macd', 'regime', 'div', 'data'];
const form = /<form id="settings-form"[\s\S]*?<\/form>/.exec(html);
check('the settings form is found', Boolean(form));
const formHtml = form ? form[0] : '';
const fieldsets = [...formHtml.matchAll(/<fieldset([^>]*)>/g)].map((m) => m[1]);
const scopes = fieldsets.map((attrs) => /data-scope="([^"]+)"/.exec(attrs)?.[1] || '');
check('every settings group is scoped', fieldsets.length > 10 && scopes.every(Boolean), `${fieldsets.length} groups`);
check('every scope names a real panel', scopes.every((s) => SCOPE_IDS.includes(s)), [...new Set(scopes)].join(','));
check('all five scopes are used', SCOPE_IDS.every((s) => scopes.includes(s)), SCOPE_IDS.filter((s) => !scopes.includes(s)).join(',') || 'all present');
check('the quote key and history are global-only', (() => {
  const around = (name) => {
    const i = formHtml.indexOf(`name="${name}"`);
    if (i < 0) return '';
    return [...formHtml.slice(0, i).matchAll(/<fieldset data-scope="([^"]+)">/g)].pop()?.[1] || '';
  };
  return around('tdKey') === 'data' && around('historyBars') === 'data';
})());

/* Each panel that has settings has a gear that opens its own scope. */
for (const [id, scope] of [['price-settings', 'price'], ['macd-settings', 'macd'], ['regime-settings', 'regime'], ['div-settings', 'div']]) {
  check(`the ${scope} panel has its own gear`, new RegExp(`id="${id}"`).test(html));
}
check('the toolbar gear is separate from the panel gears', /id="settings-btn"/.test(html) && /id="settings-all"/.test(html));

/* Every input belongs to a scoped group, so no field can fall out of both the
   global and the local view. */
const inputPositions = [...formHtml.matchAll(/<input[^>]*name="([^"]+)"/g)].map((m) => m.index);
const fieldsetPositions = [...formHtml.matchAll(/<fieldset data-scope="([^"]+)">/g)].map((m) => ({ at: m.index, scope: m[1] }));
const unscoped = [...formHtml.matchAll(/<input[^>]*name="([^"]+)"/g)].filter((m) => {
  const owner = fieldsetPositions.filter((f) => f.at < m.index).pop();
  return !owner;
});
check('no input sits outside a scoped group', unscoped.length === 0, unscoped.map((m) => m[1]).join(', '));

console.log(`\n${failures ? `FAILURES: ${failures}` : 'settings tests passed'}`);
process.exit(failures ? 1 : 0);
