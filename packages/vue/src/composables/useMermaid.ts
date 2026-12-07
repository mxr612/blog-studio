import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from "vue";
import { renderMermaidBlocks } from "../mermaid.js";

export function useMermaid(
  containerRef: Ref<HTMLElement | null>,
  options: {
    html?: MaybeRefOrGetter<string>;
    isDark?: MaybeRefOrGetter<boolean>;
  } = {},
) {
  let mounted = false;
  let seq = 0;

  async function sync() {
    if (!mounted) return;
    const currentSeq = ++seq;
    await nextTick();
    if (!mounted || currentSeq !== seq) return;
    await renderMermaidBlocks(
      containerRef.value,
      Boolean(toValue(options.isDark)),
      () => !mounted || currentSeq !== seq,
    );
  }

  watch(
    [() => toValue(options.html), () => toValue(options.isDark)],
    () => {
      void sync();
    },
  );

  onMounted(() => {
    mounted = true;
    void sync();
  });

  onBeforeUnmount(() => {
    mounted = false;
    seq += 1;
  });

  return { sync };
}
