// The one place the page talks to the server. BR-34: no reply, a network
// error, and a 5xx all count as "network" — the caller treats them the same
// (offline toast / can't-reach state), never as a normal error envelope.

type ApiOk = { ok: true; status: number; data: unknown };
type ApiError = { ok: false; status: number; error: { code: string; field: string | null }; data: unknown };
type ApiNetwork = { ok: false; network: true };
export type ApiResult = ApiOk | ApiError | ApiNetwork;

const TIMEOUT_MS = 10_000;

export async function api(method: string, path: string, body?: unknown): Promise<ApiResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      signal: controller.signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, network: true };
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 500) return { ok: false, network: true };

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const error = data && typeof data === "object" && "error" in data
      ? (data as { error: { code: string; field: string | null } }).error
      : { code: "UNKNOWN", field: null };
    return { ok: false, status: response.status, error, data };
  }

  return { ok: true, status: response.status, data };
}
