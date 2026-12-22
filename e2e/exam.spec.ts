import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page, test } from '@playwright/test';

const phone = { width: 390, height: 844 };

/** Checks the page in light and dark, and that nothing is cut off at 320 pixels (WCAG 1.4.10). */
async function expectAccessible(page: Page) {
  await expect(page.getByText('Loading…')).toHaveCount(0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${page.url()} ${colorScheme}`).toEqual([]);
  }
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${page.url()} at 320 pixels`).toBeLessThanOrEqual(320);
  await page.setViewportSize(size);
}

async function loginAs(browser: Browser, name: string) {
  const page = await (await browser.newContext({ viewport: phone })).newPage();
  await page.goto('/');
  await expectAccessible(page);
  await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('link', { name: 'Demo course' }).click();
  await expect(page.getByRole('heading', { name: 'Demo course' })).toBeFocused();
  return page;
}

async function buildExam(page: Page, title: string) {
  await page.getByLabel('New exam title').fill(title);
  await page.getByRole('button', { name: 'Create exam' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await page.getByRole('button', { name: 'Add topic' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Arithmetic');
  const [first, second] = [page.getByRole('group', { name: 'Question 1' }), page.getByRole('group', { name: 'Question 2' })];
  await first.getByLabel('PrairieLearn question').fill('demo/sum');
  await expect(first.getByLabel('Title')).toHaveValue('Add two numbers');
  await page.getByRole('button', { name: 'Add question' }).click();
  await second.getByLabel('Title').fill('Explain addition');
  await second.getByLabel('Prompt to read aloud').fill('What does it mean to add?');
  await page.getByLabel('Questions per student').fill('2');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
}

test('a whole exam on phones', async ({ browser }) => {
  const [instructor, ta, student] = [
    await loginAs(browser, 'Dev Instructor'), await loginAs(browser, 'Dev TA'), await loginAs(browser, 'Dev Student One'),
  ];
  await expectAccessible(instructor);
  await buildExam(instructor, 'Midterm');
  await expectAccessible(instructor);
  await instructor.getByRole('button', { name: 'Open exam' }).click();
  await expect(instructor.getByRole('heading', { name: 'Check in a student' })).toBeVisible();

  await student.getByRole('button', { name: 'Show my code' }).click();
  const qr = student.getByRole('img', { name: 'Your check-in QR code' });
  await expect(qr).toBeVisible();
  await expectAccessible(student);

  // Point the examiner's camera at the student's screen.
  await ta.reload();
  await ta.getByRole('link', { name: 'Midterm' }).click();
  await expectAccessible(ta);
  const picture = `data:image/png;base64,${(await qr.screenshot()).toString('base64')}`;
  await ta.evaluate((src) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
      const context = canvas.getContext('2d')!;
      setInterval(() => { context.fillStyle = '#777'; context.fillRect(0, 0, 640, 480); context.drawImage(image, 150, 70, 340, 340); }, 50);
      return canvas.captureStream();
    };
  }, picture);
  await ta.getByRole('button', { name: 'Scan QR code' }).click();
  await expect(ta.getByRole('heading', { name: 'Is this Dev Student One?' })).toBeFocused();
  await expectAccessible(ta);
  await ta.getByRole('button', { name: 'Yes, start the exam' }).click();
  await expect(ta.getByRole('heading', { name: 'Dev Student One' })).toBeFocused();

  // The question's code cannot reach the app.
  const rendered = ta.getByRole('region', { name: /Add two numbers/ });
  const frame = rendered.frameLocator('iframe');
  await expect(frame.getByText('reached: nothing')).toBeVisible();
  await expect(frame.getByText('Answer: 5')).toHaveCount(0);
  await rendered.getByRole('button', { name: 'Show answer' }).click();
  await expect(frame.getByText('Answer: 5')).toBeVisible();
  await expectAccessible(ta);

  await rendered.getByRole('checkbox').check();
  await expect(rendered.getByText('10 of 10')).toBeVisible();
  await expect(ta.getByRole('button', { name: 'Finish exam' })).toBeDisabled();

  // Losing the connection does not lose the score.
  const spoken = ta.getByRole('region', { name: /Explain addition/ });
  await ta.context().setOffline(true);
  await spoken.getByRole('button', { name: 'No points' }).click();
  await spoken.getByLabel('Adjust points').fill('2.5');
  await spoken.getByLabel('Private notes').fill('Secret note');
  await expect(spoken.getByText('No connection.')).toBeVisible();
  await expectAccessible(ta);
  await ta.context().setOffline(false);
  await expect(ta.getByText('Every question is scored and saved.')).toBeVisible({ timeout: 10_000 });
  await ta.reload();
  await expect(spoken.getByLabel('Private notes')).toHaveValue('Secret note');
  await expect(ta.getByRole('heading', { name: 'Total: 12.5 of 20' })).toBeVisible();
  await ta.getByRole('button', { name: 'Finish exam' }).click();
  await expect(ta.getByRole('cell', { name: 'Finished' })).toBeVisible();

  await student.reload();
  await expect(student.getByText('No scores have been released yet.')).toBeVisible();
  await instructor.reload();
  await expectAccessible(instructor);
  await instructor.getByRole('button', { name: 'Release scores to students' }).click();
  const download = instructor.waitForEvent('download');
  await instructor.getByRole('button', { name: 'Download for Canvas' }).click();
  expect((await download).suggestedFilename()).toBe('Midterm.csv');
  await student.reload();
  await expect(student.getByText('Midterm: 12.5 of 20')).toBeVisible();
  await expect(student.locator('body')).not.toContainText('Secret note');
  await expectAccessible(student);

  for (const name of ['Roster', 'History']) {
    await instructor.getByRole('link', { name }).click();
    await expect(instructor.getByRole('region')).toBeVisible();
    await expectAccessible(instructor);
  }
});

test('an exam can be run with only a keyboard', async ({ browser }) => {
  const page = await loginAs(browser, 'Dev Instructor');
  await buildExam(page, 'Keyboard exam');
  await page.getByRole('button', { name: 'Open exam' }).click();
  await expect(page.getByRole('heading', { name: 'Check in a student' })).toBeVisible();

  /** Presses Tab until the wanted control has focus, as a keyboard user would. */
  const tabTo = async (name: string | RegExp, role: 'button' | 'checkbox' | 'searchbox') => {
    const target = page.getByRole(role, { name }).first();
    for (let i = 0; i < 60; i++) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Could not reach ${name} with Tab`);
  };
  await tabTo('Search by name or NetID', 'searchbox');
  await page.keyboard.type('student two');
  await tabTo(/Dev Student Two/, 'button');
  await page.keyboard.press('Enter');
  await tabTo('Yes, start the exam', 'button');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Dev Student Two' })).toBeFocused();
  for (const box of await page.getByRole('checkbox').all()) {
    for (let i = 0; i < 60 && !(await box.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
  }
  await expect(page.getByText('Every question is scored and saved.')).toBeVisible();
  await tabTo('Finish exam', 'button');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Finished' })).toBeVisible();
});

test('unsaved exam edits are not lost by following a link', async ({ browser }) => {
  const page = await loginAs(browser, 'Dev Instructor');
  await buildExam(page, 'Unsaved exam');
  await page.getByLabel('Exam title').fill('Changed');
  await page.getByRole('link', { name: 'Roster' }).click();
  await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Exam title')).toHaveValue('Changed');
  await page.getByRole('link', { name: 'Roster' }).click();
  await page.getByRole('button', { name: 'Leave without saving' }).click();
  await expect(page.getByLabel('CSV file')).toBeVisible();
});
