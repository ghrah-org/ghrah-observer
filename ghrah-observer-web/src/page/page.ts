import type { PropType } from "vue";
import { defineComponent, h, onBeforeUnmount, shallowRef } from "vue";
import { connection } from "../connection.ts";
import type { DesktopAuthController } from "../desktop-auth.ts";
import { DesktopBar } from "../desktop-bar.ts";
import { t } from "../desktop/locale.ts";
import type { PublishedNode } from "../directory.ts";
import { createHost } from "../host.ts";
import { useViews } from "../views.ts";
import { directoryStream } from "./stream.ts";

export const Page = defineComponent({
  props: {
    auth: Object as PropType<DesktopAuthController>,
  },
  setup({ auth }) {
    const roots = shallowRef<readonly PublishedNode[]>([]);
    const address = new URL("/observer/events", location.href).href;
    const { api, report, status } = connection(address, () => stream.connect(), () => {
      stream.close();
      report("disconnected");
    });
    const views = useViews(createHost(api, auth ? {
      session: auth.session,
      onUnauthorized: auth.onUnauthorized,
      onLocked: auth.onLocked,
    } : {}), t);
    const stream = directoryStream(address, directory => {
      views.update(directory.nodes, directory.epoch);
      roots.value = directory.nodes.filter(node => !node.parent);
    }, report);

    function retry() {
      stream.close();
      stream.connect();
    }

    stream.connect();
    onBeforeUnmount(stream.close);
    return () => {
      const invalid = status.value === "invalid";
      const offline = !roots.value.length && (status.value === "reconnecting" || status.value === "disconnected");
      const viewsByRoot = roots.value.map(node => views.render(node));
      if (invalid || offline) {
        viewsByRoot.unshift(h("div", { key: "directory-error", class: "obs-error obs-directory-error", role: "alert" }, [
          invalid ? t.directoryInvalid : t.directoryOffline,
          h("button", { type: "button", onClick: retry }, t.retry),
        ]));
      }
      const content = h("main", viewsByRoot);
      if (auth?.enabled.value && auth.user.value) {
        return h("div", { class: "obs-desktop-shell" }, [
          h(DesktopBar, {
            user: auth.user.value,
            status: status.value,
            onLock: auth.lock,
            onLogout: auth.logout,
            onSaveProfile: auth.saveProfile,
            onChangePassword: auth.changePassword,
          }),
          content,
        ]);
      }
      return content;
    };
  },
});
