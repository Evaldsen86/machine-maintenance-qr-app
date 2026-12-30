// Checks demo-mode gating and production bundle contents. Does not print secrets.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

const appMode = read('src/lib/appMode.ts');
assert.match(appMode, /VITE_DEMO_MODE === 'true'/);
assert.match(appMode, /import\.meta\.env\.DEV/);
assert.match(appMode, /!isApiConfigured\(\)/);

const useAuth = read('src/hooks/useAuth.tsx');
assert.match(useAuth, /\/auth\/me/);
assert.match(useAuth, /clearSession\(\)/);
assert.match(useAuth, /if \(isApiConfigured\(\)\)/);
assert.match(useAuth, /A failed API login must never open or keep a local session/);
assert.match(useAuth, /import\('@\/demo\/demoAuth'\)/);
const apiLoginBlock = useAuth.slice(useAuth.indexOf('if (isApiConfigured())'), useAuth.indexOf('if (import.meta.env.DEV && isDemoMode)'));
assert.equal(apiLoginBlock.includes('findDemoUser'), false);

const mapper = read('src/lib/mapApiUser.ts');
for (const role of ['admin', 'leader', 'finance', 'lagermand', 'technician', 'blacksmith', 'mechanic', 'driver']) {
  assert.match(mapper, new RegExp(`'${role}'`));
}

const walk = (dir, files = []) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
};

const dist = new URL('dist', root);
try {
  const files = walk(dist.pathname).filter((file) => /\.(js|css|html)$/.test(file));
  assert.ok(files.length > 0, 'production build output is missing');
  const banned = ['findDemoUser', 'demoAuth', 'Lokal demotilstand', 'lars@example.com', 'vilkårlig adgangskode'];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const needle of banned) {
      assert.equal(text.includes(needle), false, `${needle} found in production build`);
    }
  }
} catch (error) {
  if (error && error.code === 'ENOENT') {
    throw new Error('Run npm run build before test:auth-hardening');
  }
  throw error;
}

console.log('auth hardening checks passed');
console.log(pathToFileURL(root.pathname).href);
