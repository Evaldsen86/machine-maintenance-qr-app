import { isApiConfigured } from '@/lib/apiClient';

/**
 * Local demo mode exists only on the Vite dev server started with `npm run demo`.
 * `import.meta.env.DEV` is replaced by `false` in production builds, which removes demo login.
 */
export const isDemoMode: boolean =
  import.meta.env.DEV && import.meta.env.MODE === 'demo' && !isApiConfigured();
