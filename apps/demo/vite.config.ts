import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import data from "./snapshot/data.json" with { type: "json" };

const at = (p: string) => path.resolve(import.meta.dirname, p);

export default defineConfig({
  root: at("."),
  base: "/cutpilot/",
  publicDir: at("snapshot/public"),
  css: { postcss: at("../web") },
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: [
      { find: "@/lib/client", replacement: at("src/client.ts") },
      { find: /^next\/(link|navigation)$/, replacement: at("src/next.tsx") },
      { find: "@", replacement: at("../web") },
    ],
    dedupe: ["react", "react-dom", "zod"],
  },
  build: { outDir: at("dist"), emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false }, rolldownOptions: { onwarn: (w, log) => w.code === "MODULE_LEVEL_DIRECTIVE" || log(w) } },
  plugins: [
    {
      // GitHub Pages has no rewrites, so every address gets a page of its own.
      name: "pages",
      closeBundle() {
        for (const dir of ["projects", ...data.projects.map((p) => `projects/${p.state.project.id}`)]) {
          mkdirSync(at(`dist/${dir}`), { recursive: true });
          copyFileSync(at("dist/index.html"), at(`dist/${dir}/index.html`));
        }
        copyFileSync(at("dist/index.html"), at("dist/404.html"));
      },
    },
  ],
});
