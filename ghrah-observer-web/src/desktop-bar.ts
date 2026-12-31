import type { PropType } from "vue";
import { defineComponent, h, nextTick, onMounted, onUnmounted, ref, Teleport, useId, watch } from "vue";
import type {
  DesktopColorMode, DesktopPreferences, DesktopTextScale, DesktopWallpaper,
} from "./desktop-theme.ts";
import {
  avatarGlyph, desktopColorModes, desktopTextScales, desktopWallpapers, readDesktopPreferences,
} from "./desktop-theme.ts";
import { icon } from "./desktop/art.ts";
import type { ObserverConnectionState, ObserverUser } from "./host-contract.ts";

const connectionLabels: Record<ObserverConnectionState, string> = {
  connecting: "连接中",
  connected: "已连接",
  reconnecting: "重连中",
  disconnected: "已断开",
  invalid: "目录异常",
};

/** 可嵌入 /desktop 顶栏或独立系统栏的桌面用户菜单与账号设置弹窗。 */
export const DesktopUserMenu = defineComponent({
  props: {
    user: { type: Object as PropType<ObserverUser>, required: true },
    onLock: { type: Function as PropType<() => Promise<void>>, required: true },
    onLogout: { type: Function as PropType<() => Promise<void>>, required: true },
    onSaveProfile: {
      type: Function as PropType<(displayName: string, desktop: DesktopPreferences) => Promise<void>>,
      required: true,
    },
    onChangePassword: {
      type: Function as PropType<(currentPassword: string, newPassword: string) => Promise<void>>,
      required: true,
    },
  },
  setup(props) {
    const menuOpen = ref(false);
    const settingsOpen = ref(false);
    const menuRoot = ref<HTMLElement | null>(null);
    const dialog = ref<HTMLDialogElement | null>(null);
    const displayName = ref(props.user.display_name);
    const wallpaper = ref<DesktopWallpaper>("dawn");
    const colorMode = ref<DesktopColorMode>("system");
    const textScale = ref<DesktopTextScale>(100);
    const savingProfile = ref(false);
    const profileStatus = ref("");
    const profileError = ref("");
    const currentPassword = ref("");
    const newPassword = ref("");
    const savingPassword = ref(false);
    const passwordStatus = ref("");
    const passwordError = ref("");
    const id = useId();

    function syncFormFromUser() {
      const prefs = readDesktopPreferences(props.user);
      displayName.value = props.user.display_name;
      wallpaper.value = prefs.wallpaper;
      colorMode.value = prefs.mode;
      textScale.value = prefs.text_scale;
    }

    watch(() => props.user, syncFormFromUser, { immediate: true });

    function onPointerDown(event: PointerEvent) {
      if (menuOpen.value && event.target instanceof Node && !menuRoot.value?.contains(event.target)) {
        menuOpen.value = false;
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && menuOpen.value) menuOpen.value = false;
    }

    onMounted(() => {
      document.addEventListener("pointerdown", onPointerDown);
      document.addEventListener("keydown", onKeyDown);
    });
    onUnmounted(() => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    });

    function openSettings() {
      menuOpen.value = false;
      syncFormFromUser();
      profileStatus.value = "";
      profileError.value = "";
      currentPassword.value = "";
      newPassword.value = "";
      passwordStatus.value = "";
      passwordError.value = "";
      settingsOpen.value = true;
      void nextTick(() => dialog.value?.showModal());
    }

    function closeSettings() {
      dialog.value?.close();
      settingsOpen.value = false;
    }

    async function saveProfile(event: Event) {
      event.preventDefault();
      const trimmed = displayName.value.trim();
      if (!trimmed || savingProfile.value) return;
      savingProfile.value = true;
      profileStatus.value = "";
      profileError.value = "";
      try {
        await props.onSaveProfile(trimmed, {
          wallpaper: wallpaper.value,
          mode: colorMode.value,
          text_scale: textScale.value,
        });
        profileStatus.value = "桌面账号与偏好已保存。";
      } catch (reason) {
        profileError.value = reason instanceof Error ? reason.message : "保存失败。";
      } finally {
        savingProfile.value = false;
      }
    }

    async function savePassword(event: Event) {
      event.preventDefault();
      if (!currentPassword.value || newPassword.value.length < 6 || savingPassword.value) return;
      savingPassword.value = true;
      passwordStatus.value = "";
      passwordError.value = "";
      try {
        await props.onChangePassword(currentPassword.value, newPassword.value);
        currentPassword.value = "";
        newPassword.value = "";
        passwordStatus.value = "登录密码已更新。";
      } catch (reason) {
        passwordError.value = reason instanceof Error ? reason.message : "修改密码失败。";
      } finally {
        savingPassword.value = false;
      }
    }

    return () => h("div", { class: "obs-os-user-menu-root", ref: menuRoot }, [
      h("button", {
        type: "button",
        class: "obs-os-user-trigger",
        "aria-label": "桌面用户菜单",
        "aria-haspopup": "menu",
        "aria-expanded": menuOpen.value,
        "aria-controls": `${id}-menu`,
        onClick: () => { menuOpen.value = !menuOpen.value; },
      }, [
        h("span", { class: "obs-os-avatar", "aria-hidden": "true" }, avatarGlyph(props.user.display_name)),
        h("span", { class: "obs-os-user-name" }, props.user.display_name),
        h("span", { class: "obs-os-caret", "aria-hidden": "true" }, "▾"),
      ]),
      menuOpen.value && h("div", {
        id: `${id}-menu`, class: "obs-os-menu", role: "menu", "aria-label": "桌面会话菜单",
      }, [
        h("div", { class: "obs-os-menu-header" }, [
          h("span", { class: "obs-os-avatar obs-os-avatar--md", "aria-hidden": "true" },
            avatarGlyph(props.user.display_name)),
          h("div", { class: "obs-os-menu-identity" }, [
            h("strong", props.user.display_name),
            h("span", [
              `@${props.user.username}`,
              props.user.is_admin && h("span", { class: "obs-os-badge" }, "管理员"),
            ]),
          ]),
        ]),
        h("button", {
          type: "button", role: "menuitem", class: "obs-os-menu-item",
          onClick: openSettings,
        }, "账号与桌面设置"),
        h("div", { class: "obs-os-menu-sep", role: "separator" }),
        h("button", {
          type: "button", role: "menuitem", class: "obs-os-menu-item",
          onClick: () => { menuOpen.value = false; void props.onLock(); },
        }, "锁定屏幕"),
        h("button", {
          type: "button", role: "menuitem", class: "obs-os-menu-item",
          onClick: () => { menuOpen.value = false; void props.onLogout(); },
        }, "切换用户"),
        h("button", {
          type: "button", role: "menuitem", class: "obs-os-menu-item obs-os-menu-item--danger",
          onClick: () => { menuOpen.value = false; void props.onLogout(); },
        }, "退出登录"),
      ]),
      settingsOpen.value && h(Teleport, { to: "body" }, [
        h("dialog", {
          ref: dialog, class: "obs-os-dialog", "aria-label": "账号与桌面设置",
          onClose: () => { settingsOpen.value = false; },
          onClick: (event: MouseEvent) => { if (event.target === dialog.value) closeSettings(); },
        }, [
        h("div", { class: "obs-os-dialog-shell" }, [
          h("header", { class: "obs-os-dialog-head" }, [
            h("h2", "账号与桌面设置"),
            h("button", { type: "button", "aria-label": "关闭账号与桌面设置", onClick: closeSettings }, "×"),
          ]),
          h("form", { class: "obs-os-dialog-section", onSubmit: saveProfile }, [
            h("h3", "个人资料与桌面外观"),
            h("label", [
              h("span", "显示名称"),
              h("input", {
                type: "text", required: true, maxlength: 40, "aria-label": "显示名称",
                value: displayName.value, disabled: savingProfile.value,
                onInput: (event: Event) => { displayName.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            h("div", { class: "obs-os-field-group" }, [
              h("span", { class: "obs-os-field-label" }, "桌面与锁屏壁纸"),
              h("div", { class: "obs-os-wallpapers", role: "group", "aria-label": "选择壁纸" },
                desktopWallpapers.map((item) => h("button", {
                  key: item.id, type: "button",
                  class: ["obs-os-wallpaper-btn", wallpaper.value === item.id && "is-selected"],
                  "aria-pressed": wallpaper.value === item.id,
                  disabled: savingProfile.value,
                  onClick: () => { wallpaper.value = item.id; },
                }, [
                  h("span", { class: "obs-os-swatch", "data-wallpaper": item.id, "aria-hidden": "true" }),
                  item.label,
                ]))),
            ]),
            h("div", { class: "obs-os-dialog-row" }, [
              h("label", [
                h("span", "系统明暗模式"),
                h("select", {
                  "aria-label": "系统明暗模式", value: colorMode.value, disabled: savingProfile.value,
                  onChange: (event: Event) => {
                    colorMode.value = (event.target as HTMLSelectElement).value as DesktopColorMode;
                  },
                }, desktopColorModes.map((item) => h("option", { key: item.id, value: item.id }, item.label))),
              ]),
              h("label", [
                h("span", "界面文字大小"),
                h("select", {
                  "aria-label": "界面文字大小", value: String(textScale.value), disabled: savingProfile.value,
                  onChange: (event: Event) => {
                    textScale.value = Number((event.target as HTMLSelectElement).value) as DesktopTextScale;
                  },
                }, desktopTextScales.map((scale) => h("option", { key: scale, value: String(scale) }, `${scale}%`))),
              ]),
            ]),
            profileError.value && h("p", { class: "obs-os-msg-error", role: "alert" }, profileError.value),
            profileStatus.value && h("p", { class: "obs-os-msg-ok", role: "status" }, profileStatus.value),
            h("button", {
              type: "submit", class: "obs-os-primary",
              disabled: savingProfile.value || !displayName.value.trim(),
            }, savingProfile.value ? "正在保存…" : "保存桌面设置"),
          ]),
          h("form", { class: "obs-os-dialog-section", onSubmit: savePassword }, [
            h("h3", "修改登录密码"),
            h("div", { class: "obs-os-dialog-row" }, [
              h("label", [
                h("span", "当前密码"),
                h("input", {
                  type: "password", required: true, "aria-label": "当前密码",
                  autocomplete: "current-password", value: currentPassword.value,
                  disabled: savingPassword.value,
                  onInput: (event: Event) => { currentPassword.value = (event.target as HTMLInputElement).value; },
                }),
              ]),
              h("label", [
                h("span", "新密码"),
                h("input", {
                  type: "password", required: true, minlength: 6, "aria-label": "新密码",
                  autocomplete: "new-password", placeholder: "至少 6 个字符", value: newPassword.value,
                  disabled: savingPassword.value,
                  onInput: (event: Event) => { newPassword.value = (event.target as HTMLInputElement).value; },
                }),
              ]),
            ]),
            passwordError.value && h("p", { class: "obs-os-msg-error", role: "alert" }, passwordError.value),
            passwordStatus.value && h("p", { class: "obs-os-msg-ok", role: "status" }, passwordStatus.value),
            h("button", {
              type: "submit", class: "obs-os-secondary",
              disabled: savingPassword.value || !currentPassword.value || newPassword.value.length < 6,
            }, savingPassword.value ? "正在更新…" : "更新密码"),
          ]),
        ]),
        ]),
      ]),
    ]);
  },
});

export const DesktopBar = defineComponent({
  props: {
    user: { type: Object as PropType<ObserverUser>, required: true },
    status: { type: String as PropType<ObserverConnectionState>, required: true },
    onLock: { type: Function as PropType<() => Promise<void>>, required: true },
    onLogout: { type: Function as PropType<() => Promise<void>>, required: true },
    onSaveProfile: {
      type: Function as PropType<(displayName: string, desktop: DesktopPreferences) => Promise<void>>,
      required: true,
    },
    onChangePassword: {
      type: Function as PropType<(currentPassword: string, newPassword: string) => Promise<void>>,
      required: true,
    },
  },
  setup(props) {
    const now = ref(new Date());
    let timer: number | undefined;
    onMounted(() => { timer = window.setInterval(() => { now.value = new Date(); }, 10000); });
    onUnmounted(() => { if (timer !== undefined) window.clearInterval(timer); });

    return () => {
      const clockText = now.value.toLocaleString("zh-CN", {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
      });
      return h("header", { class: "obs-os-bar", "aria-label": "桌面系统栏" }, [
        h("div", { class: "obs-os-bar-left" }, [
          icon("logo"),
          h("strong", "Observer"),
          h("span", { class: "obs-os-status", "data-state": props.status }, [
            h("span", { class: "obs-os-dot", "aria-hidden": "true" }),
            connectionLabels[props.status],
          ]),
        ]),
        h("div", { class: "obs-os-bar-right" }, [
          h("time", { class: "obs-os-clock" }, clockText),
          h(DesktopUserMenu, {
            user: props.user,
            onLock: props.onLock,
            onLogout: props.onLogout,
            onSaveProfile: props.onSaveProfile,
            onChangePassword: props.onChangePassword,
          }),
        ]),
      ]);
    };
  },
});
