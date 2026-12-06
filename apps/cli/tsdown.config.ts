import { PIPELINES_DIR, ROLES_DIR, TEMPLATES_DIR } from "@batonix/assets";
import { defineConfig } from "tsdown";

/**
 * The published `batonix` package is one bundle: the internal @batonix/* packages are
 * inlined, the npm dependencies stay imports. All build output lives in dist/: the bundle
 * in dist/bin/, the assets next to it in dist/roles, dist/templates and dist/pipelines,
 * one folder up from the code, where @batonix/assets looks for them.
 */
export default defineConfig({
  entry: { "bin/cli": "src/cli.ts" },
  format: "esm",
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  dts: false,
  fixedExtension: false,
  deps: { alwaysBundle: [/^@batonix\//] },
  copy: [ROLES_DIR, TEMPLATES_DIR, PIPELINES_DIR],
});
