import { expect, faults, type Page, phone, stops, test } from './test.ts';

const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent ?? '');

test.beforeEach(async ({ page }) => {
  await page.goto('/components');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Components');
});

test('has no accessibility faults and nothing wider than the screen', async ({ page }, info) => {
  expect(await faults(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: info.outputPath('page.png'), fullPage: true });
});

test('every control can be reached and is large enough to press', async ({ page }) => {
  const small = await page.locator('button:not(.ddx), input, textarea, .side a').evaluateAll(
    (all, least) => {
      const seen = all.filter((e) => e.checkVisibility() && getComputedStyle(e).position !== 'fixed');
      return seen
        .map((e) => ({ e, box: (e.closest('label') ?? e).getBoundingClientRect() }))
        .filter(({ box }) => box.width > 1 && box.height < least - 0.5)
        .map(({ e, box }) => `${e.textContent || e.getAttribute('aria-label') || e.id}: ${Math.round(box.height)}`);
    },
    phone(page) ? 40 : 24,
  );
  expect(small).toEqual([]);
});

test('every stop of the Tab key is seen and has a name', async ({ page }) => {
  expect(await stops(page)).toEqual([]);
});

test('a dropdown with five options or fewer has no search, and works by keyboard', async ({ page }) => {
  const plan = page.getByRole('combobox', { name: 'Plan' });
  await plan.focus();
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(4);
  await expect(page.locator('.ddp input')).toHaveCount(0);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(plan).toContainText('Enterprise');
  await expect(plan).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.press('Escape');
  await expect(plan).toContainText('Enterprise');
});

test('a dropdown with more than five options is searched, without accents', async ({ page }) => {
  const who = page.getByRole('combobox', { name: 'Account manager' });
  await who.click();
  await page.keyboard.type('zoe');
  await expect(page.getByRole('option')).toHaveCount(1);
  expect(await faults(page)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(who).toContainText('Zoë Hart');
  await who.click();
  await page.keyboard.type('nobody at all');
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(page.locator('.ddp')).toContainText(/no match|nothing/i);
  await page.keyboard.press('Escape');
});

test('type or pick suggests, and keeps anything typed', async ({ page }) => {
  const box = page.getByRole('combobox', { name: 'Type or pick' });
  await box.fill('fernhill');
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('fernhill');
  await box.fill('fernhil');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('Fernhill Water');
  await box.fill('Something new');
  await page.keyboard.press('Tab');
  await expect(box).toHaveValue('Something new');
});

test('a date can be typed or picked', async ({ page }) => {
  const date = page.getByRole('textbox', { name: 'Date', exact: true });
  await date.fill('3 feb 2026');
  await page.keyboard.press('Tab');
  await expect(date).toHaveValue('03/02/2026');
  await page
    .getByRole('button', { name: /choose a date|open the calendar|calendar/i })
    .first()
    .click();
  const calendar = page.getByRole('dialog', { name: 'Choose a date' });
  await expect(calendar).toContainText('February 2026');
  expect(await faults(page)).toEqual([]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('PageDown');
  await expect(calendar).toContainText('March 2026');
  await page.keyboard.press('Enter');
  await expect(calendar).toBeHidden();
  await expect(date).toHaveValue('04/03/2026');
  await date.fill('31/02/2026');
  await page.keyboard.press('Tab');
  await expect(date).toHaveAttribute('aria-invalid', 'true');
});

test('a press between the buttons of the calendar or the filters leaves them open', async ({ page }) => {
  await page.getByRole('button', { name: 'Open in a dialog' }).click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  await dialog.getByRole('textbox', { name: 'Due', exact: true }).fill('10/03/2026');
  await dialog.getByRole('button', { name: 'Open the calendar' }).click();
  const calendar = page.getByRole('dialog', { name: 'Choose a date' });
  await calendar.getByText('March 2026', { exact: true }).click();
  // The focus is inside, and goes round from there
  await page.keyboard.press('Shift+Tab');
  await expect(calendar.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await calendar.getByRole('button', { name: 'Next month' }).click();
  await calendar.getByRole('button', { name: 'Wednesday, 15 April 2026' }).click();
  await expect(calendar).toBeHidden();
  await expect(dialog.getByRole('textbox', { name: 'Due', exact: true })).toHaveValue('15/04/2026');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const filters = page.getByRole('group', { name: 'Filters' });
  await filters.click({ position: { x: 4, y: 4 } });
  await expect(filters).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(filters).toBeHidden();
});

test('a list inside a dialog closes before the dialog does', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open in a dialog' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  await expect(dialog).toBeVisible();
  expect(await faults(page)).toEqual([]);
  await dialog.getByRole('combobox', { name: 'Who follows up' }).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('a dialog with nothing typed in it closes by a press beside it', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open in a dialog' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  // A search that chose nothing is nothing to lose
  await dialog.getByRole('combobox', { name: 'Who follows up' }).click();
  await page.locator('.ddq input').fill('zoe');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.mouse.click(2, 2);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a dialog with something typed in it asks before it closes', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Open in a dialog' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  const question = page.getByRole('dialog', { name: 'Close without saving?' });
  const stay = question.getByRole('button', { name: 'Stay', exact: true });
  const due = dialog.getByRole('textbox', { name: 'Due', exact: true });
  await due.click();
  await due.fill('03/02/2026');

  await page.keyboard.press('Escape');
  await expect(stay).toBeFocused();
  await expect(question).toHaveAccessibleDescription('Your changes in this window will be lost.');
  expect(await faults(page)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(question).toBeHidden();
  await expect(due).toBeFocused();

  await page.mouse.click(2, 2);
  await expect(stay).toBeFocused();
  // Escape answers the question, and not what it is about
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(due).toBeFocused();

  // A browser lets a page refuse Escape only once
  for (let times = 0; times < 5; times++) await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(due).toHaveValue('03/02/2026');
  if (await question.isVisible()) await stay.click();
  await expect(question).toBeHidden();

  await page.mouse.click(2, 2);
  await question.getByRole('button', { name: 'Close without saving', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
  // What was lost does not count when it opens again
  await opener.click();
  await expect(due).not.toHaveValue('03/02/2026');
  await page.mouse.click(2, 2);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a dialog with something chosen in it asks too, and its own button closes it at once', async ({ page }) => {
  await page.getByRole('button', { name: 'Open in a dialog' }).click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  const question = page.getByRole('dialog', { name: 'Close without saving?' });
  const who = dialog.getByRole('combobox', { name: 'Who follows up' });
  await who.click();
  await page.keyboard.type('zoe');
  await page.keyboard.press('Enter');
  await expect(who).toContainText('Zoë Hart');
  await page.mouse.click(2, 2);
  await question.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(question).toBeHidden();
  await expect(who).toContainText('Zoë Hart');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open in a dialog' }).click();
  await dialog.getByRole('button', { name: 'Open the calendar' }).click();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(question).toBeVisible();
});

test('a press that begins in a dialog and ends beside it leaves it open', async ({ page }) => {
  await page.getByRole('button', { name: 'Open in a dialog' }).click();
  const dialog = page.getByRole('dialog', { name: 'An example dialog' });
  const box = await dialog.getByRole('textbox', { name: 'Due', exact: true }).boundingBox();
  if (!box) throw new Error('The field is not shown');
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 4 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

test('a menu opens, moves and closes by keyboard', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Actions' });
  await button.focus();
  await page.keyboard.press('Enter');
  expect(await focused(page)).toContain('Rename');
  expect(await faults(page)).toEqual([]);
  await page.keyboard.press('ArrowUp');
  expect(await focused(page)).toContain('Remove');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await page.getByRole('menuitem', { name: 'Copy' }).click();
  await expect(page.locator('.toast')).toContainText('only an example');
});

test('tabs, choices, toggles and the slider answer to the keyboard', async ({ page }) => {
  await page.getByRole('tab', { name: 'Over time' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Side by side' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('img', { name: 'Clients who left in each month' })).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Weekly digest' });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await page.getByRole('radio', { name: 'Every client' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: 'Only mine' })).toBeChecked();
  await page.getByRole('slider').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('slider')).toHaveValue('41');
});

test('a table sorts and turns its pages', async ({ page }) => {
  const table = page.getByRole('region', { name: 'Clients', exact: true });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('.pager')).toContainText('9 to 16 of 137');
  if (!phone(page)) {
    await table.getByRole('button', { name: 'Client' }).click();
    await expect(table.getByRole('columnheader', { name: 'Client' })).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.locator('.pager')).toContainText('1 to 8 of 137');
    await expect(table.getByRole('row').nth(1)).toContainText('Brightmoor Dental');
  }
});

test('the colours change and stay changed, with nothing unreadable', async ({ page }) => {
  const html = page.locator('html');
  const before = await html.getAttribute('data-theme');
  await page.getByRole('button', { name: /use (light|dark) colours/i }).click();
  const after = before === 'dark' ? 'light' : 'dark';
  await expect(html).toHaveAttribute('data-theme', after);
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', after);
  expect(await faults(page)).toEqual([]);
});

test('the menu on a phone opens, holds the focus and closes with Escape', async ({ page }) => {
  test.skip(!phone(page), 'the menu is always open on a wide screen');
  const opener = page.getByRole('button', { name: 'Open the menu' });
  await opener.click();
  await expect(page.getByRole('link', { name: /Components/ })).toBeVisible();
  expect(await faults(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: /Components/ })).toBeHidden();
  await expect(opener).toBeFocused();
});

test('what cannot be used is reached by keyboard, and says why', async ({ page }) => {
  const button = page.getByRole('button', { description: 'Your role (Viewer) cannot do this' });
  await expect(button).toBeDisabled();
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast')).toHaveText('Your role (Viewer) cannot do this');
  await expect(button).toBeFocused();
  const previous = page.getByRole('button', { name: 'Previous', exact: true });
  await expect(previous).toBeDisabled();
  await expect(previous).toHaveAccessibleDescription('This is the first page');
});

test('a switch that cannot be used stays as it is, and says why', async ({ page }) => {
  // By its name, which the page keeps. The browser puts the box itself back, whatever the page did
  const report = page.getByRole('switch', { name: 'Monthly report, off' });
  await report.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.toast')).toHaveText('Your role (Viewer) cannot do this');
  await expect(report).toBeFocused();
  await report.click({ force: true });
  await expect(report).not.toBeChecked();
});

test('the focus is never nowhere when what held it goes', async ({ page }) => {
  const go = async (name: string) => {
    const button = page.getByRole('button', { name, exact: true });
    await button.focus();
    await button.evaluate((b) => b.remove());
  };
  // The dialog comes first, because it opens only once the page has started
  await page.getByRole('button', { name: 'Open in a dialog' }).click();
  await go('Done');
  await expect(page.getByRole('heading', { name: 'An example dialog' })).toBeFocused();
  await page.keyboard.press('Escape');
  await go('Next');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('sends the headers that keep a page to itself, and a new nonce each time', async ({ request }) => {
  const policies = await Promise.all([1, 2].map(async () => (await request.get('/components')).headers()));
  for (const h of policies) {
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['content-security-policy']).toContain("default-src 'none'");
    expect(h['content-security-policy']).not.toContain('unsafe-eval');
    expect(h['content-security-policy']?.match(/script-src[^;]*/)?.[0]).not.toContain('unsafe-inline');
    expect(h['strict-transport-security']).toContain('max-age=63072000');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-powered-by']).toBeUndefined();
  }
  expect(policies[0]?.['content-security-policy']).not.toBe(policies[1]?.['content-security-policy']);
});

test('a six-digit code can be typed, pasted and corrected', async ({ page }) => {
  await page.goto('/components');
  const boxes = page.getByRole('group', { name: 'Six-digit code' }).first().getByRole('textbox');
  const read = () => boxes.evaluateAll((all) => all.map((b) => (b as HTMLInputElement).value || '_').join(''));
  await boxes.first().click();
  await page.keyboard.type('12a34');
  expect(await read()).toBe('1234__');
  await page.keyboard.press('Backspace');
  expect(await read()).toBe('123___');
  await expect(boxes.nth(3)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('9');
  expect(await read()).toBe('129___');
  // A whole code goes in the right place wherever it is pasted
  await boxes.nth(2).evaluate((box) => {
    const data = new DataTransfer();
    data.setData('text', '987 654');
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  expect(await read()).toBe('987654');
  // A phone fills the first box with all of it
  await boxes.first().fill('123456');
  expect(await read()).toBe('123456');
});
