// SPDX-License-Identifier: MIT
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VestingChart } from '@bc-forge/react';

test('the vesting chart fits the viewport and exposes all milestones', async ({ page }) => {
  const chart = renderToStaticMarkup(
    createElement(VestingChart, {
      totalAmount: 1000n,
      releasedAmount: 200n,
      startLedger: 0,
      cliffLedger: 100,
      endLedger: 500,
      currentLedger: 300,
    }),
  );
  const url = 'http://localhost:5173/vesting-chart-fixture';
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Vesting chart</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main>${chart}</main></body></html>`,
    }),
  );
  await page.goto(url);

  const svg = page.getByRole('group', { name: 'Vesting Schedule' });
  await expect(svg).toBeVisible();
  await expect(svg.getByRole('button')).toHaveCount(3);
  expect(
    await svg.evaluate((element) => {
      const { left, right, width } = element.getBoundingClientRect();
      return width > 0 && left >= 0 && right <= window.innerWidth;
    }),
  ).toBe(true);

  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="vesting-chart"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations).toEqual([]);
});
