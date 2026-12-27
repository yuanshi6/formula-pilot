import { readFile, writeFile } from "node:fs/promises";
import { zipSync, strToU8 } from "fflate";

const files = ["plugin.json", "index.js", "index.css", "README.md"];
const entries = {};
for (const file of files) {
  entries[file] = strToU8(await readFile(file, "utf8"));
}
entries["i18n/zh_CN.json"] = strToU8(await readFile("i18n/zh_CN.json", "utf8"));
entries["i18n/en_US.json"] = strToU8(await readFile("i18n/en_US.json", "utf8"));
entries["LICENSE"] = new Uint8Array(await readFile("../LICENSE"));
await writeFile("package.zip", zipSync(entries, { level: 9 }));
