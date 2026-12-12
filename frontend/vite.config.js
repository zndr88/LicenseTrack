import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { APP_VERSION } from "./src/version.js";
import { readBuildMetadata } from "./build/buildMetadata.js";

const metadata = readBuildMetadata(APP_VERSION, fileURLToPath(new URL(".", import.meta.url)), process.env);
const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000";
const CUSTOM_CSS_LINK = /\s*<!-- Company stylesheet[^\n]*-->|\s*<link rel="stylesheet" href="\/custom\.css"[^>]*>/g;

// The demo has no server, so it drops the company stylesheet link.
const dropCustomCssInDemo = (mode) => ({
  name: "drop-custom-css-in-demo",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => (mode === "demo" ? html.replace(CUSTOM_CSS_LINK, "") : html),
  },
});

export default defineConfig(({ mode }) => ({
  plugins: [react(), dropCustomCssInDemo(mode)],
  define: {
    "import.meta.env.VITE_BUILD_LABEL": JSON.stringify(metadata.label),
    "import.meta.env.VITE_BUILD_TOOLTIP": JSON.stringify(metadata.tooltip),
  },
  // The app build uses an absolute base so deep links such as /licenses/12
  // still load /assets/*. The demo build stays relative for its Pages sub-path.
  base: mode === "demo" ? "./" : "/",
  build: {
    outDir: mode === "demo" ? "dist-demo" : "dist",
  },
  server: {
    proxy: {
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
      },
      ...(mode === "demo" ? {} : { "/custom.css": { target: apiProxyTarget, changeOrigin: true } }),
    },
  },
}));
