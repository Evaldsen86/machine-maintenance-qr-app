// Browser test for automation. Needs an isolated, seeded database, the API, the
// frontend and a running worker (npm run worker) with the console email provider.
// The shell must export DATABASE_URL and JWT_SECRET for `npm run demo:reminders`.
//   E2E_PASSWORD=... CHROME_PATH=/path/to/chrome npm run test:e2e:automation
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const env = process.env;
const APP = env.E2E_APP_URL || 'http://localhost:8081';
const API = env.E2E_API_URL || 'http://localhost:3000/api/v1';
const PASSWORD = env.E2E_PASSWORD;
const ADMIN = env.SEED_ADMIN_EMAIL || 'admin@maskiina.local';
const LEADER = env.SEED_LEADER_EMAIL || 'leader@maskiina.local';
const TECH = env.SEED_TECH_EMAIL || 'tech@maskiina.local';

let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const call = async (path, { token, method = 'GET', body } = {}) => {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  return (await res.json()).data;
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companySlug: env.SEED_COMPANY_SLUG || 'default-company', email, password: PASSWORD }) })).json()).token;

assert.ok(PASSWORD, 'E2E_PASSWORD is required');
const browser = await chromium.launch({ executablePath: env.CHROME_PATH || undefined });
const errors = [];
const login = async (email, viewport = { width: 1366, height: 900 }) => {
  const page = await (await browser.newContext({ viewport })).newPage();
  page.setDefaultTimeout(25000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP);
  if (await page.locator('#company').count()) await page.fill('#company', env.SEED_COMPANY_SLUG || 'default-company');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(APP + '/dashboard');
  return page;
};

try {
  const adminToken = await token(ADMIN);
  const techToken = await token(TECH);
  for (const r of await call('/automation/rules', { token: adminToken })) {
    if (r.id) await call(`/automation/rules/${r.id}`, { token: adminToken, method: 'PATCH', body: { enabled: false, escalation: [], conditions: { thresholdHours: r.supportsEscalation ? 10 : 48 } } });
  }
  await call('/automation/timezone', { token: adminToken, method: 'PUT', body: { timezone: 'UTC' } });
  execSync('npm --prefix backend run demo:reminders', { stdio: 'ignore' });

  const admin = await login(ADMIN);
  const timer = admin.getByTestId('rule-timer_running');
  const approval = admin.getByTestId('rule-approval_pending');
  const deliveries = admin.getByTestId('deliveries');

  await step('admin opens automation and sees the worker', async () => {
    await admin.getByRole('link', { name: 'Automatisering' }).click();
    await admin.getByText('Baggrundstjenesten kører').waitFor();
    await timer.getByText('Slået fra').waitFor();
    await admin.selectOption('#auto-zone', 'Europe/Copenhagen');
    await admin.getByText('Tidszone gemt').first().waitFor();
  });

  await step('invalid input is rejected in the form', async () => {
    await admin.fill('#timer_running-hours', '0');
    await timer.getByRole('button', { name: 'Gem' }).click();
    await timer.getByRole('alert').waitFor();
  });

  await step('admin enables both rules and settings persist', async () => {
    await admin.click('#timer_running-enabled');
    await admin.fill('#timer_running-hours', '9');
    await admin.click('#timer_running-esc');
    await admin.fill('#timer_running-esc-hours', '2');
    await timer.getByRole('button', { name: 'Gem' }).click();
    await timer.getByText('Slået til').waitFor();
    await admin.click('#approval_pending-enabled');
    await admin.selectOption('#approval_pending-freq', 'weekdays');
    await admin.fill('#approval_pending-time', '07:30');
    await approval.getByRole('button', { name: 'Gem' }).click();
    await approval.getByText('Slået til').waitFor();
    await admin.reload();
    await timer.waitFor();
    assert.equal(await admin.inputValue('#timer_running-hours'), '9');
    assert.equal(await admin.inputValue('#approval_pending-time'), '07:30');
    assert.equal(await admin.inputValue('#auto-zone'), 'Europe/Copenhagen');
  });

  await step('runs and delivery status appear', async () => {
    await approval.getByRole('button', { name: 'Kontrollér nu' }).click();
    await admin.getByTestId('runs').getByText(/Manuel/).first().waitFor();
    await deliveries.locator('li', { hasText: 'eskalering' }).getByText('Simuleret (testtilstand)').first().waitFor();
    await deliveries.locator('li', { hasText: 'Tid afventer godkendelse' }).getByText('Simuleret (testtilstand)').first().waitFor();
    if (env.E2E_SHOTS) await admin.screenshot({ path: `${env.E2E_SHOTS}/automation.png`, fullPage: true });
  });

  await step('technician reads the notification and cannot open settings', async () => {
    const tech = await login(TECH, { width: 390, height: 844 });
    await tech.getByRole('button', { name: /Beskeder, \d+ ulæste/ }).click();
    await tech.getByRole('button', { name: /Din timer kører stadig/ }).click();
    await tech.getByRole('button', { name: 'Beskeder', exact: true }).waitFor();
    if (env.E2E_SHOTS) await tech.screenshot({ path: `${env.E2E_SHOTS}/notification.png` });
    await tech.goto(APP + '/automation');
    await tech.waitForURL(APP + '/dashboard');
    const active = await call('/time-entries/active', { token: techToken });
    await call(`/time-entries/${active.id}/stop`, { token: techToken, method: 'POST', body: {} });
    await tech.reload();
    await tech.getByRole('button', { name: 'Beskeder' }).click();
    await tech.getByText('Ingen beskeder.').waitFor();
  });

  await step('leader has read-only access on mobile', async () => {
    const leader = await login(LEADER, { width: 390, height: 844 });
    await leader.getByRole('button', { name: 'Åbn menu' }).click();
    await leader.getByRole('link', { name: 'Automatisering' }).click();
    await leader.getByText('Kun administratorer kan ændre indstillingerne.').waitFor();
    assert.ok(await leader.locator('#timer_running-hours').isDisabled());
    assert.equal(await leader.getByRole('button', { name: 'Gem' }).count(), 0);
    assert.ok(await leader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (env.E2E_SHOTS) await leader.screenshot({ path: `${env.E2E_SHOTS}/automation-mobile.png`, fullPage: true });
  });

  await step('admin turns the rules off', async () => {
    for (const [card, id] of [[timer, 'timer_running'], [approval, 'approval_pending']]) {
      await admin.click(`#${id}-enabled`);
      await card.getByRole('button', { name: 'Gem' }).click();
      await card.getByText('Slået fra').waitFor();
    }
  });

  assert.deepEqual(errors, []);
  console.log(`${passed} passed`);
} finally {
  await browser.close();
}
