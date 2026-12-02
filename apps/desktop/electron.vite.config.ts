import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

const rendererPolicy: Plugin = {
  name: "foina-renderer-policy",
  transformIndexHtml(_html, { server }) {
    const scriptSource = server ? "'self' 'unsafe-inline'" : "'self'";
    const connectSource = server ? "'self' ws://127.0.0.1:*" : "'none'";
    const directives = [
      "default-src 'none'",
      `script-src ${scriptSource}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      `connect-src ${connectSource}`,
      "base-uri 'none'",
      "form-action 'none'",
    ];

    return [{
      tag: "meta",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        content: directives.join("; "),
      },
      injectTo: "head-prepend",
    }];
  },
};

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), tailwindcss(), rendererPolicy],
    server: { host: "127.0.0.1" },
  },
});
