import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import vueDevTools from "vite-plugin-vue-devtools";

function devCspPlugin(): Plugin {
  return {
    name: "studio-dev-csp",
    apply: "serve",
    transformIndexHtml(html) {
      return html.replace(
        "default-src 'self' 'unsafe-inline'",
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' ws://127.0.0.1:* ws://localhost:*",
      );
    },
  };
}

export default defineConfig(({ command }) => {
  const isServe = command === "serve";

  return {
    base: isServe ? "/" : "./",
    plugins: [
      vue(),
      ...(isServe ? [vueDevTools(), devCspPlugin()] : []),
    ],
    build: {
      outDir: "dist/renderer",
      emptyOutDir: true,
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
    },
  };
});
