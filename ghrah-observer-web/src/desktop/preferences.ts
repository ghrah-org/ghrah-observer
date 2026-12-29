import { computed, h, ref } from "vue";
import { t } from "./locale.ts";
import { landscape } from "./art.ts";

export function usePreferences(
  initialScene = 0,
  onSceneChange?: (scene: number) => void,
) {
  const scene = ref(initialScene);
  const background = computed(() => landscape(scene.value));
  const compact = ref(false);
  const shortcuts = ref(true);
  function setScene(next: number, notify = false) {
    scene.value = next;
    if (notify) onSceneChange?.(next);
  }
  function setCompact(next: boolean) {
    compact.value = next;
  }
  function setShortcuts(next: boolean) {
    shortcuts.value = next;
  }
  function option(label: string, state: typeof compact) {
    return h("label", [label, h("input", {
      type: "checkbox", checked: state.value, onChange: () => { state.value = !state.value; },
    })]);
  }
  function render() {
    return h("div", { class: "obs-settings" }, [
      h("h2", t.wallpaper),
      h("div", { class: "obs-scenes" }, [t.dawn, t.sunset, t.night].map((label, i) =>
        h("button", {
          "aria-pressed": scene.value === i, onClick: () => {
            scene.value = i;
            onSceneChange?.(i);
          },
        }, [h("span", { class: "obs-swatch obs-scene-" + i }), label]))),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      h("small", t.local),
    ]);
  }
  return { render, scene, compact, shortcuts, background, setScene, setCompact, setShortcuts };
}
