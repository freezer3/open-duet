import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { Plugin } from "vite";

const CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
  ".webp": "image/webp",
};

// Agents add card images to public/ while the server runs. A build copies
// public/ once, so the built app would answer 404 for every later image.
// ponytail: whole files only, add Range support if a long video needs seeking.
export function livePublic(): Plugin {
  return {
    name: "live-public",
    configurePreviewServer(server) {
      const publicRoot = resolve(server.config.root, "public") + sep;
      server.middlewares.use(async (request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        try {
          const file = resolve(publicRoot, `.${decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)}`);
          const contentType = CONTENT_TYPES[extname(file).toLowerCase()];
          if (!contentType || !file.startsWith(publicRoot)) return next();
          const info = await stat(file);
          if (!info.isFile()) return next();
          response.writeHead(200, { "content-type": contentType, "content-length": info.size, "cache-control": "no-cache" });
          if (request.method === "HEAD") return response.end();
          createReadStream(file).on("error", () => response.destroy()).pipe(response);
        } catch {
          next();
        }
      });
    },
  };
}
