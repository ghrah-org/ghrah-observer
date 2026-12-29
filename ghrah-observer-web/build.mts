import { createHash } from "node:crypto";
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

cpSync(new URL("src/index.html", import.meta.url), new URL("dist/index.html", import.meta.url));
const styles = ["src/style.css", "src/desktop/style.css", "src/desktop/wallpaper.css", "src/desktop/calendar.css", "src/desktop/tools.css"];
writeFileSync(new URL("dist/style.css", import.meta.url),
  styles.map(path => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n"));
cpSync(
  new URL("node_modules/vue/dist/vue.esm-browser.prod.js", import.meta.url),
  new URL("dist/vue.js", import.meta.url),
);

const root = new URL("src/wallpapers/", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("wallpapers.json", root), "utf8"));
const expected = new Set(["wallpapers.json"]);
for (const work of catalog) {
  if (!/^[a-z-]+$/.test(work.id) || !work.title || !work.zh || !work.author || work.license !== "CC0-1.0"
    || !work.source.endsWith("/extras/" + work.id + ".jpg") || !work.attribution.endsWith("/Attribution-Extras")
    || !/^[0-9a-f]{64}$/.test(work.originalSha256)) throw Error("壁纸来源信息不完整");
  for (const tag of ["", "-small"]) {
    const name = "wall-" + work.id + tag + ".webp";
    const hash = createHash("sha256").update(readFileSync(new URL(name, root))).digest("hex");
    if (expected.has(name) || hash !== (tag ? work.thumbnailSha256 : work.sha256)) throw Error(name);
    expected.add(name);
  }
}
if (catalog.length !== 6 || readdirSync(root).some(file => !file.endsWith(".license") && !expected.has(file))) {
  throw Error("壁纸与离线清单不一致");
}
for (const name of expected) cpSync(new URL(name, root), new URL("dist/" + name, import.meta.url));
cpSync(new URL("../LICENSES/CC0-1.0.txt", import.meta.url), new URL("dist/CC0-1.0.txt", import.meta.url));
