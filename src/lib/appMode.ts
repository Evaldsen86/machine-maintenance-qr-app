import { isApiConfigured } from '@/lib/apiClient';

/**
 * Local demo mode exists only on the Vite dev server when the demo flag is set
 * and the API is not configured. Production builds replace `import.meta.env.DEV`
 * with `false`, which removes demo login.
 *
 * The flag is `VITE_DEMO_MODE=true`. `npm run demo` loads that flag from `.env.demo`.
 */
export const isDemoMode: boolean =
  import.meta.env.DEV &&
  import.meta.env.VITE_DEMO_MODE === 'true' &&
  !isApiConfigured();
