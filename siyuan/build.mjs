import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "es2021",
  external: ["siyuan"],
  outfile: "index.js",
  sourcemap: false,
  minify: process.argv.includes("--production"),
  legalComments: "none",
});
await mkdir("i18n", { recursive: true });
await copyFile("src/styles.css", "index.css");
for (const locale of ["zh_CN", "en_US"]) {
  await copyFile(`src/i18n/${locale}.json`, `i18n/${locale}.json`);
}
