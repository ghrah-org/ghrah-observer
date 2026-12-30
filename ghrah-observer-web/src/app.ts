import { createApp, defineComponent, h } from "vue";
import { Desktop } from "./desktop/shell.ts";
import { useDesktopAuth } from "./desktop-auth.ts";
import { DesktopGreeter } from "./desktop-greeter.ts";
import { readDesktopPreferences } from "./desktop-theme.ts";
import { Page } from "./page/page.ts";

import { openPreferences } from "./desktop/desktop-prefs.ts";
const preferences = location.pathname === "/desktop" ? await openPreferences(window) : undefined;
const Root = defineComponent({
  setup() {
    const auth = useDesktopAuth();
    const isDesktop = location.pathname === "/desktop";
    return () => {
      if (auth.phase.value === "checking") {
        return h("main", { class: "obs-boot-status" }, "正在连接远程桌面…");
      }
      if (auth.phase.value === "greeter" || auth.phase.value === "locked") {
        const wallpaper = readDesktopPreferences(auth.user.value).wallpaper;
        return h("main", { class: "obs-greeter-host" }, [
          h(DesktopGreeter, {
            locked: auth.phase.value === "locked",
            lockedUser: auth.user.value,
            hasUsers: auth.hasUsers.value,
            accounts: auth.accounts.value,
            wallpaper,
            busy: auth.busy.value,
            error: auth.error.value,
            onClearError: auth.clearError,
            onUnlock: (password: string) => { void auth.unlock(password); },
            onLogout: () => { void auth.logout(); },
            onLogin: (username: string, password: string) => { void auth.login(username, password); },
            onRegister: (username: string, password: string, displayName: string) => {
              void auth.register(username, password, displayName);
            },
          }),
        ]);
      }
      const sessionKey = auth.user.value?.user_id ?? "anonymous";
      return isDesktop
        ? h(Desktop, { preferences: preferences!, key: sessionKey, auth: auth.enabled.value ? auth : undefined })
        : h(Page, { key: sessionKey, auth });
    };
  },
});

createApp(Root).mount("#app");
