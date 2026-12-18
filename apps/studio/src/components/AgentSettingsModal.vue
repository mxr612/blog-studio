<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="modal-backdrop"
      @click.self="emit('close')"
    >
      <div
        class="modal-card agent-settings-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-settings-modal-title"
      >
        <div class="modal-header">
          <h3 id="agent-settings-modal-title" class="modal-title">
            {{ t("agentSettings.title") }}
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

        <form class="modal-body" @submit.prevent="save">
          <div v-if="statusNotice" class="agent-settings-note" :class="statusNotice.kind">
            {{ statusNotice.message }}
          </div>

          <!-- 1. Vendor type (local Pi is the default option) -->
          <div class="field-group">
            <label class="field-label" for="agent-vendor-select">{{ t("agentSettings.vendorLabel") }}</label>
            <select
              id="agent-vendor-select"
              :value="vendor"
              class="field-input"
              @change="onVendorChange(($event.target as HTMLSelectElement).value)"
            >
              <option value="pi">
                {{
                  t("agentSettings.localPiOption", {
                    suffix:
                      localPi && localPi.providers.length > 0
                        ? t("agentSettings.localPiProviderCount", { count: localPi.providers.length })
                        : "",
                  })
                }}
              </option>
              <option
                v-for="preset in presets"
                :key="preset.id"
                :value="preset.id"
              >
                {{ agentProviderLabel(preset.id, preset.label) }}
              </option>
            </select>
          </div>

          <!-- Local Pi -->
          <template v-if="vendor === 'pi'">
            <div class="agent-pi-status-box">
              <div class="field-row" style="justify-content: space-between; gap: 8px">
                <span class="agent-pi-dir truncate" :title="localPi?.dirPath">
                  {{ localPi?.dirPath || "~/.pi/agent" }}
                </span>
                <button
                  type="button"
                  class="btn btn-quiet btn-xs"
                  :disabled="rescanning"
                  @click="rescanPi"
                >
                  {{ rescanning ? t("agentSettings.rescanning") : t("agentSettings.rescan") }}
                </button>
              </div>
              <div class="agent-field-hint">
                {{ t("agentSettings.localPiHintPrefix") }}<code>settings.json</code> / <code>auth.json</code> /
                <code>models.json</code>{{ t("agentSettings.localPiHintSuffix") }}
              </div>
            </div>

            <div
              v-if="!localPi || localPi.providers.length === 0"
              class="agent-settings-note error"
            >
              {{ t("agentSettings.localPiMissing") }}
            </div>
            <div v-else class="agent-field-hint">
              {{
                t("agentSettings.localPiSummary", {
                  providers: localPi.providers.length,
                  authed: piAuthedProviderCount,
                  models: piModelCount,
                })
              }}
            </div>
          </template>

          <!-- App-managed vendor -->
          <template v-else>
            <!-- 2. Base URL -->
            <div class="field-group">
              <label class="field-label" for="agent-baseurl-input">
                Base URL{{
                  vendor === "openai-compatible"
                    ? t("agentSettings.baseUrlRequired")
                    : t("agentSettings.baseUrlOptional")
                }}
              </label>
              <input
                id="agent-baseurl-input"
                v-model="baseUrl"
                class="field-input"
                :placeholder="activePreset?.defaultBaseUrl || 'https://api.example.com/v1'"
                :required="vendor === 'openai-compatible'"
              />
            </div>

            <!-- 3. API Key -->
            <div class="field-group">
              <div class="field-row" style="justify-content: space-between">
                <label class="field-label" for="agent-apikey-input">API Key</label>
                <button
                  v-if="hasSavedApiKey && !clearApiKey"
                  type="button"
                  class="btn btn-quiet btn-xs"
                  @click="markClearKey"
                >
                  {{ t("agentSettings.clearKey") }}
                </button>
              </div>
              <input
                id="agent-apikey-input"
                v-model="apiKeyInput"
                type="password"
                class="field-input"
                autocomplete="off"
                :placeholder="apiKeyPlaceholder"
                @input="clearApiKey = false"
              />
              <span class="agent-field-hint">
                {{ t("agentSettings.keyStorageHintPrefix") }}<code>~/.config/blog-studio/agent-settings.json</code>{{ t("agentSettings.keyStorageHintSuffix") }}
              </span>
            </div>

            <!-- 4. Models (multiple) -->
            <div class="field-group">
              <div class="field-row" style="justify-content: space-between">
                <label class="field-label" for="agent-model-input">
                  {{ t("agentSettings.modelsCount", { count: models.length }) }}
                </label>
                <button
                  type="button"
                  class="btn btn-quiet btn-xs"
                  :disabled="fetchingModels"
                  @click="fetchUpstreamModels"
                >
                  {{ fetchingModels ? t("agentSettings.fetchingModels") : t("agentSettings.fetchModels") }}
                </button>
              </div>
              <div v-if="models.length > 0" class="agent-model-chips">
                <span v-for="m in models" :key="m" class="agent-model-chip">
                  <span class="truncate">{{ m }}</span>
                  <button
                    type="button"
                    class="agent-model-chip-remove"
                    :aria-label="t('agentSettings.removeModelAria', { model: m })"
                    @click="removeModel(m)"
                  >
                    <X :size="16" aria-hidden="true" />
                  </button>
                </span>
              </div>
              <input
                id="agent-model-input"
                v-model="modelInput"
                class="field-input"
                :placeholder="t('agentSettings.modelInputPlaceholder')"
                @keydown.enter.prevent="addModel(modelInput)"
              />
              <div v-if="candidateModels.length > 0" class="agent-model-candidates">
                <button
                  v-for="m in candidateModels"
                  :key="m"
                  type="button"
                  class="pill-btn"
                  @click="addModel(m)"
                >
                  + {{ m }}
                </button>
              </div>
              <span class="agent-field-hint">
                {{ t("agentSettings.multiModelHint") }}
              </span>
            </div>
          </template>

          <!-- 5. Prompt cache -->
          <div class="field-group">
            <span class="field-label">{{ t("agentSettings.cacheLabel") }}</span>
            <div class="segmented segmented-full" role="group" :aria-label="t('agentSettings.cacheLabel')">
              <button
                type="button"
                :class="{ active: cacheRetention === 'short' }"
                @click="cacheRetention = 'short'"
              >
                {{ t("agentSettings.cacheShort") }}
              </button>
              <button
                type="button"
                :class="{ active: cacheRetention === 'long' }"
                @click="cacheRetention = 'long'"
              >
                {{ t("agentSettings.cacheLong") }}
              </button>
              <button
                type="button"
                :class="{ active: cacheRetention === 'none' }"
                @click="cacheRetention = 'none'"
              >
                {{ t("agentSettings.cacheNone") }}
              </button>
            </div>
          </div>

          <div class="modal-footer">
            <button
              type="button"
              class="btn btn-sm"
              :disabled="testing || saving"
              @click="testConnection"
            >
              {{ testing ? t("agentSettings.testing") : t("agentSettings.testConnection") }}
            </button>
            <span style="flex: 1" />
            <button
              type="button"
              class="btn btn-quiet btn-sm"
              :disabled="saving"
              @click="emit('close')"
            >
              {{ t("common.cancel") }}
            </button>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="saving || testing"
            >
              {{ saving ? t("common.saving") : t("agentSettings.saveSettings") }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { X } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { agentProviderLabel, t } from "../i18n";
import type {
  AgentCacheRetention,
  AgentProviderId,
  AgentProviderPreset,
  AgentSettingsInput,
  AgentSettingsView,
  LocalPiConfigView,
} from "../types/studio";

type VendorId = "pi" | AgentProviderId;

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  saved: [settings: AgentSettingsView];
}>();

const vendor = ref<VendorId>("pi");
const presets = ref<AgentProviderPreset[]>([]);
const baseUrl = ref("");
const models = ref<string[]>([]);
const defaultModel = ref("");
const modelInput = ref("");
const fetchedModels = ref<string[]>([]);
const apiKeyInput = ref("");
const clearApiKey = ref(false);
const hasSavedApiKey = ref(false);
const savedApiKeyMask = ref("");
const localPi = ref<LocalPiConfigView | null>(null);
const cacheRetention = ref<AgentCacheRetention>("short");
const saving = ref(false);
const testing = ref(false);
const rescanning = ref(false);
const fetchingModels = ref(false);
const statusNotice = ref<{ kind: "ok" | "error"; message: string } | null>(null);

// Last saved App vendor config, restored when switching back to it
const savedApp = ref<{
  provider: AgentProviderId;
  baseUrl: string;
  models: string[];
  model: string;
} | null>(null);

const activePreset = computed(() =>
  vendor.value === "pi"
    ? null
    : (presets.value.find((p) => p.id === vendor.value) ?? null),
);

const piAuthedProviderCount = computed(
  () => (localPi.value?.providers ?? []).filter((p) => p.hasAuth).length,
);

const piModelCount = computed(() =>
  (localPi.value?.providers ?? []).reduce(
    (sum, p) => sum + (p.models?.length ?? 0),
    0,
  ),
);

const candidateModels = computed(() => {
  const selected = new Set(models.value);
  const filter = modelInput.value.trim().toLowerCase();
  const pool = [...fetchedModels.value, ...(activePreset.value?.models ?? [])];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of pool) {
    if (selected.has(id) || seen.has(id)) continue;
    if (filter && !id.toLowerCase().includes(filter)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
});

const apiKeyPlaceholder = computed(() => {
  if (clearApiKey.value) return t("agentSettings.keyWillClear");
  if (hasSavedApiKey.value) {
    return t("agentSettings.keySaved", { mask: savedApiKeyMask.value });
  }
  return t("agentSettings.keyPlaceholder");
});

function applyAppConfig(provider: AgentProviderId) {
  const saved = savedApp.value;
  if (saved && saved.provider === provider) {
    baseUrl.value = saved.baseUrl;
    models.value = [...saved.models];
    defaultModel.value = saved.model;
  } else {
    const preset = presets.value.find((p) => p.id === provider);
    baseUrl.value = "";
    models.value = preset?.defaultModel ? [preset.defaultModel] : [];
    defaultModel.value = preset?.defaultModel ?? "";
  }
  fetchedModels.value = [];
  modelInput.value = "";
}

async function loadCurrent() {
  statusNotice.value = null;
  apiKeyInput.value = "";
  clearApiKey.value = false;
  modelInput.value = "";
  fetchedModels.value = [];
  try {
    const view = await window.studio.getAgentSettings();
    presets.value = view.presets ?? [];
    localPi.value = view.localPi ?? null;
    cacheRetention.value = view.cacheRetention;
    hasSavedApiKey.value = view.hasApiKey;
    savedApiKeyMask.value = view.apiKeyMask;
    savedApp.value = {
      provider: view.provider,
      baseUrl: view.baseUrl ?? "",
      models: view.models?.length ? [...view.models] : [view.model],
      model: view.model,
    };
    vendor.value = view.source === "pi" ? "pi" : view.provider;
    applyAppConfig(view.provider);
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function onVendorChange(next: string) {
  const prev = vendor.value;
  vendor.value = next as VendorId;
  statusNotice.value = null;
  if (next !== "pi" && next !== prev) {
    applyAppConfig(next as AgentProviderId);
  }
}

async function rescanPi() {
  if (rescanning.value) return;
  rescanning.value = true;
  statusNotice.value = null;
  try {
    const view = await window.studio.getAgentSettings();
    localPi.value = view.localPi ?? null;
    statusNotice.value = {
      kind: localPi.value && localPi.value.providers.length > 0 ? "ok" : "error",
      message:
        localPi.value && localPi.value.providers.length > 0
          ? t("agentSettings.rescannedOk", {
              providers: localPi.value.providers.length,
              models: piModelCount.value,
            })
          : t("agentSettings.rescannedEmpty"),
    };
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    rescanning.value = false;
  }
}

function addModel(raw: string) {
  const id = raw.trim();
  if (!id) return;
  if (!models.value.includes(id)) {
    models.value = [...models.value, id];
  }
  modelInput.value = "";
}

function removeModel(id: string) {
  models.value = models.value.filter((m) => m !== id);
}

function markClearKey() {
  apiKeyInput.value = "";
  clearApiKey.value = true;
}

function buildPayload(): AgentSettingsInput {
  if (vendor.value === "pi") {
    return { source: "pi", cacheRetention: cacheRetention.value };
  }
  const list = [...models.value];
  const payload: AgentSettingsInput = {
    source: "app",
    provider: vendor.value,
    baseUrl: baseUrl.value.trim(),
    models: list,
    model: list.includes(defaultModel.value) ? defaultModel.value : list[0],
    cacheRetention: cacheRetention.value,
  };
  if (clearApiKey.value) {
    payload.clearApiKey = true;
  } else if (apiKeyInput.value.trim()) {
    payload.apiKey = apiKeyInput.value.trim();
  }
  return payload;
}

function validateAppModels(): boolean {
  if (vendor.value !== "pi" && models.value.length === 0) {
    statusNotice.value = { kind: "error", message: t("agentSettings.needOneModel") };
    return false;
  }
  return true;
}

async function fetchUpstreamModels() {
  if (fetchingModels.value || vendor.value === "pi") return;
  if (typeof window.studio?.listAgentRemoteModels !== "function") return;
  fetchingModels.value = true;
  statusNotice.value = null;
  try {
    const payload = buildPayload();
    delete payload.models;
    delete payload.model;
    const res = await window.studio.listAgentRemoteModels(payload);
    if (res.ok && res.models) {
      fetchedModels.value = res.models;
      statusNotice.value = {
        kind: "ok",
        message: t("agentSettings.fetchedModels", { count: res.models.length }),
      };
    } else {
      statusNotice.value = { kind: "error", message: res.error || t("agentSettings.fetchFailed") };
    }
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    fetchingModels.value = false;
  }
}

async function testConnection() {
  if (testing.value || !validateAppModels()) return;
  testing.value = true;
  statusNotice.value = null;
  try {
    const res = await window.studio.testAgentSettings(buildPayload());
    statusNotice.value = res.ok
      ? {
          kind: "ok",
          message: t("agentSettings.testOk", {
            provider: res.provider ?? "",
            model: res.model ?? "",
          }),
        }
      : { kind: "error", message: res.error || t("agentSettings.testFailed") };
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    testing.value = false;
  }
}

async function save() {
  if (saving.value || !validateAppModels()) return;
  saving.value = true;
  statusNotice.value = null;
  try {
    const saved = await window.studio.saveAgentSettings(buildPayload());
    hasSavedApiKey.value = saved.hasApiKey;
    savedApiKeyMask.value = saved.apiKeyMask;
    localPi.value = saved.localPi ?? null;
    apiKeyInput.value = "";
    clearApiKey.value = false;
    emit("saved", saved);
    emit("close");
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    saving.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open) {
    emit("close");
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void loadCurrent();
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
