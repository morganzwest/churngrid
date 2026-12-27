import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

export { expect, type Page };

/** Any test fails if the page reports an error, which includes anything the content policy refused. */
export const test = base.extend<{ quiet: undefined; expected: RegExp[]; address: string }>({
  // An answer such as 401 is written to the console by the browser itself. A test names the ones it causes
  expected: [[], { option: true }],
  // Everybody comes from their own address, or the tests would slow one another down
  address: async ({ browserName: _ }, use) => {
    await use(`10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250)).join('.')}`);
  },
  extraHTTPHeaders: async ({ address }, use) => {
    await use({ 'x-forwarded-for': address });
  },
  quiet: [
    async ({ page, expected }, use) => {
      const said: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') said.push(`${m.text()} ${m.location().url}`);
      });
      page.on('pageerror', (e) => said.push(String(e)));
      await use(undefined);
      expect(said.filter((s) => !expected.some((e) => e.test(s)))).toEqual([]);
    },
    { auto: true },
  ],
});
export const faults = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};
/** Nothing sticks out of the screen, and nothing is hard to use with a screen reader. */
let pictures = 0;
export const looksRight = async (page: Page) => {
  // Between two pages there is no title for a moment
  await expect(page).toHaveTitle(/ChurnGrid/);
  expect(await faults(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // Inside a workspace only the main part scrolls. Anything that slips out of it makes a blank page underneath
  const under = () => (document.querySelector('.shell') ? document.documentElement.scrollHeight - innerHeight : 0);
  expect(await page.evaluate(under)).toBeLessThanOrEqual(0);
  // PICTURES=folder keeps every screen that was checked, for somebody to look at
  const { PICTURES } = process.env;
  const { title, project } = test.info();
  const name = [project.name, title.slice(0, 24), String(pictures++).padStart(2, '0')].join(' ').replaceAll(' ', '-');
  if (PICTURES) await page.screenshot({ path: join(PICTURES, `${name}.png`) });
};
export const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 820;
