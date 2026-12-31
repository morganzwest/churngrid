import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, it } from 'vitest';

const ui = resolve(import.meta.dirname, '../src');
const app = resolve(import.meta.dirname, '../../../apps/console/app');
const read = (file: string) => readFileSync(file, 'utf8');
const NAMED = /^(?:im|ex)port (?!type )\{([^}]*)\} from '([^']+)';/gm;
/** The names that a file takes from others, or hands on, and the file that each is from. Types are gone by then. */
const taken = (file: string) =>
  [...read(file).matchAll(NAMED)].flatMap(([, names = '', from = '']) =>
    names
      .split(',')
      .map((name) => name.trim().replace(/ as .*/, ''))
      .filter((name) => name && !name.startsWith('type '))
      .map((name) => ({ name, from: from.startsWith('.') ? resolve(dirname(file), from) : from })),
  );
const inUi = new Map(taken(`${ui}/index.ts`).map(({ name, from }) => [name, from]));

/**
 * What a page of the server takes from a file for the browser is only a reference there. For a component that is right.
 * Any other value keeps its element waiting for a script, and in `<head>` React then loses its place and draws the whole
 * page again, without the chosen colours.
 */
it('gives the server nothing but components out of files for the browser', () => {
  const pages = globSync(`${app}/**/{page,layout,not-found}.tsx`).filter((f) => !read(f).startsWith("'use client'"));
  expect(pages.length).toBeGreaterThan(30);
  const fromUi = pages.flatMap(taken).filter(({ from }) => from === '@churngrid/ui');
  expect(fromUi.filter(({ name }) => !inUi.has(name))).toEqual([]);
  const given = pages.flatMap((page) =>
    taken(page)
      .map(({ name, from }) => ({ name, from: from === '@churngrid/ui' ? (inUi.get(name) ?? '') : from }))
      .filter(({ name, from }) => from.startsWith(resolve(ui, '../../..')) && !/^[A-Z][a-z]/.test(name))
      .filter(({ from }) => read(from).startsWith("'use client'"))
      .map(({ name }) => `${name} in ${page.slice(app.length + 1).replaceAll('\\', '/')}`),
  );
  expect(given).toEqual([]);
});
