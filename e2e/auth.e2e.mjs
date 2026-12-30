// Browser test for sessions, logout, password change and role administration.
// Isolated environment only. Do not use ports 8081/8091-8094/3001.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const env = process.env;
const APP = env.E2E_APP_URL || 'http://localhost:8100';
const API = env.E2E_API_URL || 'http://localhost:3100/api/v1';
const PASSWORD = env.E2E_PASSWORD;
const ADMIN = env.SEED_ADMIN_EMAIL || 'admin@maskiina.local';
const TECH = env.SEED_TECH_EMAIL || 'tech@maskiina.local';
const SLUG = env.SEED_COMPANY_SLUG || 'default-company';

assert.ok(PASSWORD, 'E2E_PASSWORD is required');
let passed = 0;
const step = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };
const call = async (path, { token, method = 'GET', body } = {}) => {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

const browser = await chromium.launch({ executablePath: env.CHROME_PATH || undefined });
const login = async (email, password = PASSWORD) => {
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  page.setDefaultTimeout(20000);
  await page.goto(APP);
  await page.fill('#company', SLUG);
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('button[type=submit]');
  return page;
};

try {
  const admin = await login(ADMIN);
  await step('admin stays signed in after reload', async () => {
    await admin.waitForURL(APP + '/dashboard');
    await admin.reload();
    await admin.getByRole('heading', { name: 'Maskiner' }).waitFor();
  });

  await step('logout ends the server session', async () => {
    await admin.locator('header button.rounded-full').click();
    await admin.getByRole('menuitem', { name: 'Log ud' }).click();
    await admin.locator('#email').waitFor();
    await admin.goto(APP + '/dashboard');
    await admin.locator('#email').waitFor();
  });

  const createdEmail = `ny-tekniker-${Date.now()}@example.test`;
  const tempPassword = `Temp-${crypto.randomBytes(6).toString('hex')}-1`;
  const finalPassword = `Ny-${crypto.randomBytes(6).toString('hex')}-2`;

  await step('admin creates a technician and assigns a role', async () => {
    const page = await login(ADMIN);
    await page.waitForURL(APP + '/dashboard');
    await page.getByRole('link', { name: 'Brugere' }).click();
    await page.getByRole('heading', { name: 'Brugere' }).waitFor();
    await page.fill('#user-name', 'DEMO Ny Tekniker');
    await page.fill('#user-email', createdEmail);
    await page.fill('#user-password', tempPassword);
    await page.selectOption('#user-role', 'technician');
    await page.getByRole('button', { name: 'Opret bruger' }).click();
    await page.getByText(createdEmail).waitFor();
    await page.context().close();
  });

  await step('new user must change the temporary password', async () => {
    const page = await login(createdEmail, tempPassword);
    await page.waitForURL(APP + '/skift-adgangskode');
    await page.fill('#current-password', tempPassword);
    await page.fill('#new-password', finalPassword);
    await page.fill('#repeat-password', finalPassword);
    await page.getByRole('button', { name: 'Gem adgangskode' }).click();
    await page.locator('#email').waitFor();
    const again = await login(createdEmail, finalPassword);
    await again.waitForURL(APP + '/dashboard');
    await again.getByRole('heading', { name: 'Maskiner' }).waitFor();
    await again.context().close();
    await page.context().close();
  });

  await step('technician cannot open user administration', async () => {
    const page = await login(TECH);
    await page.waitForURL(APP + '/dashboard');
    await page.goto(APP + '/user-management');
    await page.getByRole('heading', { name: 'Maskiner' }).waitFor();
    await page.context().close();
  });

  const adminToken = (await call('/auth/login', { method: 'POST', body: { companySlug: SLUG, email: ADMIN, password: PASSWORD } })).json.token;
  const users = (await call('/users', { token: adminToken })).json.data;
  const created = users.find((u) => u.email === createdEmail);
  assert.ok(created);
  await call(`/users/${created.id}`, { token: adminToken, method: 'PATCH', body: { status: 'disabled' } });

  console.log(`auth e2e passed: ${passed}`);
} finally {
  await browser.close();
}
