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
/** What is wrong for somebody who goes through the page with the Tab key: a stop that is not seen, or has no name. */
export const stops = async (page: Page) => {
  const wrong: string[] = [];
  const was = await page.evaluateHandle(() => document.activeElement);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    for (const e of document.querySelectorAll('[data-stop]')) e.removeAttribute('data-stop');
  });
  let [found, outside] = [0, 0];
  while (found < 300) {
    await page.keyboard.press('Tab');
    const said = await page.evaluate(() => {
      const e = document.activeElement as HTMLInputElement | null;
      if (!e || e === document.body) return 'outside';
      if (e.dataset.stop) return 'again';
      e.dataset.stop = 'yes';
      // A dialog that has the focus itself is like a page that does: nothing in it is chosen yet
      if (e.tagName === 'DIALOG') return '';
      const box = e.getBoundingClientRect();
      const name =
        e.ariaLabel || e.ariaLabelledByElements?.[0]?.textContent || e.labels?.[0]?.textContent || e.textContent;
      // The ring of a file is around its box, and that of a slider around its handle
      const ring = getComputedStyle(e.closest('.drop') ?? e).outlineStyle !== 'none' || e.type === 'range';
      const seen = box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
      const faults = [!name?.trim() && 'no name', !ring && 'no ring', !seen && 'not in sight'].filter(Boolean);
      return faults.length ? `${e.tagName} ${e.className} “${name?.trim().slice(0, 40)}”: ${faults.join(', ')}` : '';
    });
    // It begins where the focus was, so it goes out of the page once before it has been everywhere
    if (said === 'again' || (said === 'outside' && ++outside > 1)) break;
    if (said === 'outside') continue;
    found++;
    if (said) wrong.push(said);
  }
  await was.evaluate((e) => (e as HTMLElement | null)?.focus({ preventScroll: true }));
  return found ? wrong : ['no stop at all'];
};
/**
 * What is wrong with a page that has its title. While one page makes way for another there is none for a moment, also in
 * the middle of a look, so then it is looked at again. A page that stays without a title still fails.
 */
const faultsOfPage = async (page: Page) => {
  for (let looks = 1; ; looks++) {
    await expect(page).toHaveTitle(/ChurnGrid/);
    const wrong = await faults(page);
    if (looks === 3 || !wrong.some((w) => w.startsWith('document-title:'))) return wrong;
  }
};
/** Nothing sticks out of the screen, and nothing is hard to use with a screen reader or by keyboard. */
let pictures = 0;
export const looksRight = async (page: Page) => {
  expect(await faultsOfPage(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // Once is enough, because the order is the same in every colour. A list that is open would close
  if (test.info().project.name === 'desktop light' && !(await page.locator(':popover-open').count()))
    expect(await stops(page)).toEqual([]);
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
