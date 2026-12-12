const API_BASE = import.meta.env.VITE_API_BASE ?? window.location.pathname.replace(/\/[^/]*$/, "");

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new ApiError(body.error ?? "request failed", resp.status);
  }
  if (resp.status === 204) return undefined as T;
  return resp.json();
}

export const api = {
  register: (email: string, password: string) =>
    request<{ token: string; userId: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  login: (email: string, password: string) =>
    request<{ token: string; userId: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  credentialStatus: (token: string) =>
    request<{ hasPaper: boolean; hasLive: boolean }>("/api/credentials/alpaca/status", {}, token),
  setCredentials: (token: string, apiKey: string, apiSecret: string, isPaper: boolean) =>
    request<void>(
      "/api/credentials/alpaca",
      { method: "PUT", body: JSON.stringify({ apiKey, apiSecret, isPaper }) },
      token
    ),
};
