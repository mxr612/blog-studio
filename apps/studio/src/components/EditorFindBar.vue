<template>
  <div class="editor-find-bar" role="search" :aria-label="t('find.aria')">
    <div class="editor-find-input-wrap">
      <input
        ref="inputRef"
        :value="modelValue"
        class="editor-find-input"
        type="text"
        :placeholder="t('find.placeholder')"
        autocomplete="off"
        spellcheck="false"
        :aria-label="t('find.inputAria')"
        @input="onInput"
        @keydown="onKeydown"
      />
      <span
        v-if="countText"
        class="editor-find-count"
        :class="{ 'is-empty': modelValue.length > 0 && total === 0 }"
      >
        {{ countText }}
      </span>
    </div>

    <div class="editor-find-actions">
      <button
        type="button"
        class="editor-find-btn editor-find-case-btn"
        :class="{ active: caseSensitive }"
        :aria-pressed="caseSensitive"
        :title="t('find.matchCase')"
        :aria-label="t('find.matchCase')"
        @click="emit('update:caseSensitive', !caseSensitive)"
      >
        Aa
      </button>
      <button
        type="button"
        class="editor-find-btn"
        :disabled="total === 0"
        :title="t('find.prevTitle')"
        :aria-label="t('find.prevAria')"
        @click="emit('prev')"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            d="M3.5 10 8 5.5 12.5 10"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="editor-find-btn"
        :disabled="total === 0"
        :title="t('find.nextTitle')"
        :aria-label="t('find.nextAria')"
        @click="emit('next')"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            d="M3.5 6 8 10.5 12.5 6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="editor-find-btn"
        :title="t('find.closeTitle')"
        :aria-label="t('find.closeAria')"
        @click="emit('close')"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            d="M4 4l8 8M12 4l-8 8"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { t } from "../i18n";

const props = defineProps<{
  modelValue: string;
  caseSensitive: boolean;
  total: number;
  activeIndex: number;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:caseSensitive": [value: boolean];
  next: [];
  prev: [];
  close: [];
}>();

const inputRef = ref<HTMLInputElement | null>(null);

const countText = computed(() => {
  if (!props.modelValue) return "";
  if (props.total <= 0) return t("find.noResults");
  const current =
    props.activeIndex >= 0 && props.activeIndex < props.total
      ? props.activeIndex + 1
      : 1;
  return `${current} / ${props.total}`;
});

function onInput(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    emit("update:modelValue", target.value);
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("close");
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (event.shiftKey) emit("prev");
    else emit("next");
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    const lower = event.key.toLowerCase();
    if (lower === "f" && !event.shiftKey) {
      event.preventDefault();
      focusAndSelect();
    } else if (lower === "g") {
      event.preventDefault();
      if (event.shiftKey) emit("prev");
      else emit("next");
    }
  }
}

function focusAndSelect() {
  const el = inputRef.value;
  if (!el) return;
  el.focus({ preventScroll: true });
  el.select();
}

defineExpose({
  focusAndSelect,
});
</script>
