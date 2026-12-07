import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

function copyCssPlugin(): Plugin {
  return {
    name: "copy-blog-prose-css",
    closeBundle() {
      const distDir = path.resolve(import.meta.dirname, "dist");
      mkdirSync(distDir, { recursive: true });
      copyFileSync(
        path.resolve(import.meta.dirname, "src/styles/blog-prose.css"),
        path.join(distDir, "blog-prose.css"),
      );
    },
  };
}

export default defineConfig({
  plugins: [vue() as unknown as Plugin, copyCssPlugin()],
  build: {
    lib: {
      entry: path.resolve(import.meta.dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "index.js",
    },
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      external: ["vue", "mermaid", "@mxr612/blog-sdk", "@mxr612/blog-sdk/protocol"],
    },
  },
});
