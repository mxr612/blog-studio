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
            ✕
          </button>
        </div>

        <form class="modal-body" @submit.prevent="save">
          <div v-if="statusNotice" class="agent-settings-note" :class="statusNotice.kind">
            {{ statusNotice.message }}
          </div>

          <div class="field-group">
            <span class="field-label">配置来源</span>
            <div
              class="segmented segmented-full"
              style="grid-template-columns: repeat(2, minmax(0, 1fr))"
              role="group"
              aria-label="配置来源"
            >
              <button
                type="button"
                :class="{ active: source === 'app' }"
                @click="switchSource('app')"
              >
                App 独立配置
              </button>
              <button
                type="button"
                :class="{ active: source === 'pi' }"
                @click="switchSource('pi')"
              >
                直读本机 Pi{{
                  localPi && localPi.providers.length > 0
                    ? ` (${localPi.providers.length})`
                    : ""
                }}
              </button>
            </div>
          </div>

          <!-- Local Pi Mode -->
          <template v-if="source === 'pi'">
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
              <code>models.json</code> 或 <code>auth.json</code>，或切换为「App 独立配置」。
            </div>

            <template v-else>
              <div class="field-group">
                <label class="field-label" for="agent-pi-provider-select">本机 Pi 服务商</label>
                <select
                  id="agent-pi-provider-select"
                  v-model="piProvider"
                  class="field-input"
                  @change="onPiProviderChange"
                >
                  <option
                    v-for="p in localPi.providers"
                    :key="p.id"
                    :value="p.id"
                  >
                    {{ p.label }} ({{ p.hasAuth ? `已鉴权 · ${p.authSource}` : "缺少凭据" }})
                  </option>
                </select>
              </div>

              <div class="field-group">
                <label class="field-label" for="agent-pi-model-select">模型</label>
                <select
                  id="agent-pi-model-select"
                  v-model="piModel"
                  class="field-input"
                >
                  <option
                    v-for="m in activePiProvider?.models ?? []"
                    :key="m.id"
                    :value="m.id"
                  >
                    {{ m.name }}{{ m.reasoning ? " · 支持推理" : "" }}
                  </option>
                </select>
                <span v-if="activePiProvider" class="agent-field-hint">
                  接口协议：<code>{{ activePiProvider.api }}</code>
                  <template v-if="activePiProvider.baseUrl">
                    · {{ activePiProvider.baseUrl }}
                  </template>
                </span>
              </div>
            </template>
          </template>

          <!-- App Standalone Mode -->
          <template v-else>
            <div class="field-group">
              <label class="field-label" for="agent-provider-select">模型服务商</label>
              <select
                id="agent-provider-select"
                v-model="provider"
                class="field-input"
                @change="onProviderChange"
              >
                <option
                  v-for="preset in presets"
                  :key="preset.id"
                  :value="preset.id"
                >
                  {{ preset.label }}
                </option>
              </select>
            </div>

            <div class="field-group">
              <label class="field-label" for="agent-model-input">模型 ID</label>
              <input
                id="agent-model-input"
                v-model="model"
                class="field-input"
                :placeholder="activePreset?.defaultModel || '输入模型 ID'"
                required
              />
              <div v-if="activePreset?.models.length" class="modal-presets">
                <button
                  v-for="m in activePreset.models"
                  :key="m"
                  type="button"
                  class="pill-btn"
                  :class="{ active: model.trim() === m }"
                  @click="model = m"
                >
                  {{ m }}
                </button>
              </div>
            </div>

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

            <div class="field-group">
              <label class="field-label" for="agent-baseurl-input">
                Base URL{{ provider === "openai-compatible" ? "（必填）" : "（可选，代理或自定义端点）" }}
              </label>
              <input
                id="agent-baseurl-input"
                v-model="baseUrl"
                class="field-input"
                :placeholder="activePreset?.defaultBaseUrl || 'https://api.example.com/v1'"
                :required="provider === 'openai-compatible'"
              />
            </div>
          </template>

          <div class="agent-settings-grid">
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

            <div class="field-group">
              <label class="field-label" for="agent-thinking-select">深度思考等级</label>
              <select
                id="agent-thinking-select"
                v-model="thinkingLevel"
                class="field-input"
              >
                <option value="off">关闭（响应最快）</option>
                <option value="minimal">极简 (minimal)</option>
                <option value="low">低 (low)</option>
                <option value="medium">中 (medium)</option>
                <option value="high">高 (high)</option>
              </select>
            </div>
          </div>

          <div class="field-group">
            <span class="field-label">授权策略</span>
            <div class="segmented segmented-full" role="group" aria-label="授权策略">
              <button
                type="button"
                :class="{ active: editPermission === 'propose' }"
                @click="editPermission = 'propose'"
              >
                仅建议
              </button>
              <button
                type="button"
                :class="{ active: editPermission === 'ask' }"
                @click="editPermission = 'ask'"
              >
                执行前询问
              </button>
              <button
                type="button"
                :class="{ active: editPermission === 'auto' }"
                @click="editPermission = 'auto'"
              >
                自动执行
              </button>
            </div>
            <span class="agent-field-hint">
              {{
                editPermission === "propose"
                  ? "仅生成正文修改建议卡片，允许只读读取本地文件与 Skill，不允许直接改正文或执行本地 CLI 命令。"
                  : editPermission === "ask"
                    ? "助手尝试直接改写正文或执行本地 CLI 命令前，会在评论内弹出确认卡片（经 Pi beforeToolCall 拦截鉴权）。"
                    : "允许助手直接改写正文并执行本地 CLI 命令；每次修改正文前会自动保存本地编辑历史。"
              }}
            </span>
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
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type {
  AgentCacheRetention,
  AgentEditPermission,
  AgentProviderId,
  AgentProviderPreset,
  AgentSettingsInput,
  AgentSettingsSource,
  AgentSettingsView,
  AgentThinkingLevel,
  LocalPiConfigView,
} from "../types/studio";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  saved: [settings: AgentSettingsView];
}>();

const source = ref<AgentSettingsSource>("app");
const presets = ref<AgentProviderPreset[]>([]);
const provider = ref<AgentProviderId>("anthropic");
const model = ref("claude-sonnet-4-5");
const apiKeyInput = ref("");
const clearApiKey = ref(false);
const hasSavedApiKey = ref(false);
const savedApiKeyMask = ref("");
const baseUrl = ref("");
const localPi = ref<LocalPiConfigView | null>(null);
const piProvider = ref("");
const piModel = ref("");
const cacheRetention = ref<AgentCacheRetention>("short");
const thinkingLevel = ref<AgentThinkingLevel>("off");
const editPermission = ref<AgentEditPermission>("propose");
const saving = ref(false);
const testing = ref(false);
const rescanning = ref(false);
const statusNotice = ref<{ kind: "ok" | "error"; message: string } | null>(null);

const activePreset = computed(
  () => presets.value.find((p) => p.id === provider.value) ?? presets.value[0],
);

const activePiProvider = computed(() => {
  const list = localPi.value?.providers ?? [];
  return list.find((p) => p.id === piProvider.value) ?? list[0] ?? null;
});

const apiKeyPlaceholder = computed(() => {
  if (clearApiKey.value) return "将清除已保存的 API Key，可输入新 Key";
  if (hasSavedApiKey.value) {
    return `已保存 ${savedApiKeyMask.value}（留空保持不变）`;
  }
  return "输入 API Key";
});

function ensurePiSelectionSynced(piView: LocalPiConfigView | null) {
  const providers = piView?.providers ?? [];
  if (providers.length === 0) {
    piProvider.value = "";
    piModel.value = "";
    return;
  }
  const pickedProvider =
    providers.find((p) => p.id === piProvider.value) ??
    (piView?.defaultProvider
      ? providers.find((p) => p.id === piView.defaultProvider)
      : undefined) ??
    providers.find((p) => p.hasAuth && p.models.length > 0) ??
    providers[0]!;
  piProvider.value = pickedProvider.id;

  const models = pickedProvider.models ?? [];
  const pickedModel =
    models.find((m) => m.id === piModel.value) ??
    (pickedProvider.id === piView?.defaultProvider && piView?.defaultModel
      ? models.find((m) => m.id === piView.defaultModel)
      : undefined) ??
    models[0];
  piModel.value = pickedModel?.id ?? "";
}

async function loadCurrent() {
  statusNotice.value = null;
  apiKeyInput.value = "";
  clearApiKey.value = false;
  try {
    const view = await window.studio.getAgentSettings();
    source.value = view.source ?? "app";
    presets.value = view.presets ?? [];
    provider.value = view.provider;
    model.value = view.model;
    baseUrl.value = view.baseUrl ?? "";
    localPi.value = view.localPi ?? null;
    piProvider.value = view.piProvider ?? "";
    piModel.value = view.piModel ?? "";
    ensurePiSelectionSynced(localPi.value);
    cacheRetention.value = view.cacheRetention;
    thinkingLevel.value = view.thinkingLevel;
    editPermission.value = view.editPermission ?? "propose";
    hasSavedApiKey.value = view.hasApiKey;
    savedApiKeyMask.value = view.apiKeyMask;
  } catch (err) {
    statusNotice.value = {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function rescanPi() {
  if (rescanning.value) return;
  rescanning.value = true;
  statusNotice.value = null;
  try {
    const view = await window.studio.getAgentSettings();
    localPi.value = view.localPi ?? null;
    ensurePiSelectionSynced(localPi.value);
    statusNotice.value = {
      kind: localPi.value && localPi.value.providers.length > 0 ? "ok" : "error",
      message:
        localPi.value && localPi.value.providers.length > 0
          ? `已扫描到 ${localPi.value.providers.length} 个本机 Pi 服务商`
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

function switchSource(next: AgentSettingsSource) {
  source.value = next;
  statusNotice.value = null;
  if (next === "pi") {
    ensurePiSelectionSynced(localPi.value);
  }
}

function onPiProviderChange() {
  const models = activePiProvider.value?.models ?? [];
  if (!models.some((m) => m.id === piModel.value)) {
    piModel.value = models[0]?.id ?? "";
  }
  statusNotice.value = null;
}

function onProviderChange() {
  const preset = activePreset.value;
  if (preset) {
    model.value = preset.defaultModel;
    baseUrl.value = "";
  }
  statusNotice.value = null;
}

function markClearKey() {
  apiKeyInput.value = "";
  clearApiKey.value = true;
}

function buildPayload(): AgentSettingsInput {
  const payload: AgentSettingsInput = {
    source: source.value,
    provider: provider.value,
    model: model.value.trim(),
    baseUrl: baseUrl.value.trim(),
    piProvider: piProvider.value.trim(),
    piModel: piModel.value.trim(),
    cacheRetention: cacheRetention.value,
    thinkingLevel: thinkingLevel.value,
    editPermission: editPermission.value,
  };
  if (clearApiKey.value) {
    payload.clearApiKey = true;
  } else if (apiKeyInput.value.trim()) {
    payload.apiKey = apiKeyInput.value.trim();
  }
  return payload;
}

async function testConnection() {
  if (testing.value) return;
  testing.value = true;
  statusNotice.value = null;
  try {
    const res = await window.studio.testAgentSettings(buildPayload());
    if (res.ok) {
      statusNotice.value = {
        kind: "ok",
        message: `连接成功（${res.provider ?? ""} · ${res.model ?? ""}）`,
      };
    } else {
      statusNotice.value = {
        kind: "error",
        message: res.error || "连接失败",
      };
    }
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
  if (saving.value) return;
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
    emit('close');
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
