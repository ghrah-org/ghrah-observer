import type { PropType } from "vue";
import { computed, defineComponent, h, nextTick, onMounted, onUnmounted, ref, useId, watch } from "vue";
import type { DesktopAccount, DesktopWallpaper } from "./desktop-theme.ts";
import { avatarGlyph, wallpaperToScene } from "./desktop-theme.ts";
import { icon, landscape } from "./desktop/art.ts";
import type { ObserverUser } from "./host-contract.ts";

type GreeterView = "picker" | "create" | "manual";

function formatClock(now: Date) {
  const date = now.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  const weekday = now.toLocaleDateString("zh-CN", { weekday: "long" });
  return {
    time: now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }),
    date: `${date} · ${weekday}`,
  };
}

export const DesktopGreeter = defineComponent({
  props: {
    locked: { type: Boolean, required: true },
    lockedUser: { type: Object as PropType<ObserverUser | null>, default: null },
    hasUsers: { type: Boolean, required: true },
    accounts: { type: Array as PropType<readonly DesktopAccount[]>, required: true },
    wallpaper: { type: String as PropType<DesktopWallpaper>, required: true },
    busy: { type: Boolean, required: true },
    error: { type: String, required: true },
  },
  emits: {
    login: (_username: string, _password: string) => true,
    register: (_username: string, _password: string, _displayName: string) => true,
    unlock: (_password: string) => true,
    logout: () => true,
    clearError: () => true,
  },
  setup(props, { emit }) {
    const now = ref(new Date());
    const switchMode = ref(false);
    const view = ref<GreeterView>(props.hasUsers ? "picker" : "create");
    const selectedUsername = ref(props.accounts[0]?.username ?? "");
    const manualUsername = ref("");
    const newUsername = ref("");
    const newDisplayName = ref("");
    const password = ref("");
    const confirmPassword = ref("");
    const localError = ref("");
    const passwordInput = ref<HTMLInputElement | null>(null);
    const id = useId();
    let timer: number | undefined;

    onMounted(() => {
      timer = window.setInterval(() => { now.value = new Date(); }, 10000);
      void nextTick(() => passwordInput.value?.focus());
    });
    onUnmounted(() => { if (timer !== undefined) window.clearInterval(timer); });

    watch(() => [props.hasUsers, props.accounts] as const, ([hasUsers, accounts]) => {
      if (!hasUsers) {
        view.value = "create";
        return;
      }
      if (!accounts.some((item) => item.username === selectedUsername.value)) {
        selectedUsername.value = accounts[0]?.username ?? "";
      }
    }, { immediate: true });

    watch(() => props.locked, (locked) => {
      if (locked) {
        switchMode.value = false;
        password.value = "";
        localError.value = "";
        void nextTick(() => passwordInput.value?.focus());
      }
    });

    const selectedAccount = computed(() =>
      props.accounts.find((item) => item.username === selectedUsername.value) ?? props.accounts[0] ?? null);

    const showingLock = computed(() => props.locked && props.lockedUser !== null && !switchMode.value);

    function resetInputs(nextView?: GreeterView) {
      if (nextView) view.value = nextView;
      password.value = "";
      confirmPassword.value = "";
      localError.value = "";
      emit("clearError");
      void nextTick(() => passwordInput.value?.focus());
    }

    function pickAccount(username: string) {
      if (props.busy) return;
      selectedUsername.value = username;
      password.value = "";
      localError.value = "";
      emit("clearError");
      void nextTick(() => passwordInput.value?.focus());
    }

    function submitUnlock(event: Event) {
      event.preventDefault();
      if (props.busy || !password.value) return;
      localError.value = "";
      emit("unlock", password.value);
    }

    function submitLogin(event: Event) {
      event.preventDefault();
      if (props.busy) return;
      const targetUser = view.value === "picker"
        ? selectedAccount.value?.username ?? ""
        : manualUsername.value.trim();
      if (!targetUser || !password.value) return;
      localError.value = "";
      emit("login", targetUser, password.value);
    }

    function submitRegister(event: Event) {
      event.preventDefault();
      if (props.busy) return;
      const trimmed = newUsername.value.trim();
      if (!trimmed || password.value.length < 6) return;
      if (password.value !== confirmPassword.value) {
        localError.value = "两次输入的密码不一致。";
        return;
      }
      localError.value = "";
      emit("register", trimmed, password.value, newDisplayName.value.trim());
    }

    return () => {
      const clock = formatClock(now.value);
      const alertText = localError.value || props.error;

      let cardContent;
      if (showingLock.value && props.lockedUser) {
        const user = props.lockedUser;
        cardContent = h("div", { class: "obs-greeter-panel" }, [
          h("div", { class: "obs-greeter-avatar obs-greeter-avatar--lg", "aria-hidden": "true" },
            avatarGlyph(user.display_name)),
          h("h1", { class: "obs-greeter-name" }, user.display_name),
          h("form", { class: "obs-greeter-form obs-greeter-form--pill", onSubmit: submitUnlock }, [
            h("div", { class: "obs-greeter-input-row" }, [
              h("input", {
                ref: passwordInput,
                id: `${id}-unlock-pw`,
                type: "password",
                required: true,
                autocomplete: "current-password",
                "aria-label": "解锁密码",
                placeholder: "输入密码解锁",
                value: password.value,
                disabled: props.busy,
                onInput: (event: Event) => { password.value = (event.target as HTMLInputElement).value; },
              }),
              h("button", {
                type: "submit",
                class: "obs-greeter-arrow",
                "aria-label": "解锁桌面",
                title: "解锁桌面",
                disabled: props.busy || !password.value,
              }, icon("chevronRight")),
            ]),
            alertText && h("p", { class: "obs-greeter-error", role: "alert" }, alertText),
          ]),
          h("div", { class: "obs-greeter-links" }, [
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => { switchMode.value = true; resetInputs("picker"); },
            }, "切换用户"),
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => emit("logout"),
            }, "退出登录"),
          ]),
        ]);
      } else if (!props.hasUsers || view.value === "create") {
        const firstBoot = !props.hasUsers;
        cardContent = h("div", { class: "obs-greeter-panel obs-greeter-panel--form" }, [
          h("h1", { class: "obs-greeter-name" }, firstBoot ? "创建本机桌面管理员" : "创建本地桌面用户"),
          h("form", { class: "obs-greeter-form", onSubmit: submitRegister }, [
            h("label", { for: `${id}-new-user` }, [
              h("span", { class: "obs-sr-only" }, "用户名"),
              h("input", {
                id: `${id}-new-user`, type: "text", required: true, autocomplete: "username",
                placeholder: "用户名",
                value: newUsername.value, disabled: props.busy,
                onInput: (event: Event) => { newUsername.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            h("label", { for: `${id}-new-display` }, [
              h("span", { class: "obs-sr-only" }, "显示名称（可选）"),
              h("input", {
                id: `${id}-new-display`, type: "text", maxlength: 40, autocomplete: "nickname",
                placeholder: "显示名称（可选）",
                value: newDisplayName.value, disabled: props.busy,
                onInput: (event: Event) => { newDisplayName.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            h("label", { for: `${id}-new-pw` }, [
              h("span", { class: "obs-sr-only" }, "密码"),
              h("input", {
                id: `${id}-new-pw`, type: "password", required: true, minlength: 6,
                autocomplete: "new-password", placeholder: "密码（至少 6 位）",
                value: password.value, disabled: props.busy,
                onInput: (event: Event) => { password.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            h("label", { for: `${id}-new-confirm` }, [
              h("span", { class: "obs-sr-only" }, "确认密码"),
              h("input", {
                id: `${id}-new-confirm`, type: "password", required: true, minlength: 6,
                autocomplete: "new-password", placeholder: "确认密码",
                value: confirmPassword.value, disabled: props.busy,
                onInput: (event: Event) => { confirmPassword.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            alertText && h("p", { class: "obs-greeter-error", role: "alert" }, alertText),
            h("button", {
              type: "submit", class: "obs-greeter-primary",
              disabled: props.busy || !newUsername.value.trim() || password.value.length < 6 || !confirmPassword.value,
            }, props.busy ? "正在创建…" : firstBoot ? "创建管理员并进入桌面" : "创建用户并进入桌面"),
          ]),
          props.hasUsers && h("div", { class: "obs-greeter-links" }, [
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => resetInputs("picker"),
            }, "返回用户列表"),
          ]),
        ]);
      } else if (view.value === "manual" || !selectedAccount.value) {
        cardContent = h("div", { class: "obs-greeter-panel obs-greeter-panel--form" }, [
          h("h1", { class: "obs-greeter-name" }, "使用账号登录"),
          h("form", { class: "obs-greeter-form", onSubmit: submitLogin }, [
            h("label", { for: `${id}-manual-user` }, [
              h("span", { class: "obs-sr-only" }, "用户名"),
              h("input", {
                id: `${id}-manual-user`, type: "text", required: true, autocomplete: "username",
                placeholder: "用户名", value: manualUsername.value, disabled: props.busy,
                onInput: (event: Event) => { manualUsername.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            h("label", { for: `${id}-manual-pw` }, [
              h("span", { class: "obs-sr-only" }, "密码"),
              h("input", {
                ref: passwordInput, id: `${id}-manual-pw`, type: "password", required: true,
                autocomplete: "current-password", placeholder: "密码",
                value: password.value, disabled: props.busy,
                onInput: (event: Event) => { password.value = (event.target as HTMLInputElement).value; },
              }),
            ]),
            alertText && h("p", { class: "obs-greeter-error", role: "alert" }, alertText),
            h("button", {
              type: "submit", class: "obs-greeter-primary",
              disabled: props.busy || !manualUsername.value.trim() || !password.value,
            }, props.busy ? "正在进入…" : "进入桌面"),
          ]),
          h("div", { class: "obs-greeter-links" }, [
            props.accounts.length > 0 && h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => resetInputs("picker"),
            }, "返回用户列表"),
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => resetInputs("create"),
            }, "创建新用户"),
          ]),
        ]);
      } else {
        const active = selectedAccount.value;
        cardContent = h("div", { class: "obs-greeter-panel" }, [
          props.accounts.length > 1 && h("div", {
            class: "obs-greeter-accounts", role: "group", "aria-label": "本机桌面用户",
          }, props.accounts.map((account) => h("button", {
            key: account.username,
            type: "button",
            class: ["obs-greeter-account-chip", account.username === active.username && "is-selected"],
            "aria-pressed": account.username === active.username,
            disabled: props.busy,
            onClick: () => pickAccount(account.username),
          }, [
            h("span", { class: "obs-greeter-avatar obs-greeter-avatar--sm", "aria-hidden": "true" },
              avatarGlyph(account.display_name)),
            h("span", { class: "obs-greeter-account-label" }, account.display_name),
          ]))),
          h("div", { class: "obs-greeter-avatar obs-greeter-avatar--lg", "aria-hidden": "true" },
            avatarGlyph(active.display_name)),
          h("h1", { class: "obs-greeter-name" }, active.display_name),
          h("form", { class: "obs-greeter-form obs-greeter-form--pill", onSubmit: submitLogin }, [
            h("div", { class: "obs-greeter-input-row" }, [
              h("input", {
                ref: passwordInput,
                id: `${id}-picker-pw`,
                type: "password",
                required: true,
                autocomplete: "current-password",
                "aria-label": "密码",
                placeholder: "输入密码",
                value: password.value,
                disabled: props.busy,
                onInput: (event: Event) => { password.value = (event.target as HTMLInputElement).value; },
              }),
              h("button", {
                type: "submit",
                class: "obs-greeter-arrow",
                "aria-label": "进入桌面",
                title: "进入桌面",
                disabled: props.busy || !password.value,
              }, icon("chevronRight")),
            ]),
            alertText && h("p", { class: "obs-greeter-error", role: "alert" }, alertText),
          ]),
          h("div", { class: "obs-greeter-links" }, [
            props.locked && props.lockedUser && h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => { switchMode.value = false; resetInputs(); },
            }, "返回锁屏"),
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => resetInputs("create"),
            }, "创建新用户"),
            h("button", {
              type: "button", class: "obs-greeter-link", disabled: props.busy,
              onClick: () => resetInputs("manual"),
            }, "其他账号"),
          ]),
        ]);
      }

      return h("section", {
        class: "obs-greeter",
        "data-wallpaper": props.wallpaper,
        "aria-label": showingLock.value ? "桌面锁屏" : "桌面登录器",
      }, [
        landscape(wallpaperToScene(props.wallpaper)),
        h("header", { class: "obs-greeter-bar" }, [
          h("div", { class: "obs-greeter-brand" }, [
            icon("logo"),
            h("span", "Observer"),
          ]),
        ]),
        h("div", { class: "obs-greeter-stage" }, [
          h("div", { class: "obs-greeter-hero-clock", "aria-hidden": "true" }, [
            h("div", { class: "obs-greeter-date" }, clock.date),
            h("div", { class: "obs-greeter-time" }, clock.time),
          ]),
          cardContent,
        ]),
      ]);
    };
  },
});
