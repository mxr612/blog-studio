<template>
  <div
    v-if="visible && state"
    class="update-banner"
    role="status"
    aria-live="polite"
  >
    <div class="update-banner-head">
      <span class="update-banner-title">
        <template v-if="state.status === 'ready'">{{ t("update.ready", { version: state.latestVersion ?? "" }) }}</template>
        <template v-else-if="state.status === 'staging'">{{ t("update.staging") }}</template>
        <template v-else-if="state.status === 'downloaded'">{{ t("update.downloaded") }}</template>
        <template v-else-if="state.status === 'error'">{{ t("update.failed") }}</template>
        <template v-else>{{ t("update.available", { version: state.latestVersion ?? "" }) }}</template>
      </span>
      <button
        v-if="state.status !== 'downloading' && state.status !== 'staging'"
        class="update-banner-close"
        type="button"
        :title="t('update.dismiss')"
        :aria-label="t('update.dismiss')"
        @click="dismiss"
      >
        ×
      </button>
    </div>

    <p class="update-banner-body">
      <template v-if="state.status === 'downloading'">
        {{ t("update.downloading", { name: state.asset?.name ?? "" }) }}
        <span class="update-banner-muted">{{ progressLabel }}</span>
      </template>
      <template v-else-if="state.status === 'staging'">
        {{ t("update.stagingHint") }}
      </template>
      <template v-else-if="state.status === 'ready'">
        {{ t("update.readyHint") }}
      </template>
      <template v-else-if="state.status === 'downloaded'">
        {{ t("update.downloadedHint") }}
      </template>
      <template v-else-if="state.status === 'error'">
        {{ state.error }}
      </template>
      <template v-else>
        {{ t("update.currentVersion", { version: state.currentVersion }) }}<template v-if="publishedLabel">
          {{ t("update.publishedAt", { date: publishedLabel }) }}</template
        >
      </template>
    </p>

    <div
      v-if="state.status === 'downloading' || state.status === 'staging'"
      class="update-banner-progress"
      aria-hidden="true"
    >
      <div :style="{ width: state.status === 'staging' ? '100%' : `${progressPercent}%` }" />
    </div>

    <div class="update-banner-actions">
      <template v-if="state.status === 'downloading'">
        <button class="btn btn-quiet btn-sm" type="button" @click="cancel">
          {{ t("common.cancel") }}
        </button>
      </template>
      <template v-else-if="state.status === 'staging'">
        <!-- Waiting for extraction and checksum verification -->
      </template>
      <template v-else-if="state.status === 'ready'">
        <button class="btn btn-quiet btn-sm" type="button" @click="openReleasePage">
          {{ t("update.releaseNotes") }}
        </button>
        <button
          class="btn btn-primary btn-sm"
          type="button"
          :disabled="restarting"
          @click="installNow"
        >
          {{ restarting ? t("update.restarting") : t("update.restartNow") }}
        </button>
      </template>
      <template v-else-if="state.status === 'downloaded'">
        <button class="btn btn-quiet btn-sm" type="button" @click="reveal">
          {{ t("update.reveal") }}
        </button>
        <button class="btn btn-primary btn-sm" type="button" @click="download">
          {{ t("update.openInstaller") }}
        </button>
      </template>
      <template v-else>
        <button class="btn btn-quiet btn-sm" type="button" @click="openReleasePage">
          {{ t("update.releaseNotes") }}
        </button>
        <button
          v-if="state.asset"
          class="btn btn-primary btn-sm"
          type="button"
          @click="download"
        >
          {{ state.status === "error" ? t("update.retryDownload") : t("update.download") }}
          <span class="update-banner-muted-on-accent">{{ sizeLabel }}</span>
        </button>
        <button
          v-else
          class="btn btn-primary btn-sm"
          type="button"
          @click="openReleasePage"
        >
          {{ t("update.goDownload") }}
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { dateLocale, t } from "../i18n";
import type { UpdateState } from "../types/studio";

const emit = defineEmits<{
  toast: [message: string, kind?: "info" | "error"];
}>();

const DISMISS_KEY = "studio_update_dismissed";

const state = ref<UpdateState | null>(null);
const dismissedVersion = ref<string | null>(readDismissed());
const restarting = ref(false);
/** Set while the user explicitly asked to check, so we report the outcome. */
let manualCheck = false;
/** Errors are only surfaced in the banner when they follow a user action. */
const showError = ref(false);
let unsub: (() => void) | null = null;

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

const visible = computed(() => {
  const s = state.value;
  if (!s) return false;
  if (s.status === "ready") return dismissedVersion.value !== s.latestVersion;
  if (s.status === "downloading" || s.status === "staging") {
    return !s.background;
  }
  if (s.status === "downloaded") return true;
  if (s.status === "error") return showError.value && Boolean(s.latestVersion);
  if (s.status !== "available") return false;
  return dismissedVersion.value !== s.latestVersion;
});

function formatBytes(n: number): string {
  if (!n) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

const sizeLabel = computed(() => formatBytes(state.value?.asset?.size ?? 0));
const progressPercent = computed(() => {
  const p = state.value?.progress;
  if (!p || !p.total) return 0;
  return Math.min(100, Math.round((p.received / p.total) * 100));
});
const progressLabel = computed(() => {
  const p = state.value?.progress;
  if (!p) return "";
  const total = p.total ? ` / ${formatBytes(p.total)}` : "";
  return `${formatBytes(p.received) || "0 KB"}${total}`;
});
const publishedLabel = computed(() => {
  const raw = state.value?.publishedAt;
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(dateLocale.value);
});

function onState(next: UpdateState) {
  state.value = next;
  if (!manualCheck) return;
  if (next.status === "checking") return;
  manualCheck = false;
  if (next.status === "up-to-date") {
    emit("toast", t("update.upToDate", { version: next.currentVersion }));
  } else if (next.status === "error") {
    emit(
      "toast",
      t("update.checkFailed", { error: next.error ?? t("common.unknownError") }),
      "error",
    );
  } else if (
    next.status === "downloading" ||
    next.status === "staging"
  ) {
    dismissedVersion.value = null;
    showError.value = true;
    emit(
      "toast",
      t("update.preparingToast", { version: next.latestVersion ?? "" }),
    );
  } else if (next.status === "available" || next.status === "ready") {
    // A manual check re-surfaces a previously dismissed version.
    dismissedVersion.value = null;
    showError.value = false;
  }
}

async function checkNow() {
  if (typeof window.studio?.checkForUpdates !== "function") return;
  manualCheck = true;
  try {
    onState(await window.studio.checkForUpdates());
  } catch (err) {
    manualCheck = false;
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

async function download() {
  showError.value = true;
  try {
    await window.studio.downloadUpdate();
  } catch {
    // Main process already broadcast the error state for the banner.
  }
}

async function installNow() {
  if (restarting.value || typeof window.studio?.installUpdate !== "function") {
    return;
  }
  restarting.value = true;
  showError.value = true;
  try {
    await window.studio.installUpdate();
  } catch {
    restarting.value = false;
  }
}

async function cancel() {
  await window.studio.cancelUpdateDownload().catch(() => {});
}

async function reveal() {
  await window.studio.revealUpdateDownload().catch(() => {});
}

function openReleasePage() {
  const url = state.value?.releaseUrl;
  if (url) void window.studio.openExternal(url);
}

function dismiss() {
  const s = state.value;
  showError.value = false;
  if (!s?.latestVersion) return;
  dismissedVersion.value = s.latestVersion;
  if (s.status === "downloaded") {
    // Hide the "downloaded" card too, without forgetting the file.
    state.value = { ...s, status: "available" };
  }
  try {
    localStorage.setItem(DISMISS_KEY, s.latestVersion);
  } catch {
    // ignore
  }
}

defineExpose({ checkNow });

onMounted(async () => {
  if (typeof window.studio?.onUpdateState === "function") {
    unsub = window.studio.onUpdateState(onState);
  }
  if (typeof window.studio?.getUpdateState === "function") {
    try {
      state.value = await window.studio.getUpdateState();
    } catch {
      // Older preload; banner just stays hidden.
    }
  }
});

onBeforeUnmount(() => {
  unsub?.();
});
</script>
