import type { IncomingHttpHeaders } from "node:http";

export type RemoteAccess = { origin: string; user: string };

/** Both settings or none: half a configuration must never open the door. */
export function readRemoteAccess(env: Record<string, string | undefined>): RemoteAccess | null {
  const origin = env.AGENCY_REMOTE_ORIGIN?.trim() ?? "";
  const user = env.AGENCY_REMOTE_USER?.trim().toLowerCase() ?? "";
  if (!origin && !user) return null;
  if (!origin || !user) throw new Error("Set both AGENCY_REMOTE_ORIGIN and AGENCY_REMOTE_USER, or neither.");
  if (!origin.startsWith("https://") || new URL(origin).origin !== origin) {
    throw new Error("AGENCY_REMOTE_ORIGIN must look like https://agency.example.ts.net, without a path.");
  }
  return { origin, user };
}

type RemoteRequest = { method?: string; url?: string; headers: IncomingHttpHeaders };

/** Why a request from the private network is turned away, or null when it may pass.
 *  `tailscale serve` removes any Tailscale-User-Login the caller sent and writes its own. */
export function refuseRemote(request: RemoteRequest, access: RemoteAccess): string | null {
  const { headers, method, url = "/" } = request;
  if (headers["tailscale-user-login"]?.toString().toLowerCase() !== access.user) return "This account has no access.";
  if (headers.host !== new URL(access.origin).host) return "Unknown address.";
  // Vite and Cloudflare debug pages stay on this computer.
  if (!url.startsWith("/") || /^\/+(?:__|cdn-cgi)/i.test(resolvedPath(url))) return "Not available remotely.";
  const reads = method === "GET" || method === "HEAD";
  if (headers.origin === undefined ? !reads : headers.origin !== access.origin) return "Blocked origin.";
  const site = headers["sec-fetch-site"];
  const opensPage = headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document";
  if (site !== undefined && site !== "same-origin" && site !== "none" && !(reads && opensPage)) return "Blocked origin.";
  return null;
}

/** The path the app will see: the server resolves `/./` and `/x/../` after the gate. */
function resolvedPath(url: string) {
  try {
    return decodeURIComponent(new URL(`http://app${url}`).pathname);
  } catch {
    return "/__malformed";
  }
}

/** The app compares Origin with its own address, so it sees an accepted request as its
 *  own page's. Everything that marks a caller as a local agent or a proxy is dropped. */
export function localHeaders(headers: IncomingHttpHeaders, localOrigin: string): IncomingHttpHeaders {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(?:x-radar-|x-forwarded-|x-real-ip$|tailscale-|forwarded$)/.test(name)));
  return { ...kept, host: new URL(localOrigin).host, ...(headers.origin === undefined ? {} : { origin: localOrigin }) };
}
