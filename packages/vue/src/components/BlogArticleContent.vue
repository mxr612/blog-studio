<template>
  <div class="blog-article-content">
    <!-- eslint-disable vue/no-v-html -->
    <div
      ref="contentRef"
      class="markdown"
      @mouseover="onMouseOver"
      @mouseout="onMouseOut"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
      @click="onClick"
      v-html="html"
    />
    <!-- eslint-enable vue/no-v-html -->
    <div
      v-if="popover"
      class="citation-popover"
      role="tooltip"
      :style="popoverStyle"
      @mouseenter="cancelHide"
      @mouseleave="scheduleHide"
    >
      <div class="citation-popover-list">
        <div
          v-for="entry in popover.entries"
          :key="entry.key"
          class="citation-popover-entry"
          @click="onPopoverEntryClick($event, entry.domId)"
        >
          <!-- eslint-disable vue/no-v-html -->
          <div class="citation-popover-body" v-html="entry.html" />
          <!-- eslint-enable vue/no-v-html -->
          <a
            class="citation-popover-jump"
            :href="`#${entry.domId}`"
            :title="jumpToReferenceLabel"
            :aria-label="jumpToReferenceLabel"
            @click.prevent.stop="scrollToAnchorTarget(`#${entry.domId}`)"
            >↓</a
          >
        </div>
      </div>
    </div>
    <BlogImageLightbox v-if="lightbox" />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useCitationPopover } from "../composables/useCitationPopover.js";
import { useMermaid } from "../composables/useMermaid.js";
import BlogImageLightbox from "./BlogImageLightbox.vue";

const props = withDefaults(
  defineProps<{
    html: string;
    isDark?: boolean;
    lightbox?: boolean;
    jumpToReferenceLabel?: string;
  }>(),
  {
    isDark: false,
    lightbox: true,
    jumpToReferenceLabel: "Jump to reference",
  },
);

const contentRef = ref<HTMLElement | null>(null);

const {
  popover,
  popoverStyle,
  cancelHide,
  scheduleHide,
  scrollToAnchorTarget,
  onMouseOver,
  onMouseOut,
  onFocusIn,
  onFocusOut,
  onClick,
  onPopoverEntryClick,
} = useCitationPopover(contentRef);

useMermaid(contentRef, {
  html: () => props.html,
  isDark: () => props.isDark,
});
</script>
