// Browser test for public QR access. Run against an isolated, seeded environment only.
//   npm i --no-save playwright-core
//   E2E_APP_URL=http://localhost:8081 E2E_API_URL=http://localhost:3000/api/v1 \
//   E2E_PASSWORD=... CHROME_PATH=/path/to/chrome npm run test:e2e
// Optional: E2E_DEMO_URL (npm run demo), E2E_PROD_URL (production build without VITE_API_URL).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const env = process.env;
const APP = env.E2E_APP_URL || 'http://localhost:8081';
const API = env.E2E_API_URL || 'http://localhost:3000/api/v1';
const ADMIN = env.SEED_ADMIN_EMAIL || 'admin@maskiina.local';
const TECH = env.SEED_TECH_EMAIL || 'tech@maskiina.local';
const PASSWORD = env.E2E_PASSWORD;
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1366, height: 900 };
const PROTECTED = ['/dashboard', '/machine/machine-1', '/machine/machine-1?qr=true', '/profile', '/add-machine', '/user-management', '/inventory', '/invoices', '/arkiv', '/tidsregistrering', '/settings', '/elearning'];

let passed = 0;
const skipped = [];
const step = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const call = async (path, { token, method = 'GET', body } = {}) => {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

const browser = await chromium.launch({ executablePath: env.CHROME_PATH || undefined });
const errors = [];
const open = async (viewport) => {
  const page = await (await browser.newContext({ viewport })).newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
};
const shot = (page, name) => env.E2E_SHOTS && page.screenshot({ path: `${env.E2E_SHOTS}/${name}.png`, fullPage: true });
const login = async (page, base, email, password = PASSWORD) => {
  await page.goto(base + '/');
  if (await page.locator('#company').count()) await page.fill('#company', env.SEED_COMPANY_SLUG || 'default-company');
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('button[type=submit]');
};
const noOverflow = async (page) =>
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `horizontal overflow at ${page.url()}`);
const expectLogin = async (page) => {
  await page.locator('#email').waitFor();
  assert.equal(new URL(page.url()).pathname, '/');
};
const manualScan = async (page, value) => {
  await page.getByRole('tab', { name: 'Manuel Indtastning' }).click();
  await page.fill('#machine-code', value);
  await page.getByRole('button', { name: 'Find Maskine' }).click();
};

try {
  assert.ok(PASSWORD, 'E2E_PASSWORD is required');
  const adminToken = (await call('/auth/login', { method: 'POST', body: { companySlug: env.SEED_COMPANY_SLUG || 'default-company', email: ADMIN, password: PASSWORD } })).json.token;
  await call('/qr-codes/settings', { token: adminToken, method: 'PUT', body: { enabled: false, publicFields: ['name', 'category', 'manufacturer', 'model', 'year'] } });
  const suffix = Date.now().toString().slice(-5);
  const name = `DEMO Kranbil ${suffix}`;
  const admin = await open(DESKTOP);
  let machineUrl, publicUrl;

  await step('anonymous visitors and forged sessions cannot open internal routes', async () => {
    const page = await open(MOBILE);
    await page.goto(APP);
    await page.evaluate(() => localStorage.setItem('user', JSON.stringify({ id: '1', name: 'X', role: 'admin' })));
    for (const p of PROTECTED) {
      await page.goto(APP + p);
      await expectLogin(page);
    }
    await page.evaluate(() => localStorage.setItem('maskiina_access_token', 'forged.token.value'));
    await page.goto(APP + '/dashboard');
    await expectLogin(page);
    await page.context().close();
  });

  await step('failed API login does not fall back to demo users', async () => {
    await login(admin, APP, 'lars@example.com', 'wrong-password');
    await admin.getByText('Ugyldige loginoplysninger').first().waitFor();
    await expectLogin(admin);
  });

  await step('admin enables public fields', async () => {
    await login(admin, APP, ADMIN);
    await admin.getByRole('heading', { name: 'Maskiner' }).waitFor();
    await admin.getByRole('link', { name: 'Indstillinger' }).click();
    await admin.locator('#public-qr-enabled').click();
    for (const f of ['identificationNumbers', 'specifications', 'equipment', 'images']) await admin.locator(`#field-${f}`).click();
    await admin.getByRole('button', { name: 'Gem indstillinger' }).click();
    await admin.getByText('Indstillinger gemt').first().waitFor();
    await admin.reload();
    assert.equal(await admin.locator('#field-equipment').getAttribute('aria-checked'), 'true');
  });

  await step('admin creates a machine, a QR code and publishes data', async () => {
    await admin.getByRole('link', { name: 'Maskiner' }).click();
    await admin.getByRole('button', { name: 'Ny maskine' }).click();
    await admin.fill('#new-name', name);
    await admin.fill('#new-brand', 'Volvo');
    await admin.fill('#new-model', 'FH 540');
    await admin.fill('#new-serialNumber', `SN-${suffix}`);
    await admin.fill('#new-description', 'INTERN-NOTE');
    await admin.getByRole('button', { name: 'Gem maskine' }).click();
    await admin.getByRole('link', { name }).click();
    await admin.getByRole('button', { name: 'Opret QR-kode' }).click();
    publicUrl = await admin.getByTestId('public-url').innerText();
    machineUrl = admin.url();
    assert.match(publicUrl, /\/q\/[A-Za-z0-9_-]{43}$/);
    await admin.locator('img[alt="QR Code"]').waitFor();

    await admin.fill('#pub-category', 'Lastbil med kran');
    await admin.fill('#pub-year', '2021');
    await admin.getByLabel('Tilføj til Identifikationsnumre').selectOption('fleetNumber');
    await admin.fill('#ident-fleetNumber', 'F-104');
    await admin.getByLabel('Tilføj til Tekniske specifikationer').selectOption('maxWeight');
    await admin.fill('#spec-maxWeight', '32.000 kg');
    await admin.getByRole('button', { name: 'Tilføj udstyr' }).click();
    await admin.fill('#eq-0-man', 'Volvo');
    await admin.fill('#eq-0-model', 'D13K');
    await admin.getByLabel('Tilføj til Udstyrets specifikationer').selectOption('power');
    await admin.fill('#eq-0-spec-power', '540 hk');
    await admin.getByRole('button', { name: 'Tilføj udstyr' }).click();
    await admin.selectOption('#eq-1-type', 'crane');
    await admin.fill('#eq-1-man', 'Hiab');
    await admin.fill('#eq-1-model', 'X-HiPro 302');
    await admin.getByLabel('Tilføj til Udstyrets specifikationer').nth(1).selectOption('reach');
    await admin.fill('#eq-1-spec-reach', '17 m');
    const png = await admin.screenshot({ clip: { x: 0, y: 0, width: 200, height: 120 } });
    await admin.getByLabel('Tilføj billede').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
    await admin.getByRole('button', { name: 'Fjern billede' }).waitFor();
    await admin.getByRole('button', { name: 'Godkend og offentliggør' }).click();
    await admin.getByText('Status: offentliggjort.').waitFor();
  });

  await step('generated QR image encodes the public URL', async () => {
    const zxing = require.resolve('@zxing/library/umd/index.min.js');
    await admin.addScriptTag({ path: zxing });
    const decoded = await admin.evaluate(async () => {
      const img = document.querySelector('img[alt="QR Code"]');
      const Z = window.ZXing;
      const reader = new Z.MultiFormatReader();
      return reader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource((() => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        return c;
      })())))).getText();
    });
    assert.equal(decoded, publicUrl);
  });

  const publicPath = new URL(publicUrl).pathname;
  for (const [label, viewport] of [['mobile', MOBILE], ['desktop', DESKTOP]]) {
    await step(`public page on ${label} shows only approved data and no navigation`, async () => {
      const page = await open(viewport);
      const requests = [];
      page.on('request', (r) => r.url().startsWith(API) && requests.push(r));
      await page.goto(APP + publicPath);
      await page.getByRole('heading', { name }).waitFor();
      await page.getByText('X-HiPro 302').waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('figure img')].every((i) => i.complete && i.naturalWidth > 0) && document.querySelector('figure img'));
      const text = await page.locator('body').innerText();
      assert.ok(!text.includes('INTERN-NOTE') && !text.includes(`SN-${suffix}`));
      assert.equal(await page.locator('a, nav, button, [role=tab]').count(), 0);
      assert.ok(requests.every((r) => r.url().startsWith(`${API}/public/qr/`) && !r.headers().authorization));
      for (const r of requests) assert.equal((await r.allHeaders()).referer, undefined);
      await noOverflow(page);
      await page.goto(APP + publicPath.slice(0, -1) + (publicPath.endsWith('A') ? 'B' : 'A'));
      await page.getByText('QR-koden er ugyldig').waitFor();
      assert.equal(await page.locator('a, nav').count(), 0);
      await page.goto(APP);
      await page.getByRole('tab', { name: 'Scan QR' }).click();
      await manualScan(page, name);
      await page.getByText('Brug det fulde link').first().waitFor();
      await page.fill('#machine-code', publicUrl);
      await page.getByRole('button', { name: 'Find Maskine' }).click();
      await page.getByRole('heading', { name }).waitFor();
      await page.context().close();
    });
  }

  await step('admin can preview the public page; image can be removed', async () => {
    const [popup] = await Promise.all([admin.waitForEvent('popup'), admin.getByRole('link', { name: 'Åbn offentlig side' }).click()]);
    await popup.getByTestId('public-qr-page').getByRole('heading', { name }).waitFor();
    await popup.close();
    await admin.getByRole('button', { name: 'Fjern billede' }).click();
    await admin.getByRole('button', { name: 'Fjern billede' }).waitFor({ state: 'detached' });
    await shot(admin, 'admin-desktop');
    const page = await open(MOBILE);
    await page.goto(APP + publicPath);
    await page.getByRole('heading', { name }).waitFor();
    await shot(page, 'public-mobile');
    await page.context().close();
  });

  for (const [label, viewport] of [['mobile', MOBILE], ['desktop', DESKTOP]]) {
    await step(`technician on ${label} gets internal access limited by role`, async () => {
      const page = await open(viewport);
      await login(page, APP, TECH);
      await page.getByRole('heading', { name: 'Maskiner' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Ny maskine' }).count(), 0);
      const validated = page.waitForRequest(`${API}/qr-codes/validate`);
      await page.goto(APP + publicPath);
      assert.equal((await (await validated).allHeaders()).referer, undefined);
      await page.waitForURL(machineUrl);
      await page.getByText('Mine tidsregistreringer').waitFor();
      assert.equal(await page.getByText('Offentlige oplysninger').count(), 0);
      assert.equal(await page.getByTestId('public-url').count(), 0);
      await noOverflow(page);
      await page.goto(APP + '/settings');
      await page.waitForURL(APP + '/dashboard');
      await page.context().close();
    });
  }

  await step('admin views fit on mobile', async () => {
    await admin.setViewportSize(MOBILE);
    await admin.reload();
    await admin.locator('img[alt="QR Code"]').waitFor();
    await admin.locator('#pub-year').waitFor();
    await noOverflow(admin);
    await shot(admin, 'admin-mobile');
    await admin.goto(APP + '/settings');
    await admin.locator('#field-name').waitFor();
    await noOverflow(admin);
    await admin.setViewportSize(DESKTOP);
    await admin.goto(machineUrl);
  });

  await step('revoking a code closes public access', async () => {
    await admin.getByRole('button', { name: 'Spær kode' }).click();
    await admin.getByRole('button', { name: 'Bekræft' }).click();
    await admin.getByText('Den tidligere QR-kode er ikke længere aktiv.').waitFor();
    const page = await open(MOBILE);
    await page.goto(APP + publicPath);
    await page.getByText('QR-koden er ugyldig').waitFor();
    await page.context().close();
  });

  if (env.E2E_DEMO_URL) {
    const DEMO = env.E2E_DEMO_URL;
    await step('demo mode: legacy anonymous QR path is closed and internal flow works', async () => {
      const page = await open(DESKTOP);
      await page.goto(DEMO + '/machine/machine-1?qr=true');
      await expectLogin(page);
      await page.getByRole('tab', { name: 'Scan QR' }).click();
      await manualScan(page, 'machine-1');
      await page.getByText('Brug det fulde link').first().waitFor();
      await login(page, DEMO, 'lars@example.com', 'demo');
      await page.waitForURL(DEMO + '/dashboard');
      await page.locator('header').getByRole('button', { name: 'Scan QR' }).click();
      await manualScan(page, 'machine-1');
      await page.waitForURL(/\/machine\//);
      await page.locator('#qr-dialog-trigger').click();
      await page.locator('img[alt="QR Code"]').waitFor();
      await page.goto(DEMO + '/invoices');
      await page.waitForLoadState('networkidle');
      assert.equal(new URL(page.url()).pathname, '/invoices');
      await page.evaluate(() => localStorage.removeItem('user'));
      await login(page, DEMO, 'peter@example.com', 'demo');
      await page.waitForURL(DEMO + '/dashboard');
      await page.goto(DEMO + '/invoices');
      await page.waitForURL(DEMO + '/dashboard');
      await page.context().close();
    });
  } else skipped.push('demo mode');

  if (env.E2E_PROD_URL) {
    await step('production build without API refuses demo login', async () => {
      const page = await open(DESKTOP);
      await page.goto(env.E2E_PROD_URL);
      await page.evaluate(() => localStorage.setItem('user', JSON.stringify({ id: '1', name: 'X', role: 'admin' })));
      await page.goto(env.E2E_PROD_URL + '/dashboard');
      await expectLogin(page);
      await login(page, env.E2E_PROD_URL, 'lars@example.com', 'demo');
      await page.getByText('Fejl ved login').first().waitFor();
      await expectLogin(page);
      await page.context().close();
    });
  } else skipped.push('production build');

  assert.deepEqual(errors, []);
  console.log(`${passed} passed, ${skipped.length} skipped${skipped.length ? ` (${skipped.join(', ')})` : ''}`);
} catch (err) {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) {
    console.error('at', p.url(), (await p.locator('body').innerText().catch(() => '')).slice(0, 600));
  }
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
