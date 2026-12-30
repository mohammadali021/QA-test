import { expect, Page } from '@playwright/test';

export async function login(
  page: Page,
  username: string,
  password: string
) {
  await page.goto('http://sso.com/login');

  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);

  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForTimeout(30000);
  await page.getByRole('button', { name: 'shahed-lab-api' }).click();
  await page.waitForTimeout(40000);

}
