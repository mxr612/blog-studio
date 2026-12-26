<template>
  <div class="wechat-cropper">
    <div class="wechat-cropper-header">
      <div class="segmented" role="group" :aria-label="t('wechat.cropCoverBtn')">
        <button
          :class="{ active: activeRatio === '2.35_1' }"
          type="button"
          @click="activeRatio = '2.35_1'"
        >
          {{ t("wechat.cropRatio235") }}
        </button>
        <button
          :class="{ active: activeRatio === '1_1' }"
          type="button"
          @click="activeRatio = '1_1'"
        >
          {{ t("wechat.cropRatio1") }}
        </button>
      </div>
      <button
        class="btn btn-quiet btn-xs"
        type="button"
        @click="resetCenter"
      >
        {{ t("wechat.cropReset") }}
      </button>
    </div>

    <div
      ref="stageRef"
      class="wechat-cropper-stage"
      :class="activeRatio === '2.35_1' ? 'ratio-235' : 'ratio-1'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <img
        v-if="imageUrl"
        :src="imageUrl"
        class="wechat-cropper-img"
        :style="previewImageStyle"
        :alt="t('wechat.coverAlt')"
        draggable="false"
        @load="onImageLoad"
      />
      <div class="wechat-cropper-frame" aria-hidden="true" />
    </div>

    <div class="wechat-cropper-controls">
      <label class="wechat-cropper-zoom">
        <span class="muted" style="font-size: 11px">{{ t("wechat.cropZoom") }}</span>
        <input
          v-model.number="zoom"
          type="range"
          min="1"
          max="3"
          step="0.05"
          @input="onZoomInput"
        />
        <span class="muted" style="font-size: 11px; min-width: 34px; text-align: right">
          {{ zoom.toFixed(1) }}×
        </span>
      </label>
      <div class="muted" style="font-size: 10.5px; line-height: 1.4">
        {{ t("wechat.cropDragHint") }}
        <span v-if="activeSpec" class="wechat-cropper-coord">{{ activeSpec }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  computeCenteredCropSpec,
  normalizeWechatCropSpec,
  parseWechatCropSpec,
} from "@mxr612/blog-cli/site-utils";
import { t } from "../i18n";

const props = withDefaults(
  defineProps<{
    imageUrl: string;
    crop235_1?: string;
    crop1_1?: string;
    initialRatio?: "2.35_1" | "1_1";
  }>(),
  {
    crop235_1: "",
    crop1_1: "",
    initialRatio: "2.35_1",
  },
);

const emit = defineEmits<{
  "update:crop235_1": [spec: string];
  "update:crop1_1": [spec: string];
}>();

const activeRatio = ref<"2.35_1" | "1_1">(props.initialRatio);
const stageRef = ref<HTMLElement | null>(null);
const naturalWidth = ref(0);
const naturalHeight = ref(0);
const zoom = ref(1);

const targetAspect = computed(() => (activeRatio.value === "2.35_1" ? 2.35 : 1));
const activeSpec = computed(() =>
  activeRatio.value === "2.35_1"
    ? normalizeWechatCropSpec(props.crop235_1)
    : normalizeWechatCropSpec(props.crop1_1),
);

const defaultBox = computed(() => {
  const w = naturalWidth.value || 1000;
  const h = naturalHeight.value || 500;
  const raw = computeCenteredCropSpec(w, h, targetAspect.value);
  return parseWechatCropSpec(raw) ?? { x1: 0, y1: 0, x2: 1, y2: 1 };
});

const currentBox = computed(() => {
  return parseWechatCropSpec(activeSpec.value) ?? defaultBox.value;
});

function formatNum(v: number): string {
  return Math.min(1, Math.max(0, v))
    .toFixed(6)
    .replace(/\.?0+$/, "") || "0";
}

function emitBox(x1: number, y1: number, x2: number, y2: number) {
  const spec = normalizeWechatCropSpec(
    `${formatNum(x1)}_${formatNum(y1)}_${formatNum(x2)}_${formatNum(y2)}`,
  );
  if (!spec) return;
  if (activeRatio.value === "2.35_1") {
    emit("update:crop235_1", spec);
  } else {
    emit("update:crop1_1", spec);
  }
}

function syncZoomFromBox() {
  const baseW = defaultBox.value.x2 - defaultBox.value.x1;
  const curW = currentBox.value.x2 - currentBox.value.x1;
  if (baseW > 0 && curW > 0) {
    zoom.value = Math.min(3, Math.max(1, Math.round((baseW / curW) * 20) / 20));
  } else {
    zoom.value = 1;
  }
}

watch(
  () => [activeRatio.value, props.crop235_1, props.crop1_1],
  () => syncZoomFromBox(),
  { immediate: true },
);

function onImageLoad(event: Event) {
  const img = event.target as HTMLImageElement | null;
  if (!img) return;
  naturalWidth.value = img.naturalWidth || 0;
  naturalHeight.value = img.naturalHeight || 0;
  syncZoomFromBox();
}

function resetCenter() {
  zoom.value = 1;
  const w = naturalWidth.value || 1000;
  const h = naturalHeight.value || 500;
  const spec = computeCenteredCropSpec(w, h, targetAspect.value);
  if (activeRatio.value === "2.35_1") {
    emit("update:crop235_1", spec);
  } else {
    emit("update:crop1_1", spec);
  }
}

function onZoomInput() {
  const base = defaultBox.value;
  const baseW = base.x2 - base.x1;
  const baseH = base.y2 - base.y1;
  const scale = Math.min(3, Math.max(1, zoom.value));
  const nextW = baseW / scale;
  const nextH = baseH / scale;
  const cur = currentBox.value;
  const cx = (cur.x1 + cur.x2) / 2;
  const cy = (cur.y1 + cur.y2) / 2;
  const x1 = Math.min(1 - nextW, Math.max(0, cx - nextW / 2));
  const y1 = Math.min(1 - nextH, Math.max(0, cy - nextH / 2));
  emitBox(x1, y1, x1 + nextW, y1 + nextH);
}

const previewImageStyle = computed(() => {
  const b = currentBox.value;
  const wFrac = Math.max(0.01, b.x2 - b.x1);
  const hFrac = Math.max(0.01, b.y2 - b.y1);
  return {
    width: `${(100 / wFrac).toFixed(3)}%`,
    height: `${(100 / hFrac).toFixed(3)}%`,
    left: `${(-b.x1 * 100 / wFrac).toFixed(3)}%`,
    top: `${(-b.y1 * 100 / hFrac).toFixed(3)}%`,
  };
});

let dragState: {
  pointerId: number;
  startX: number;
  startY: number;
  origBox: { x1: number; y1: number; x2: number; y2: number };
} | null = null;

function onPointerDown(event: PointerEvent) {
  if (!props.imageUrl) return;
  const el = stageRef.value;
  if (!el) return;
  el.setPointerCapture?.(event.pointerId);
  dragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    origBox: { ...currentBox.value },
  };
}

function onPointerMove(event: PointerEvent) {
  if (!dragState || dragState.pointerId !== event.pointerId) return;
  const el = stageRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const { origBox } = dragState;
  const wFrac = origBox.x2 - origBox.x1;
  const hFrac = origBox.y2 - origBox.y1;
  const dxFrac = ((event.clientX - dragState.startX) / rect.width) * wFrac;
  const dyFrac = ((event.clientY - dragState.startY) / rect.height) * hFrac;
  const nextX1 = Math.min(1 - wFrac, Math.max(0, origBox.x1 - dxFrac));
  const nextY1 = Math.min(1 - hFrac, Math.max(0, origBox.y1 - dyFrac));
  emitBox(nextX1, nextY1, nextX1 + wFrac, nextY1 + hFrac);
}

function onPointerUp(event: PointerEvent) {
  if (dragState && dragState.pointerId === event.pointerId) {
    stageRef.value?.releasePointerCapture?.(event.pointerId);
    dragState = null;
  }
}
</script>
