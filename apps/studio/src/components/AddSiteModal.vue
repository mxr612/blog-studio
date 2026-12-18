<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="modal-backdrop"
      @click.self="emit('close')"
    >
      <div
        class="modal-card add-site-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-site-modal-title"
      >
        <div class="modal-header">
          <h3 id="add-site-modal-title" class="modal-title">
            {{ initialUrl ? t("siteModal.relogin") : t("siteModal.add") }}
          </h3>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            :aria-label="t('common.close')"
            @click="emit('close')"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <div class="modal-body">
          <SiteAuthForm
            :initial-url="initialUrl"
            :initial-username="initialUsername"
            :initial-wechat-mode="initialWechatMode"
            :start-at-credentials="startAtCredentials"
            url-title=""
            submit-title=""
            show-cancel
            @authenticated="(cfg, count, siteUrl) => emit('authenticated', cfg, count, siteUrl)"
            @cancel="emit('close')"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { X } from "lucide-vue-next";
import { onBeforeUnmount, watch } from "vue";
import { t } from "../i18n";
import type { StudioConfigView, WechatAuthMode } from "../types/studio";
import SiteAuthForm from "./SiteAuthForm.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    initialUrl?: string;
    initialUsername?: string;
    initialWechatMode?: WechatAuthMode;
    startAtCredentials?: boolean;
  }>(),
  {
    initialUrl: "",
    initialUsername: "admin",
    initialWechatMode: undefined,
    startAtCredentials: false,
  },
);

const emit = defineEmits<{
  close: [];
  authenticated: [config: StudioConfigView, postCount: number | null, siteUrl?: string];
}>();

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open) {
    emit("close");
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener("keydown", onKeyDown);
    } else {
      window.removeEventListener("keydown", onKeyDown);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
});
</script>
