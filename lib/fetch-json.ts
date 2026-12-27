export const RETRY_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 60_000;
/** Sent by a proxy in front of the app: the app itself may have saved the write. */
const PROXY_STATUSES = new Set([502, 503, 504]);

/** `status` is null when no usable answer arrived, so a write may still have been saved. */
export class ApiError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

/** The only way the UI reads the API: resolves with an object that has `requiredKey`,
 *  or throws ApiError. Empty, cut-off and non-JSON answers, a server that is off and
 *  one that never answers all end up in the same place. */
export async function fetchJson<T extends object>(
  url: string | URL,
  requiredKey: keyof T & string,
  init: RequestInit = {},
  fetcher: typeof fetch = fetch,
): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
    text = await response.text();
  } catch {
    throw new ApiError("Agency is not answering.", null);
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch { /* reported below with the status */ }
  if (!response.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new ApiError(typeof message === "string" ? message : `Agency answered with an error (${response.status}).`, PROXY_STATUSES.has(response.status) ? null : response.status);
  }
  if (typeof body !== "object" || body === null || !(requiredKey in body)) {
    throw new ApiError("Agency sent an incomplete answer.", null);
  }
  return body as T;
}

export function postJson<T extends object>(url: string, requiredKey: keyof T & string, payload: unknown) {
  return fetchJson<T>(url, requiredKey, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}
