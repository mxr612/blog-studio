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
      citations: "src/server/citations.ts",
      server: "src/server/index.ts",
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
