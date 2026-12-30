// Browser test for the internal pilot flow. Isolated, seeded environment only.
// A skipped step is a failure. Do not print passwords, tokens, or cookies.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const env = process.env;
const APP = env.E2E_APP_URL || 'http://localhost:8081';
const API = env.E2E_API_URL || 'http://localhost:3000/api/v1';
const PASSWORD = env.E2E_PASSWORD;
const SLUG = env.SEED_COMPANY_SLUG || 'default-company';
const ADMIN = env.SEED_ADMIN_EMAIL || 'admin@maskiina.local';
const LEADER = env.SEED_LEADER_EMAIL || 'leader@maskiina.local';
const TECH = env.SEED_TECH_EMAIL || 'tech@maskiina.local';
const FINANCE = env.SEED_FINANCE_EMAIL || 'finance@maskiina.local';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

assert.ok(PASSWORD, 'E2E_PASSWORD is required');

const stamp = Date.now().toString(36);
const machineName = `DEMO Pilotkran ${stamp}`;
const serial = `SN-PILOT-${stamp}`;
const customerName = `Fiktiv Kunde ${stamp}`;
const workOrderTitle = `Service ${stamp}`;
const taskTitle = `Kontrol ${stamp}`;
const partName = `Filter ${stamp}`;
const partNumber = `PN-${stamp}`;

const EXPECTED_STEPS = 13;
let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const localDay = (date = new Date()) => {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

const addLocalDays = (isoDay, days) => {
  const [year, month, day] = isoDay.split('-').map(Number);
  return localDay(new Date(year, month - 1, day + days));
};

const listedRateRow = (page, kindLabel, subject) =>
  page.locator('div.rounded-md.border.p-3').filter({
    has: page.locator('div.font-medium', { hasText: `${kindLabel} ·` }),
  }).filter({ hasText: subject });

const visibleToastText = async (page, title) => {
  const toast = page.getByText(title, { exact: true });
  if (!(await toast.count())) return '';
  const root = page.locator('[role="status"], li, div').filter({ has: toast }).last();
  if (await root.count()) return (await root.innerText()).replace(/\s+/g, ' ').trim();
  return (await toast.first().innerText()).trim();
};

const parsePeriodOption = (text) => {
  const match = String(text).trim().match(
    /^(\d{4}-\d{2}-\d{2})\s+[–-]\s+(\d{4}-\d{2}-\d{2})\s+\((Åben|Lukket)\)$/,
  );
  if (!match) return null;
  return { start: match[1], end: match[2], open: match[3] === 'Åben', label: text.trim() };
};

const periodsOverlap = (startA, endA, startB, endB) => startA <= endB && endA >= startB;

const browser = await chromium.launch({
  executablePath: env.CHROME_PATH || undefined,
  args: ['--no-sandbox'],
});

const openPage = async (viewport = DESKTOP) => {
  const page = await (await browser.newContext({ viewport, acceptDownloads: true })).newPage();
  page.setDefaultTimeout(25000);
  return page;
};

const login = async (email, viewport = DESKTOP) => {
  const page = await openPage(viewport);
  await page.goto(APP);
  await page.fill('#company', SLUG);
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(APP + '/dashboard');
  return page;
};

const logout = async (page) => {
  await page.locator('header button.rounded-full').click();
  await page.getByRole('menuitem', { name: 'Log ud' }).click();
  await page.locator('#email').waitFor();
};

const chooseOption = async (page, trigger, option) => {
  await trigger.click();
  await page.getByRole('option', { name: option }).click();
};

const assertFitsPhone = async (page, label) => {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} overflows phone width: ${metrics.scrollWidth} > ${metrics.clientWidth}`,
  );
};

let machinePath = '';
let publicUrl = '';

try {
  await step('login opens the dashboard', async () => {
    const page = await login(ADMIN);
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await page.close();
  });

  await step('admin creates a machine and a QR code', async () => {
    const page = await login(ADMIN);
    await page.getByRole('button', { name: 'Ny Maskine' }).click();
    await page.getByPlaceholder('Maskinens navn').fill(machineName);
    await page.getByPlaceholder('Maskinens model').fill('PK-1');
    await page.getByPlaceholder('Maskinens serienummer').fill(serial);
    await page.getByRole('button', { name: 'Gem maskine' }).click();
    await page.waitForURL(/\/machine\//);
    machinePath = new URL(page.url()).pathname;
    await page.getByText(machineName).first().waitFor();
    const createQr = page.getByRole('button', { name: 'Opret QR-kode' });
    if (await createQr.count()) await createQr.click();
    await page.getByTestId('public-url').waitFor();
    publicUrl = (await page.getByTestId('public-url').innerText()).trim();
    assert.match(publicUrl, /\/q\/[A-Za-z0-9_-]{20,}/);
    await page.close();
  });

  await step('admin enables public QR and publishes the machine', async () => {
    const page = await login(ADMIN);
    await page.goto(APP + '/settings');
    await page.getByRole('heading', { name: 'Offentlig QR-adgang' }).waitFor();
    const toggle = page.locator('#public-qr-enabled');
    if ((await toggle.getAttribute('data-state')) !== 'checked') await toggle.click();
    const nameField = page.locator('#field-name');
    if (await nameField.count() && (await nameField.getAttribute('data-state')) !== 'checked') await nameField.click();
    await page.getByRole('button', { name: 'Gem indstillinger' }).click();
    await page.getByText('Indstillinger gemt', { exact: true }).waitFor();
    await page.goto(APP + machinePath);
    await page.getByText(machineName).first().waitFor();
    await page.locator('#pub-name').fill(machineName);
    const publish = page.getByRole('button', { name: 'Godkend og offentliggør' });
    if (await publish.count()) await publish.click();
    else await page.getByRole('button', { name: 'Gem ændringer' }).click();
    await page.getByText(/Oplysningerne er offentliggjort|Gemt/).first().waitFor();
    await page.close();
  });

  await step('signed-in QR link opens the machine', async () => {
    const page = await login(ADMIN);
    await page.goto(publicUrl);
    await page.waitForURL(APP + machinePath);
    await page.getByText(machineName).first().waitFor();
    await page.close();
  });

  await step('public QR page shows the machine without a session', async () => {
    const page = await openPage();
    const url = new URL(publicUrl);
    await page.goto(`${APP}${url.pathname}?visning=offentlig`);
    await page.getByTestId('public-qr-page').waitFor();
    await page.getByText(machineName).waitFor();
    await page.close();
  });

  await step('leader creates a customer and a work order', async () => {
    const page = await login(LEADER);
    await page.goto(APP + '/kunder');
    await page.getByRole('heading', { name: 'Kunder og arbejdsordrer' }).waitFor();
    await page.fill('#customer-name', customerName);
    await page.fill('#customer-city', 'Testby');
    await page.getByRole('button', { name: 'Opret kunde' }).click();
    await page.locator('div.font-medium', { hasText: customerName }).waitFor();
    await page.fill('#wo-title', workOrderTitle);
    await chooseOption(page, page.locator('form').filter({ has: page.locator('#wo-title') }).getByRole('combobox').nth(0), customerName);
    await chooseOption(page, page.locator('form').filter({ has: page.locator('#wo-title') }).getByRole('combobox').nth(1), machineName);
    await page.getByRole('button', { name: 'Opret arbejdsordre' }).click();
    await page.getByText(workOrderTitle).first().waitFor();
    const orderLabel = await page.locator('div.font-medium').filter({ hasText: workOrderTitle }).innerText();
    const orderNumber = orderLabel.split('·')[0].trim();
    const taskForm = page.locator('form').filter({ has: page.locator('#task-title') });
    await chooseOption(page, taskForm.getByRole('combobox').nth(0), orderNumber);
    await chooseOption(page, taskForm.getByRole('combobox').nth(1), machineName);
    await page.fill('#task-title', taskTitle);
    await page.getByRole('button', { name: 'Tilknyt opgave' }).click();
    await page.getByText(`Opgave: ${taskTitle}`).waitFor();
    await page.close();
  });

  await step('admin saves cost and sales rates', async () => {
    const page = await login(ADMIN);
    const ratesLoaded = page.waitForResponse(
      (response) => response.url().includes('/rates') && response.request().method() === 'GET' && response.ok(),
    );
    await page.goto(APP + '/settings');
    await page.getByRole('heading', { name: 'Satser' }).waitFor();
    await ratesLoaded;
    await page.getByText(/Ingen satser endnu|Satserne kunne ikke hentes|Kostpris ·|Salgspris ·/).first().waitFor();
    assert.equal(await page.getByText('Satserne kunne ikke hentes.').count(), 0, 'rates loaded');
    const costListed = listedRateRow(page, 'Kostpris', 'Test Technician');
    if (!(await costListed.count())) {
      await chooseOption(page, page.getByRole('combobox', { name: 'Medarbejder' }), 'Test Technician');
      await page.fill('#cost-rate', '250');
      await page.locator('#cost-from').fill('2020-01-01');
      await page.getByRole('button', { name: 'Gem kostpris' }).click();
      await page.getByText('Kostpris gemt', { exact: true }).waitFor();
    }
    await costListed.first().waitFor();
    assert.equal(await costListed.count(), 1, 'listed cost-rate row for the technician');
    const saleListed = listedRateRow(page, 'Salgspris', customerName);
    if (!(await saleListed.count())) {
      await chooseOption(page, page.getByRole('combobox', { name: 'Kunde' }), customerName);
      await page.fill('#sale-rate', '650');
      await page.locator('#sale-from').fill('2020-01-01');
      await page.getByRole('button', { name: 'Gem salgspris' }).click();
      await page.getByText('Salgspris gemt', { exact: true }).waitFor();
    }
    await saleListed.first().waitFor();
    assert.equal(await saleListed.count(), 1, 'listed sale-rate row for the customer');
    await page.close();
  });

  await step('technician registers time and submits it', async () => {
    const page = await login(TECH);
    await page.goto(APP + machinePath);
    await page.getByRole('button', { name: 'Start tid' }).click();
    await page.getByRole('button', { name: 'Stop tid' }).waitFor();
    await page.getByPlaceholder('Beskriv det udførte arbejde...').fill('Pilot kontrol');
    await page.waitForTimeout(32000);
    await page.getByRole('button', { name: 'Stop tid' }).click();
    await page.getByText('Tid stoppet', { exact: true }).waitFor();
    await page.getByTitle('Indsend til godkendelse').click();
    await page.getByText('Indsendt', { exact: true }).waitFor();
    await page.goto(APP + '/dashboard');
    await page.getByRole('tab', { name: 'Opgaver' }).click();
    await page.getByRole('button', { name: new RegExp(machineName) }).click();
    await page.getByText(taskTitle).click();
    await page.getByRole('button', { name: 'Start arbejde' }).click();
    await page.getByRole('button', { name: 'Stop arbejde' }).waitFor();
    await page.waitForTimeout(32000);
    await page.getByRole('button', { name: 'Stop arbejde' }).click();
    await page.getByText('Arbejde afsluttet', { exact: true }).waitFor();
    await page.goto(APP + '/tidsregistrering');
    await page.getByRole('link', { name: machineName }).first().waitFor();
    assert.equal(await page.getByTitle('Godkend').count(), 0);
    await page.close();
  });

  await step('leader approves the submitted time', async () => {
    const page = await login(LEADER);
    await page.goto(APP + '/tidsregistrering');
    const rows = page.getByRole('row').filter({ hasText: machineName });
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    const approveButtons = page.getByTitle('Godkend');
    assert.equal(await approveButtons.count(), 2);
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      const before = await approveButtons.count();
      assert.equal(before, remaining);
      await approveButtons.first().click();
      const deadline = Date.now() + 8000;
      let after = before;
      while (Date.now() < deadline) {
        after = await approveButtons.count();
        if (after < before) break;
        if (await page.getByText('Godkendelse fejlede', { exact: true }).count()) break;
        await page.waitForTimeout(100);
      }
      if (after >= before) {
        const visible = await visibleToastText(page, 'Godkendelse fejlede')
          || (await page.getByText('Godkendelse fejlede').count()
            ? (await page.getByText('Godkendelse fejlede').first().innerText()).trim()
            : 'Godkend button remained and no approval error was visible');
        throw new Error(`Approval did not clear Godkend: ${visible}`);
      }
    }
    assert.equal(await approveButtons.count(), 0);
    assert.ok(await page.getByText('Godkendt').count());
    await page.close();
  });

  await step('finance can open payroll export and cannot open invoices', async () => {
    const page = await login(FINANCE);
    const periodsLoaded = page.waitForResponse(
      (response) => response.url().includes('/payroll-periods') && response.request().method() === 'GET' && response.ok(),
    );
    await page.goto(APP + '/lon');
    await page.getByRole('heading', { name: 'Løn', exact: true }).waitFor();
    await periodsLoaded;
    const today = localDay();
    const periodSelect = page.locator('select').filter({ has: page.locator('option', { hasText: /Åben|Lukket/ }) });
    const readPeriods = async () => {
      if (!(await periodSelect.count())) return [];
      const labels = await periodSelect.locator('option').allTextContents();
      return labels.map(parsePeriodOption).filter(Boolean);
    };
    await page.getByRole('button', { name: 'Opret lønperiode' }).waitFor();
    let periods = await readPeriods();
    const usableOpen = periods.find((period) => period.open && period.start <= today && period.end >= today);
    if (usableOpen) {
      await periodSelect.selectOption({ label: usableOpen.label });
    } else {
      const coveringClosed = periods.find((period) => !period.open && period.start <= today && period.end >= today);
      if (coveringClosed) {
        throw new Error(`closed payroll period ${coveringClosed.label} already covers ${today}`);
      }
      let start = `${today.slice(0, 8)}01`;
      let end = today;
      if (periods.some((period) => periodsOverlap(start, end, period.start, period.end))) {
        const latestEnd = periods
          .filter((period) => periodsOverlap(start, end, period.start, period.end))
          .map((period) => period.end)
          .sort()
          .at(-1);
        start = addLocalDays(latestEnd, 1);
        assert.ok(start <= end, `no payroll dates remain between ${start} and ${end}`);
      }
      const startInput = page.locator('input[type=date]').nth(0);
      const endInput = page.locator('input[type=date]').nth(1);
      await startInput.fill(start);
      await endInput.fill(end);
      await page.getByRole('button', { name: 'Opret lønperiode' }).click();
      const created = page.getByText('Lønperiode oprettet', { exact: true });
      const createFailed = page.getByText('Lønperioden blev ikke oprettet', { exact: true });
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        periods = await readPeriods();
        if (periods.some((period) => period.open && period.start <= today && period.end >= today)) break;
        if (await createFailed.count()) break;
        if (await created.count()) break;
        await page.waitForTimeout(100);
      }
      periods = await readPeriods();
      const openAfterCreate = periods.find((period) => period.open && period.start === start && period.end === end)
        || periods.find((period) => period.open && period.start <= today && period.end >= today);
      if (openAfterCreate) {
        await periodSelect.selectOption({ label: openAfterCreate.label });
      } else {
        const visible = await visibleToastText(page, 'Lønperioden blev ikke oprettet')
          || 'payroll period was not created and no open period covers today';
        throw new Error(visible);
      }
    }
    await page.getByRole('heading', { name: 'Godkendte tider' }).waitFor();
    const candidates = page.getByRole('row').filter({ hasText: 'Test Technician' });
    await candidates.first().waitFor();
    const candidateCount = await candidates.count();
    assert.ok(candidateCount >= 1);
    for (let i = 0; i < candidateCount; i += 1) {
      await candidates.nth(i).getByRole('checkbox').click();
    }
    await page.getByRole('button', { name: 'Tilføj valgte tider til kladde' }).click();
    await page.getByRole('button', { name: 'Afslut og eksportér' }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Hent midlertidig CSV' }).click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /\.csv$/i);
    await page.goto(APP + '/invoices');
    await page.waitForURL(APP + '/dashboard');
    assert.equal(await page.getByRole('link', { name: 'Fakturaer' }).count(), 0);
    await page.close();
  });

  await step('admin adds an inventory part', async () => {
    const page = await login(ADMIN);
    await page.goto(APP + '/inventory');
    await page.getByRole('heading', { name: 'Lagerbeholdning' }).waitFor();
    await page.getByRole('button', { name: 'Tilføj reservedel' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('Reservedelsnavn').fill(partName);
    await dialog.getByPlaceholder('Art.nr.').fill(partNumber);
    await dialog.getByText('Beholdning', { exact: true }).locator('..').locator('input').fill('4');
    await dialog.getByRole('button', { name: 'Tilføj', exact: true }).click();
    await page.getByRole('cell', { name: partName, exact: true }).waitFor();
    await page.close();
  });

  await step('leader invoices the approved work and the uninvoiced overview updates', async () => {
    const page = await login(LEADER);
    await page.goto(APP + '/dashboard');
    const widget = page.getByTestId('uninvoiced-work-widget');
    await widget.waitFor();
    await widget.getByText(/\d+ åbne kilder klar til fakturering/).waitFor();
    const before = await widget.innerText();
    assert.match(before, /[1-9]\d* åbne kilder klar til fakturering/);
    await page.goto(APP + '/invoices');
    await page.getByRole('heading', { name: 'Fakturaer' }).waitFor();
    await page.getByRole('heading', { name: 'Klar til fakturering' }).waitFor();
    const source = page.locator('[data-testid^=uninvoiced-source-]').filter({ hasText: taskTitle });
    await source.waitFor();
    await source.locator('input[type=checkbox]').check();
    const saleName = page.getByPlaceholder('Kundenavn til salget');
    if (await saleName.count()) await saleName.fill(customerName);
    await page.getByRole('button', { name: 'Opret kladde' }).click();
    await page.getByText('Kladde oprettet', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Se' }).first().click();
    await page.getByRole('button', { name: 'Gennemgå og færdiggør' }).click();
    await page.getByText('Faktura færdiggjort', { exact: true }).waitFor();
    await page.goto(APP + '/dashboard');
    const afterWidget = page.getByTestId('uninvoiced-work-widget');
    await afterWidget.getByText(/\d+ åbne kilder klar til fakturering/).waitFor();
    const after = await afterWidget.innerText();
    assert.notEqual(after, before);
    assert.match(after, /0 åbne kilder klar til fakturering/);
    await page.close();
  });

  await step('core pilot pages fit a phone viewport', async () => {
    const admin = await login(ADMIN, PHONE);
    for (const [path, heading] of [
      ['/dashboard', 'Dashboard'],
      [machinePath, machineName],
      ['/kunder', 'Kunder og arbejdsordrer'],
      ['/tidsregistrering', 'Tidsregistrering'],
      ['/inventory', 'Lagerbeholdning'],
      ['/invoices', 'Fakturaer'],
      ['/lon', 'Løn'],
    ]) {
      await admin.goto(APP + path);
      if (path === machinePath) await admin.getByText(machineName).first().waitFor();
      else await admin.getByRole('heading', { name: heading, exact: heading === 'Løn' }).first().waitFor();
      await assertFitsPhone(admin, path);
    }
    await admin.getByRole('button', { name: 'Åbn menu' }).click();
    await admin.getByRole('link', { name: 'Revisionslog' }).waitFor();
    await admin.close();

    const finance = await login(FINANCE, PHONE);
    await finance.goto(APP + '/lon');
    await finance.getByRole('heading', { name: 'Løn', exact: true }).waitFor();
    await assertFitsPhone(finance, '/lon finance');
    await finance.close();
  });

  assert.equal(passed, EXPECTED_STEPS, `expected ${EXPECTED_STEPS} passed steps`);
  console.log(`pilot e2e passed: ${passed}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}

if (process.exitCode) {
  console.error(`pilot e2e failed after ${passed} passed steps`);
} else if (passed !== EXPECTED_STEPS) {
  console.error(`pilot e2e passed ${passed} of ${EXPECTED_STEPS} steps`);
  process.exitCode = 1;
}
