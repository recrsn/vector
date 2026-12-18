// The web app, served by Bun's full-stack server. In development Bun bundles
// it on request with hot reload; `bun build --compile` embeds it in the binary.
import index from "../../web/index.html";
import icon192 from "../../web/public/icon-192.png" with { type: "file" };
import icon512 from "../../web/public/icon-512.png" with { type: "file" };
import iconMaskable from "../../web/public/icon-maskable-512.png" with { type: "file" };
import iconSvg from "../../web/public/icon.svg" with { type: "file" };
import manifest from "../../web/public/manifest.webmanifest" with { type: "file" };
import sw from "../../web/public/sw.js" with { type: "file" };

const NO_CACHE = { "cache-control": "no-cache" };

/** Files the service worker and the manifest load from fixed root paths. */
function rootFile(path: string, headers: Record<string, string> = {}) {
  return () => new Response(Bun.file(path), { headers });
}

export const webRoutes = {
  "/sw.js": rootFile(sw, { "content-type": "text/javascript; charset=utf-8", ...NO_CACHE }),
  "/manifest.webmanifest": rootFile(manifest, { "content-type": "application/manifest+json", ...NO_CACHE }),
  "/icon.svg": rootFile(iconSvg),
  "/icon-192.png": rootFile(icon192),
  "/icon-512.png": rootFile(icon512),
  "/icon-maskable-512.png": rootFile(iconMaskable),
  "/*": index,
};
