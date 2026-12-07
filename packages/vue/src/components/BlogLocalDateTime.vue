<template>
  <time :datetime="stamp">{{ label }}</time>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

const props = withDefaults(
  defineProps<{
    value?: string | null;
    locale?: string;
    dateStyle?: "full" | "long" | "medium" | "short";
  }>(),
  {
    value: null,
    locale: undefined,
    dateStyle: "medium",
  },
);

const date = computed(() => {
  const parsed = new Date(props.value ?? "");
  return Number.isNaN(parsed.getTime()) ? null : parsed;
});

// Render UTC initially so SSR and first client render match without hydration mismatch,
// then switch to the viewer's local timezone after mount.
const serverZone = ref(true);
onMounted(() => {
  serverZone.value = false;
});

const stamp = computed(() => date.value?.toISOString() ?? "");

const label = computed(() => {
  const value = date.value;
  if (!value) return "";
  try {
    return new Intl.DateTimeFormat(props.locale, {
      dateStyle: props.dateStyle,
      ...(serverZone.value ? { timeZone: "UTC" } : {}),
    }).format(value);
  } catch {
    return value.toISOString().slice(0, 10);
  }
});
</script>
