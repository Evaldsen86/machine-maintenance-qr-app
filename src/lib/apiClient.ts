const ACCESS_TOKEN_KEY = "maskiina_access_token";

export const getApiBaseUrl = (): string => {
  const raw = import.meta.env.VITE_API_URL as string | undefined;
  if (!raw) return "";
  return raw.replace(/\/$/, "");
};

export const isApiConfigured = (): boolean => Boolean(getApiBaseUrl());

export const getAccessToken = (): string | null =>
  localStorage.getItem(ACCESS_TOKEN_KEY);

export const setAccessToken = (token: string | null) => {
  if (!token) localStorage.removeItem(ACCESS_TOKEN_KEY);
  else localStorage.setItem(ACCESS_TOKEN_KEY, token);
};

export class ApiClientError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

type ApiOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  auth?: boolean;
};

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiOptions = {}
): Promise<T> {
  const base = getApiBaseUrl();
  if (!base) {
    throw new ApiClientError("API er ikke konfigureret (VITE_API_URL mangler).", 0);
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (options.auth !== false) {
    const token = getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${base}${path.startsWith("/") ? path : `/${path}`}`, {
    // The page URL may hold a public QR token, which must stay out of Referer logs.
    referrerPolicy: "no-referrer",
    ...options,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && headers.Authorization) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
  if (!res.ok) {
    throw new ApiClientError(
      json?.message || `API-fejl (${res.status})`,
      res.status,
      json?.details
    );
  }
  return json as T;
}

export const SESSION_EXPIRED_EVENT = "maskiina:session-expired";

export async function apiBlob(path: string): Promise<Blob> {
  const token = getAccessToken();
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    referrerPolicy: "no-referrer",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new ApiClientError(`API-fejl (${res.status})`, res.status);
  return res.blob();
}
