import { cpSync, readFileSync, writeFileSync } from "node:fs";

cpSync(new URL("src/index.html", import.meta.url), new URL("dist/index.html", import.meta.url));
const styles = ["src/style.css", "src/desktop/style.css"];
// 保持桌面壳的静态文件清单不变。壳自带的两枚图标和许可一起嵌入样式表。
const icons = new URL("src/desktop/icons/", import.meta.url);
const image = (name: string) =>
  `url("data:image/svg+xml;base64,${readFileSync(new URL(name, icons)).toString("base64")}")`;
writeFileSync(new URL("dist/style.css", import.meta.url), [
  ...styles.map(path => readFileSync(new URL(path, import.meta.url), "utf8")),
  `.obs-badge.grid { background-image: ${image("launcher.svg")}; }`,
  `/*! ${readFileSync(new URL("Fluent-MIT.txt", icons), "utf8")} */`,
  `.obs-badge.settings { background-image: ${image("settings.svg")}; }`,
].join("\n"));
cpSync(
  new URL("node_modules/vue/dist/vue.esm-browser.prod.js", import.meta.url),
  new URL("dist/vue.js", import.meta.url),
);
