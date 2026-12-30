import { h, nextTick, ref, type Ref, type VNode } from "vue";
import { icon } from "./art.ts";
import { t } from "./locale.ts";
import type { Entry, Actions } from "./entries.ts";
import { preferences } from "./protocol.ts";
import { badge } from "./badge.ts";

// Web 构件名和选装程序的登记名跨重启稳定，启动命令仍使用本次发布标识。
export function pinKey(item: Entry) {
  if (item.node) return item.node.component;
  return item.key === preferences ? preferences : "@program:" + item.title;
}

export function useLauncher(actions: Actions, dismiss: () => void, unpinned: Set<string>, failed: Ref<boolean>) {
  const query = ref("");
  const search = ref<HTMLInputElement>();
  function focus() {
    query.value = "";
    void nextTick(() => search.value?.focus());
  }
  function open(item: Entry) {
    dismiss();
    actions.open(item);
  }
  function shortcut(item: Entry) {
    return h("button", {
      key: item.key, "data-obs-entry": item.key, title: item.title, disabled: actions.disabled(item), onClick: () => open(item),
    }, [badge(item), h("span", item.title)]);
  }

  function pinAction(item: Entry) {
    const name = pinKey(item);
    const pinned = !unpinned.has(name);
    const label = (pinned ? t.unpin : t.pin) + item.title;
    return { label, pinned, toggle() {
      if (pinned) unpinned.add(name);
      else unpinned.delete(name);
    } };
  }

  function launcherItem(item: Entry) {
    const { label, pinned, toggle } = pinAction(item);
    return h("div", { key: item.key }, [
      shortcut(item),
      h("button", { class: "obs-pin", title: label, "aria-label": label, "aria-pressed": pinned,
        onClick: toggle,
      }, [icon("pin")]),
    ]);
  }

  function launcher(entries: Entry[], top: boolean, footer: VNode | null) {
    const matched = entries.filter(item => (item.title + " " + (item.node?.id ?? ""))
      .toLowerCase().includes(query.value.trim().toLowerCase()));
    return h("section", { class: ["obs-popup", "obs-launcher", { "from-top": top }], id: "obs-launcher", "aria-label": t.launcher }, [
      h("label", [icon("search"), h("input", {
        ref: search, placeholder: t.search, "aria-label": t.search, value: query.value,
        onInput: (e: Event) => { query.value = (e.target as HTMLInputElement).value; },
        onKeydown(e: KeyboardEvent) {
          if (e.repeat) { if (e.key === "Enter") e.preventDefault(); return; }
          const first = matched[0];
          if (e.key === "Enter" && !e.isComposing && first && !actions.disabled(first)) open(first);
        },
      })]),
      failed.value && h("small", { role: "status" }, t.notSaved),
      matched.length ? h("div", matched.map(launcherItem)) : h("p", t.noMatch),
      footer,
    ]);
  }

  return { render: launcher, shortcut, focus, pinAction,
    pinned: (item: Entry) => !!item.app || !unpinned.has(pinKey(item)),
  };
}
