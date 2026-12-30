import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const certDir = path.join(rootDir, "certs");
const keyPath = path.join(certDir, "dev.key");
const certPath = path.join(certDir, "dev.crt");
const hasHttpsCerts = fs.existsSync(keyPath) && fs.existsSync(certPath);

const apiProxyTarget =
  process.env.API_PROXY || process.env.VITE_API_PROXY || "http://127.0.0.1:8888";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    https: hasHttpsCerts
      ? {
          key: fs.readFileSync(keyPath),
          cert: fs.readFileSync(certPath),
        }
      : undefined,
    watch: {
      ignored: ["**/data/**", "**/backend/**"],
    },
    proxy: {
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
        secure: false,
        // Playwright login / long sync — short default causes NetworkError in the browser
        timeout: 300_000,
        proxyTimeout: 300_000,
        configure: (proxy) => {
          proxy.on("error", (err, _req, res) => {
            console.error("[vite proxy /api]", err.message);
            if (res && "writeHead" in res && !res.headersSent) {
              res.writeHead(502, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ detail: `پروکسی Vite به backend نرسید: ${err.message}` }));
            }
          });
          proxy.on("proxyRes", (proxyRes) => {
            const raw = proxyRes.headers["set-cookie"];
            if (!raw) return;
            const cookies = Array.isArray(raw) ? raw : [raw];
            proxyRes.headers["set-cookie"] = cookies.map((cookie) =>
              cookie.replace(/;\s*Domain=[^;]+/gi, "").replace(/;\s*Secure/gi, ""),
            );
          });
        },
      },
    },
  },
});
