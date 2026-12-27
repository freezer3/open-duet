import { createServer } from "node:http";
import type { Plugin } from "vite";
import { localHeaders, readRemoteAccess, refuseRemote } from "../lib/remote-gate";

const RETRY_MS = 2_000;
// A userspace tailscaled forwards every port of its node to 127.0.0.1, past `serve` and its identity
// header. It never dials ::1, so there only `serve` can reach the gate.
const GATE_HOST = "::1";

// Requests from the private network arrive on their own loopback port, so where a
// request came in, not a header, decides that it is remote. The local port is untouched.
export function remoteAccess(): Plugin {
  return {
    name: "remote-access",
    configurePreviewServer(server) {
      const access = readRemoteAccess(process.env);
      if (!access) return;
      const localOrigin = `http://localhost:${server.config.preview.port}`;
      const port = Number(process.env.AGENCY_REMOTE_PORT?.trim() || 3101);
      const gate = createServer((request, response) => {
        const refusal = refuseRemote(request, access);
        if (refusal) {
          response.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
          response.end(JSON.stringify({ error: refusal }));
          return;
        }
        request.headers = localHeaders(request.headers, localOrigin);
        response.setHeader("x-frame-options", "DENY");
        response.setHeader("content-security-policy", "frame-ancestors 'none'");
        response.setHeader("referrer-policy", "same-origin");
        server.middlewares(request, response);
      });
      let retry: NodeJS.Timeout | undefined;
      const listen = () => gate.listen(port, GATE_HOST);
      // A busy port must not stop the local app: say so and keep trying.
      gate.on("error", (error) => {
        server.config.logger.error(`Remote access is off for now: ${error.message}`);
        retry = setTimeout(listen, RETRY_MS);
      });
      gate.on("listening", () => server.config.logger.info(`  Remote gate for ${access.origin} on [${GATE_HOST}]:${port}`));
      listen();
      const close = server.close.bind(server);
      server.close = async () => {
        clearTimeout(retry);
        gate.close();
        gate.closeAllConnections();
        await close();
      };
    },
  };
}
