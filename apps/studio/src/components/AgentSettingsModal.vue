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
            写作助手模型设置
          </h3>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            aria-label="关闭"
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
            <label class="field-label" for="agent-vendor-select">模型供应商</label>
            <select
              id="agent-vendor-select"
              :value="vendor"
              class="field-input"
              @change="onVendorChange(($event.target as HTMLSelectElement).value)"
            >
              <option value="pi">
                本机 Pi（默认）{{
                  localPi && localPi.providers.length > 0
                    ? ` · ${localPi.providers.length} 个服务商`
                    : ""
                }}
              </option>
              <option
                v-for="preset in presets"
                :key="preset.id"
                :value="preset.id"
              >
                {{ preset.label }}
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
                  {{ rescanning ? "扫描中..." : "重新扫描" }}
                </button>
              </div>
              <div class="agent-field-hint">
                实时读取本机 <code>settings.json</code> / <code>auth.json</code> /
                <code>models.json</code>，不会把密钥复制到 App 配置中。
              </div>
            </div>

            <div
              v-if="!localPi || localPi.providers.length === 0"
              class="agent-settings-note error"
            >
              未在本机 <code>~/.pi/agent</code> 中发现可用模型配置。请确认存在
              <code>models.json</code> 或 <code>auth.json</code>，或改选其他模型供应商。
            </div>
            <div v-else class="agent-field-hint">
              已扫描到 {{ localPi.providers.length }} 个服务商（{{
                piAuthedProviderCount
              }}
              个已鉴权）、共 {{ piModelCount }} 个模型。模型可在评论会话底部切换，新建会话默认沿用上次手动选择。
            </div>
          </template>

          <!-- App-managed vendor -->
          <template v-else>
            <!-- 2. Base URL -->
            <div class="field-group">
              <label class="field-label" for="agent-baseurl-input">
                Base URL{{ vendor === "openai-compatible" ? "（必填）" : "（可选，代理或自定义端点）" }}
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
                  清除已存 Key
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
                仅保存在本机 <code>~/.config/blog-studio/agent-settings.json</code>（0600 权限）。
              </span>
            </div>

            <!-- 4. Models (multiple) -->
            <div class="field-group">
              <div class="field-row" style="justify-content: space-between">
                <label class="field-label" for="agent-model-input">
                  模型（{{ models.length }}）
                </label>
                <button
                  type="button"
                  class="btn btn-quiet btn-xs"
                  :disabled="fetchingModels"
                  @click="fetchUpstreamModels"
                >
                  {{ fetchingModels ? "获取中..." : "获取模型列表" }}
                </button>
              </div>
              <div v-if="models.length > 0" class="agent-model-chips">
                <span v-for="m in models" :key="m" class="agent-model-chip">
                  <span class="truncate">{{ m }}</span>
                  <button
                    type="button"
                    class="agent-model-chip-remove"
                    :aria-label="`移除 ${m}`"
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
                placeholder="输入模型 ID 回车添加，或筛选下方候选"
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
                可添加多个模型，在评论会话底部切换使用。
              </span>
            </div>
          </template>

          <!-- 5. Prompt cache -->
          <div class="field-group">
            <span class="field-label">Prompt Cache 策略</span>
            <div class="segmented segmented-full" role="group" aria-label="Prompt Cache 策略">
              <button
                type="button"
                :class="{ active: cacheRetention === 'short' }"
                @click="cacheRetention = 'short'"
              >
                标准 (5m)
              </button>
              <button
                type="button"
                :class="{ active: cacheRetention === 'long' }"
                @click="cacheRetention = 'long'"
              >
                长效 (1h)
              </button>
              <button
                type="button"
                :class="{ active: cacheRetention === 'none' }"
                @click="cacheRetention = 'none'"
              >
                关闭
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
              {{ testing ? "测试中..." : "测试连接" }}
            </button>
            <span style="flex: 1" />
            <button
              type="button"
              class="btn btn-quiet btn-sm"
              :disabled="saving"
              @click="emit('close')"
            >
              取消
            </button>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="saving || testing"
            >
              {{ saving ? "保存中..." : "保存设置" }}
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
  if (clearApiKey.value) return "将清除已保存的 API Key，可输入新 Key";
  if (hasSavedApiKey.value) {
    return `已保存 ${savedApiKeyMask.value}（留空保持不变）`;
  }
  return "输入 API Key";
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
          ? `已扫描到 ${localPi.value.providers.length} 个服务商、${piModelCount.value} 个模型`
          : "未在 ~/.pi/agent 中扫描到可用服务商",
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
    statusNotice.value = { kind: "error", message: "请至少添加一个模型。" };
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
        message: `已获取 ${res.models.length} 个上游模型，点击下方候选添加。`,
      };
    } else {
      statusNotice.value = { kind: "error", message: res.error || "获取失败" };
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
          message: `连接成功（${res.provider ?? ""} · ${res.model ?? ""}）`,
        }
      : { kind: "error", message: res.error || "连接失败" };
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
