// Makes the pictures of the README from the prototype in ../churngrid, whose companies and people are made up.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ofConsole = createRequire(resolve('apps/console/package.json'));
const { chromium } = ofConsole('@playwright/test');
// It comes with Next, which uses it for the same purpose
const sharp = createRequire(ofConsole.resolve('next/package.json'))('sharp');
const browser = await chromium.launch();
for (const colorScheme of ['light', 'dark']) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme, reducedMotion: 'reduce' });
  await page.goto(pathToFileURL(resolve('../churngrid/prototype/index.html')).href);
  await page.evaluate(async (theme) => {
    document.documentElement.dataset.theme = theme;
    await signIn('alex', 'Signed in');
    await A.openws(S.ws.find((w) => w.seeded).id);
  }, colorScheme);
  for (const [name, open] of [
    ['overview', () => 'overview'],
    ['reasons', () => `client:${active().sort((a, b) => b.s.risk - a.s.risk)[0].id}`],
    ['test', () => `version:${live().v}`],
  ]) {
    await page.evaluate(`go((${open})())`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    await sharp(await page.screenshot())
      .png({ palette: true, colours: 64, effort: 10 })
      .toFile(`docs/pictures/${name}-${colorScheme}.png`);
  }
  await page.close();
}
await browser.close();
