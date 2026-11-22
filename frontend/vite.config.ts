import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function stripCompilerRuntimeDirective() {
  const virtualId = "\0mao-react-compiler-runtime";
  let runtimePath: string | undefined;

  return {
    name: "mao-strip-react-compiler-runtime-directive",
    enforce: "pre" as const,
    async resolveId(source: string, importer?: string) {
      if (source !== "react-compiler-runtime") return null;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) return null;
      runtimePath = resolved.id;
      return virtualId;
    },
    load(id: string) {
      if (id !== virtualId || !runtimePath) return null;
      const code = readFileSync(runtimePath, "utf8").replace(
        /^\s*"use no memo";\s*/m,
        "",
      );
      return { code, map: null };
    },
  };
}

export default defineConfig({
  plugins: [stripCompilerRuntimeDirective(), react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/.pnpm/@xyflow") || id.includes("node_modules/@xyflow")) return "react-flow";
          if (id.includes("node_modules/.pnpm/react@") || id.includes("node_modules/.pnpm/react-dom@") || id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) return "react-vendor";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
});
