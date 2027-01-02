// Looks for the words of one question in what every question shows. A workspace may ask which accounts pay late or which
// deals are lost, and then no screen, email or message may speak of clients that leave, or call a deal "who" (FR-29).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';

const FIXED =
  /\b(clients?|customers?)\b|\bchurn(ed|ing|s)?\b|\b(may|might|will) leave\b|\b(who|that|have|has) (left|stayed)\b/i;
/** What is written around the words that a question gives. */
const AROUND = [
  { is: /\bwho(m| are)?\s+\$?\{[^{}]*\b(past|stay|will)\}/g, say: 'Say “that” instead of “who”' },
  {
    is: /\b(one|has|noun\}|aOf\([^()]*\)\}) (that )?\$?\{[^{}]*\b(past|stay)\}/g,
    say: 'Speak of several, as “were lost” only fits those',
  },
  { is: /(?<![Ww]ill )\b[Tt]hey (do not )?\$?\{[^{}]*\bwill\}/g, say: 'Say “it happens”, as “they be lost” is wrong' },
  { is: /\b[Aa]n?\s+\$?\{[^{}]*\bnoun\}/g, say: 'Use aOf(), for “an account”' },
];
/** Where these words mean something else, or belong there. */
const MAY = [
  // OAuth, and what Next.js calls a part that runs in the browser
  [/./, /client (ID|secret)|^use client$/i],
  // A person that goes from an organisation
  [/./, /^(You|They) have left /],
  // Before anybody has signed in there is no question yet
  [/^apps\/console\/app\/\(people\)\/layout\.tsx$/, /./],
  // Only for whoever develops ChurnGrid
  [/^apps\/console\/app\/components\//, /./],
  // An example of the name of a table, and somebody who is asked about by a system that knows the words
  [/^apps\/console\/lib\/guide\.tsx$/, /such as Clients\. Rows/],
  // The words that the first question begins with, and the dictionary
  [/^packages\/contract\/src\/(settings|words)\.ts$/, /./],
];

const root = join(import.meta.dirname, '..');
const files = (folder) =>
  readdirSync(join(root, folder), { withFileTypes: true }).flatMap((f) => {
    const path = `${folder}/${f.name}`;
    if (f.isDirectory()) return f.name === '.next' ? [] : files(path);
    return /\.tsx?$/.test(f.name) ? [path] : [];
  });
const packages = readdirSync(join(root, 'packages')).filter((p) => p !== 'testing');
const found = [];
// The compiler is a program of its own, which reads the code for us
const compiler = new API({ cwd: root });
for (const path of ['apps/console/app', 'apps/console/lib', 'apps/api/src']
  .concat(packages.map((p) => `packages/${p}/src`))
  .flatMap(files)) {
  const code = readFileSync(join(root, path), 'utf8');
  const parsed = compiler.createSourceFile(path, code);
  const source = parsed.sourceFile;
  const add = (at, text, say) => {
    const { line } = source.getLineAndCharacterOfPosition(at);
    if (!MAY.some(([where, what]) => where.test(path) && what.test(text)))
      found.push(`${path}:${line + 1}  ${say}: ${text.trim().replace(/\s+/g, ' ')}`);
  };
  const look = (node) => {
    const text =
      ts.isJsxText(node) ||
      ts.isStringLiteralLikeNode(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isTemplateHead(node)
        ? node.text
        : '';
    // A name in the code, a path or a column has no spaces around it, and a route begins with how it is asked
    const reads = ts.isJsxText(node) || (/\s/.test(text.trim()) && !/^(GET|POST) \//.test(text));
    if (reads && FIXED.test(text)) add(node.getStart(), text, 'Use the words of the question');
    node.forEachChild(look);
  };
  look(source);
  parsed.dispose();
  for (const { is, say } of AROUND) for (const m of code.matchAll(is)) add(m.index, m[0], say);
}
compiler.close();
if (found.length > 0) {
  console.error(found.join('\n'));
  process.exit(1);
}
