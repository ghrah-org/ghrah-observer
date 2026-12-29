import { createApp } from "vue";
import { Desktop } from "./desktop/shell.ts";
import { openPreferences } from "./desktop/desktop-prefs.ts";
import { Page } from "./page/page.ts";

const app = location.pathname === "/desktop"
  ? createApp(Desktop, { preferences: await openPreferences(window) })
  : createApp(Page);
app.mount("#app");
