<template>
  <Teleport to="body">
    <div
      v-if="src"
      class="image-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Image preview"
      @click="close"
    >
      <button
        class="image-lightbox-close"
        type="button"
        :aria-label="closeLabel"
        @click="close"
      >
        ×
      </button>
      <img :src="src" :alt="alt" class="image-lightbox-img" />
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(
  defineProps<{
    selector?: string;
    closeLabel?: string;
  }>(),
  {
    selector: ".markdown, .summary-markdown, .markdown-preview",
    closeLabel: "Close",
  },
);

const src = ref<string | null>(null);
const alt = ref("");

function open(image: HTMLImageElement) {
  src.value = image.currentSrc || image.src;
  alt.value = image.alt;
}

function close() {
  src.value = null;
}

function onClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const image = event.target.closest("img");
  if (!(image instanceof HTMLImageElement)) return;
  if (!image.closest(props.selector)) return;
  open(image);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && src.value) close();
}

onMounted(() => {
  document.addEventListener("click", onClick);
  document.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onClick);
  document.removeEventListener("keydown", onKeydown);
});
</script>
