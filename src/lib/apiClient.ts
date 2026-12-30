let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export const getApiBaseUrl = (): string => {
  const raw = import.meta.env.VITE_API_URL as string | undefined;
  if (!raw) return "";
  return raw.replace(/\/$/, "");
};

export const isApiConfigured = (): boolean => Boolean(getApiBaseUrl());

export const getAccessToken = (): string | null => accessToken;

export const setAccessToken = (token: string | null) => {
  accessToken = token;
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
  retryOnUnauthorized?: boolean;
};

const parseJson = async (res: Response) => res.json().catch(() => ({}));

export async function refreshSession(): Promise<boolean> {
  if (!isApiConfigured()) return false;
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await parseJson(res);
      if (!res.ok || !json?.token) {
        accessToken = null;
        return false;
      }
      accessToken = json.token;
      return true;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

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
    referrerPolicy: "no-referrer",
    credentials: "include",
    ...options,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const json = await parseJson(res);
  const canRetry = options.auth !== false && options.retryOnUnauthorized !== false && res.status === 401 && !path.startsWith("/auth/login") && path !== "/auth/refresh";
  if (canRetry) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return apiRequest<T>(path, { ...options, retryOnUnauthorized: false });
    }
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
    credentials: "include",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) {
    const refreshed = await refreshSession();
    if (refreshed) return apiBlob(path);
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
  if (!res.ok) throw new ApiClientError(`API-fejl (${res.status})`, res.status);
  return res.blob();
}
