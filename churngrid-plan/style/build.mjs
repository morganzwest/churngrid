// Puts the page together with the prototype's own controls: node style/build.mjs <folder>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const [out] = process.argv.slice(2), here = new URL('.', import.meta.url), at = (p) => new URL(p, here);
mkdirSync(`${out}/kit`, { recursive: true });
const css = readFileSync(at('../prototype/styles.css'), 'utf8');
const vars = (start) => { const i = css.indexOf(start); return css.slice(i + start.length, css.indexOf('}', i)); };
const scopes = `[data-scope=light]{${vars(':root{')}}\n[data-scope=dark]{${vars(':root[data-theme=dark]{')}}`;
writeFileSync(`${out}/page.css`, readFileSync(at('page.css'), 'utf8').replace('/*SCOPES*/', scopes));
for (const f of ['index.html', 'page.js']) cpSync(at(f), `${out}/${f}`);
cpSync(at('../prototype/styles.css'), `${out}/kit/styles.css`);
for (const f of ['icons', 'ui', 'controls', 'charts']) cpSync(at(`../prototype/js/${f}.js`), `${out}/kit/${f}.js`);
