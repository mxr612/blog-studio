import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: {
      protocol: "src/protocol/index.ts",
    },
    format: ["esm"],
    dts: true,
    clean: false,
    sourcemap: true,
    target: "es2022",
  },
  {
    entry: {
      markdown: "src/server/markdown.ts",
    },
    format: ["esm"],
    dts: true,
    clean: false,
    sourcemap: true,
    splitting: false,
    target: "es2022",
  },
  {
    entry: {
      server: "src/server/index.ts",
      nuxt: "src/nuxt/index.ts",
    },
    format: ["esm"],
    dts: true,
    clean: false,
    sourcemap: true,
    target: "node22",
    removeNodeProtocol: false,
    external: [/^node:/],
  },
]);
