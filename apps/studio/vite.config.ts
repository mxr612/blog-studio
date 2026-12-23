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

function katexWoff2OnlyPostcssPlugin() {
  return {
    postcssPlugin: "studio-katex-woff2-only",
    Once(root: {
      walkAtRules: (
        name: string,
        cb: (atRule: {
          walkDecls: (
            prop: string,
            cb: (decl: { value: string }) => void,
          ) => void;
        }) => void,
      ) => void;
    }) {
      root.walkAtRules("font-face", (atRule) => {
        let isKatex = false;
        atRule.walkDecls("font-family", (decl) => {
          if (/^["']?KaTeX_/i.test(decl.value.trim())) {
            isKatex = true;
          }
        });
        if (!isKatex) return;
        atRule.walkDecls("src", (decl) => {
          const next = decl.value.replace(
            /(url\([^)]+\.woff2["']?\)\s*format\(["']woff2["']\))(?:\s*,\s*url\([^)]+\.(?:woff|ttf)["']?\)\s*format\(["'][^"']+["']\))+/gi,
            "$1",
          );
          if (next !== decl.value) {
            decl.value = next;
          }
        });
      });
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
    css: {
      postcss: {
        plugins: [katexWoff2OnlyPostcssPlugin()],
      },
    },
    resolve: {
      dedupe: ["katex"],
    },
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
