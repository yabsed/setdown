import type { Page } from '@playwright/test';

/**
 * By default one click on an Explorer file selects it and a double click opens
 * it. Checks of the replaceable preview tab first choose the other click
 * policy, where the first click shows the file in that tab.
 */
export async function openFilesWithSingleClick(page: Page): Promise<void> {
  await page.locator('.project-sidebar').getByRole('button', { name: 'More Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open Files with a Single Click', exact: true }).click();
}
