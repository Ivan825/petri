import * as esbuild from "esbuild";
const watch = process.argv.includes("--watch");
const common = { bundle: true, platform: "node", target: "node20", logLevel: "info" };
const extension = await esbuild.context({
  ...common,
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  external: ["vscode"],
  format: "cjs",
  sourcemap: true,
});
// `petri check` CLI. The same bundle is committed at ../action/petri-check.mjs for the GitHub Action.
const cli = await esbuild.context({
  ...common,
  entryPoints: ["src/cli.ts"],
  outfile: "../action/petri-check.mjs",
  format: "esm",
  banner: { js: "#!/usr/bin/env node\n// Generated from extension/src/cli.ts by `npm run build`. Do not edit." },
});
// The online playground (docs/index.html, served by GitHub Pages) runs the same rules in the browser.
const playground = await esbuild.context({
  ...common,
  platform: "browser",
  target: "es2020",
  entryPoints: ["src/playground.ts"],
  outfile: "../docs/playground/petri-rules.js",
  format: "iife",
  globalName: "Petri",
  minify: true,
  banner: { js: "// Generated from extension/src/playground.ts by `npm run build`. Do not edit." },
});
if (watch) { await extension.watch(); await cli.watch(); await playground.watch(); }
else {
  await Promise.all([extension.rebuild(), cli.rebuild(), playground.rebuild()]);
  await Promise.all([extension.dispose(), cli.dispose(), playground.dispose()]);
  // The npm package (npx petri-check) ships the same bundle.
  const { copyFileSync, chmodSync } = await import("node:fs");
  copyFileSync("../action/petri-check.mjs", "../packages/petri-check/petri-check.mjs");
  chmodSync("../packages/petri-check/petri-check.mjs", 0o755);
}
