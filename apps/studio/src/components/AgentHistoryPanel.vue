<template>
  <div
    class="modal-card agent-history-modal-card"
    role="dialog"
    aria-modal="true"
    aria-labelledby="agent-history-modal-title"
  >
    <div class="modal-header">
      <h3 id="agent-history-modal-title" class="modal-title">
        {{ t("agentHistory.title") }}<span
          v-if="resolvedThreads.length > 0"
          class="modal-title-count"
        >({{ resolvedThreads.length }})</span>
      </h3>
      <div class="agent-panel-head-actions">
        <button
          class="btn btn-quiet btn-xs"
          type="button"
          :title="t('agentHistory.newDocTitle')"
          @click="emit('start-document-comment')"
        >
          {{ t("agentHistory.newDocBtn") }}
        </button>
        <button
          class="btn btn-quiet btn-xs"
          type="button"
          :title="t('agentHistory.settingsTitle')"
          @click="emit('open-settings')"
        >
          <Settings :size="15" aria-hidden="true" />
        </button>
        <button
          class="btn btn-quiet btn-sm modal-close"
          type="button"
          :aria-label="t('agentHistory.closeAria')"
          @click="emit('close')"
        >
          <X :size="16" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="!settingsConfigured" class="agent-unconfigured-banner" style="margin: 10px 12px 0">
      <p class="agent-unconfigured-text">
        {{ t("agent.unconfigured") }}
      </p>
      <button
        class="btn btn-primary btn-xs"
        type="button"
        @click="emit('open-settings')"
      >
        {{ t("agent.goConfigure") }}
      </button>
    </div>

    <!-- Detail View of a Resolved Thread -->
    <div v-if="selectedDetail" class="agent-history-detail">
      <div class="agent-detail-bar">
        <button
          class="btn btn-quiet btn-xs"
          type="button"
          @click="selectedDetail = null"
        >
          <ArrowLeft :size="14" aria-hidden="true" /> {{ t("agentHistory.back") }}
        </button>
        <div class="agent-detail-actions">
          <button
            class="btn btn-sm btn-xs"
            type="button"
            @click="onReopen(selectedDetail.id)"
          >
            {{ t("agentHistory.reopen") }}
          </button>
          <button
            class="btn btn-quiet btn-xs"
            type="button"
            :title="t('agentHistory.deleteTitle')"
            @click="onDelete(selectedDetail.id)"
          >
            {{ t("common.delete") }}
          </button>
        </div>
      </div>

      <div
        v-if="selectedDetail.scopeType === 'selection' && selectedDetail.anchor"
        class="agent-detail-anchor"
        :class="{ clickable: selectedDetail.anchorStatus === 'attached' }"
        :title="
          selectedDetail.anchorStatus === 'attached'
            ? t('agentHistory.jumpToSelection')
            : t('agentHistory.selectionChanged')
        "
        @click="
          selectedDetail.anchorStatus === 'attached' &&
          emit('scroll-to-anchor', selectedDetail.id)
        "
      >
        <div class="agent-detail-anchor-meta">
          <span class="badge">{{ t("agent.selectionBadge") }}</span>
          <span
            v-if="selectedDetail.anchorStatus === 'detached'"
            class="badge badge-modified"
          >
            {{ t("agentHistory.anchorChanged") }}
          </span>
          <span class="badge badge-published">{{ t("agent.resolved") }}</span>
        </div>
        <div class="agent-anchor-quote">
          {{
            selectedDetail.anchor.exact.trim()
              ? truncateText(selectedDetail.anchor.exact, 140)
              : t("agentHistory.anchorDeletedNote")
          }}
        </div>
      </div>
      <div v-else class="agent-detail-anchor">
        <div class="agent-detail-anchor-meta">
          <span class="badge">{{ t("agent.docBadge") }}</span>
          <span class="badge badge-published">{{ t("agent.resolved") }}</span>
        </div>
        <div class="agent-thread-title" style="font-size: 12px">
          {{ selectedDetail.title || t("agent.docThreadFallback") }}
        </div>
      </div>

      <div class="agent-history-messages">
        <div v-if="loadingDetail" class="muted" style="font-size: 12px">
          {{ t("agent.loadingThread") }}
        </div>
        <div v-else-if="detailError" class="agent-error-text">
          {{ detailError }}
        </div>
        <template v-else>
          <div
            v-for="msg in selectedDetail.messages"
            :key="msg.id"
            class="agent-msg"
            :class="`is-${msg.role}`"
          >
            <div class="agent-msg-head">
              <span class="agent-msg-role">
                {{ msg.role === "user" ? t("agent.roleUser") : t("agent.roleAssistant") }}
              </span>
              <button
                v-if="msg.role === 'assistant' && msg.text"
                type="button"
                class="agent-msg-copy-btn"
                @click="copyReplyText(msg.id, msg.text)"
              >
                {{ copiedMessageId === msg.id ? t("common.copied") : t("common.copy") }}
              </button>
            </div>

            <template v-if="msg.role === 'user'">
              <div v-if="msg.text" class="agent-msg-body">
                {{ msg.text }}
              </div>
              <div
                v-if="msg.attachments && msg.attachments.length > 0"
                class="agent-msg-attachments"
              >
                <template v-for="att in msg.attachments" :key="att.id">
                  <img
                    v-if="att.kind === 'image' && att.previewUrl"
                    :src="att.previewUrl"
                    :alt="att.name"
                    :title="att.name"
                    class="agent-msg-attachment-img"
                  />
                  <span
                    v-else
                    class="agent-msg-attachment-file"
                    :title="att.localPath || att.name"
                  >
                    <span class="agent-attachment-ext">{{
                      att.kind === "image" ? "IMG" : fileExtLabel(att.name)
                    }}</span>
                    <span class="truncate">{{ att.name }}</span>
                    <span class="agent-attachment-size">{{
                      formatAttachmentSize(att.size)
                    }}</span>
                  </span>
                </template>
              </div>
            </template>

            <template v-else-if="msg.blocks && msg.blocks.length > 0">
              <template
                v-for="parts in [partitionTurnBlocks(msg.blocks)]"
                :key="msg.id"
              >
                <div
                  v-if="parts.processBlocks.length > 0"
                  class="agent-process-group"
                >
                  <button
                    type="button"
                    class="agent-process-toggle"
                    @click="toggleExpand(expandedProcessIds, msg.id)"
                  >
                    <span class="agent-tool-status-icon"><Check :size="12" aria-hidden="true" /></span>
                    <span>{{ formatProcessSummary(parts.processBlocks) }}</span>
                    <span class="agent-chevron">
                      <ChevronDown v-if="expandedProcessIds[msg.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                    </span>
                  </button>
                  <div
                    v-if="expandedProcessIds[msg.id]"
                    class="agent-process-group-body"
                  >
                    <template
                      v-for="pBlock in parts.processBlocks"
                      :key="pBlock.id"
                    >
                      <div
                        v-if="pBlock.type === 'thinking'"
                        class="agent-thinking-card"
                      >
                        <button
                          type="button"
                          class="agent-thinking-toggle"
                          @click="toggleExpand(expandedThinkingIds, pBlock.id)"
                        >
                          <span class="agent-thinking-dot" />
                          <span>{{ t("agent.deepThinking") }}</span>
                          <span class="agent-chevron">
                            <ChevronDown v-if="expandedThinkingIds[pBlock.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                          </span>
                        </button>
                        <div
                          v-if="expandedThinkingIds[pBlock.id]"
                          class="agent-thinking-body"
                        >
                          {{ pBlock.text }}
                        </div>
                      </div>

                      <div
                        v-else-if="pBlock.type === 'tool'"
                        class="agent-tool-row"
                        :class="`is-${pBlock.status}`"
                      >
                        <button
                          type="button"
                          class="agent-tool-row-head"
                          :disabled="!pBlock.resultPreview"
                          @click="
                            pBlock.resultPreview &&
                            toggleExpand(expandedToolIds, pBlock.id)
                          "
                        >
                          <span class="agent-tool-status-icon" aria-hidden="true">
                            <CircleAlert v-if="pBlock.status === 'error'" :size="12" aria-hidden="true" /><Check v-else :size="12" aria-hidden="true" />
                          </span>
                          <span class="agent-tool-name">{{ agentToolLabel(pBlock.name, pBlock.label) }}</span>
                          <span
                            v-if="pBlock.argSummary"
                            class="agent-tool-arg truncate"
                          >
                            {{ pBlock.argSummary }}
                          </span>
                          <span class="agent-tool-meta">
                            <span v-if="pBlock.resultSummary">{{
                              pBlock.resultSummary
                            }}</span>
                            <span v-if="pBlock.durationMs !== undefined">
                              · {{ formatDuration(pBlock.durationMs) }}
                            </span>
                            <span
                              v-if="pBlock.resultPreview"
                              class="agent-chevron"
                            >
                              <ChevronDown v-if="expandedToolIds[pBlock.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                            </span>
                          </span>
                        </button>
                        <pre
                          v-if="
                            expandedToolIds[pBlock.id] && pBlock.resultPreview
                          "
                          class="agent-tool-preview"
                        >{{ pBlock.resultPreview }}</pre>
                      </div>
                    </template>
                  </div>
                </div>

                <!-- eslint-disable vue/no-v-html -->
                <div
                  v-for="tBlock in parts.textBlocks"
                  :key="tBlock.id"
                  class="agent-md"
                  @click="onMarkdownClick"
                  v-html="renderAgentMarkdown(tBlock.text)"
                />
                <!-- eslint-enable vue/no-v-html -->

                <template
                  v-for="prBlock in parts.proposalBlocks"
                  :key="prBlock.id"
                >
                  <template
                    v-for="prop in [proposalById.get(prBlock.proposalId)]"
                    :key="prBlock.proposalId"
                  >
                    <div
                      v-if="prop"
                      class="agent-diff-card is-settled"
                      :class="`is-${prop.status}`"
                    >
                      <button
                        type="button"
                        class="agent-diff-settled-row"
                        @click="toggleExpand(expandedProposalIds, prop.id)"
                      >
                        <span class="agent-diff-title">{{
                          prop.targetText ? t("agent.propEditTitle") : t("agent.propInsertTitle")
                        }}</span>
                        <span
                          class="badge"
                          :class="proposalBadgeClass(prop.status)"
                        >
                          {{ proposalStatusLabel(prop.status) }}
                        </span>
                        <span
                          class="muted truncate"
                          style="flex: 1; text-align: left"
                        >
                          {{ prop.rationale }}
                        </span>
                        <span class="agent-chevron">
                          <ChevronDown v-if="expandedProposalIds[prop.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                        </span>
                      </button>
                      <template v-if="expandedProposalIds[prop.id]">
                        <div
                          v-if="prop.rationale"
                          class="agent-diff-rationale"
                        >
                          {{ prop.rationale }}
                        </div>
                        <div
                          v-if="prop.targetText"
                          class="agent-diff-block is-del"
                        >
                          <span class="agent-diff-sign">-</span>
                          <pre>{{ prop.targetText }}</pre>
                        </div>
                        <div class="agent-diff-block is-add">
                          <span class="agent-diff-sign">+</span>
                          <pre>{{ prop.replacement || t("agent.deleteParagraph") }}</pre>
                        </div>
                      </template>
                    </div>
                  </template>
                </template>
              </template>
            </template>

            <!-- eslint-disable vue/no-v-html -->
            <div
              v-else-if="msg.text"
              class="agent-md"
              @click="onMarkdownClick"
              v-html="renderAgentMarkdown(msg.text)"
            />
            <!-- eslint-enable vue/no-v-html -->
          </div>
        </template>
      </div>
    </div>

    <!-- Resolved Threads List -->
    <div v-else class="agent-history-list">
      <p class="muted history-panel-hint" style="margin-top: 0">
        {{ t("agentHistory.intro") }}
      </p>

      <div v-if="resolvedThreads.length === 0" class="agent-empty-state">
        <p class="muted" style="margin: 0; font-size: 12px; line-height: 1.55">
          {{ t("agentHistory.empty") }}
        </p>
      </div>

      <div
        v-for="thread in resolvedThreads"
        :key="thread.id"
        class="agent-history-card"
        role="button"
        tabindex="0"
        @click="openDetail(thread.id)"
        @keydown.enter.prevent="openDetail(thread.id)"
      >
        <div class="agent-thread-top">
          <span class="badge">
            {{ thread.scopeType === "selection" ? t("agent.selectionBadge") : t("agent.docBadge") }}
          </span>
          <span
            v-if="thread.anchorStatus === 'detached'"
            class="badge"
            :title="t('agentHistory.anchorChangedTitle')"
          >
            {{ t("agentHistory.anchorChanged") }}
          </span>
          <span class="muted" style="font-size: 11px; margin-left: auto">
            {{ formatShortTime(thread.updatedAt) }}
          </span>
        </div>
        <div class="agent-thread-title">{{ thread.title || t("agent.unnamedThread") }}</div>
        <div v-if="thread.anchor?.exact" class="agent-thread-quote">
          “{{ truncateText(thread.anchor.exact, 64) }}”
        </div>
        <div class="agent-history-card-actions" @click.stop>
          <button
            type="button"
            class="btn btn-sm btn-xs"
            @click="onReopen(thread.id)"
          >
            {{ t("agentHistory.reopen") }}
          </button>
          <button
            type="button"
            class="btn btn-quiet btn-xs"
            @click="onDelete(thread.id)"
          >
            {{ t("common.delete") }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, Check, ChevronDown, ChevronRight, CircleAlert, Settings, X } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type {
  AgentCommentThreadDetail,
  AgentCommentThreadSummary,
  AgentEditProposal,
  AgentTurnBlock,
} from "../types/studio";
import { agentToolLabel, t } from "../i18n";
import { formatAttachmentSize } from "../utils/agent-attachments";
import { renderAgentMarkdown } from "../utils/agent-markdown";

const props = defineProps<{
  docKey: string;
  docBody: string;
  localFilePath?: string | null;
  siteUrl?: string | null;
  threads: AgentCommentThreadSummary[];
  settingsConfigured: boolean;
}>();

const emit = defineEmits<{
  close: [];
  "open-settings": [];
  "start-document-comment": [];
  "reopen-comment": [commentId: string];
  "delete-comment": [commentId: string];
  "scroll-to-anchor": [commentId: string];
}>();

const selectedDetail = ref<AgentCommentThreadDetail | null>(null);
const loadingDetail = ref(false);
const detailError = ref("");
const copiedMessageId = ref<string | null>(null);
const expandedProcessIds = ref<Record<string, boolean>>({});
const expandedThinkingIds = ref<Record<string, boolean>>({});
const expandedToolIds = ref<Record<string, boolean>>({});
const expandedProposalIds = ref<Record<string, boolean>>({});
let detailSeq = 0;

const resolvedThreads = computed(() =>
  props.threads.filter((t) => t.status === "resolved"),
);

const proposalById = computed(() => {
  const map = new Map<string, AgentEditProposal>();
  for (const p of selectedDetail.value?.proposals ?? []) {
    map.set(p.id, p);
  }
  return map;
});

type ProcessBlock = Extract<AgentTurnBlock, { type: "thinking" | "tool" }>;
type TextBlock = Extract<AgentTurnBlock, { type: "text" }>;
type ProposalBlock = Extract<AgentTurnBlock, { type: "proposal" }>;

function fileExtLabel(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(String(name ?? "").trim());
  return (m?.[1]?.toUpperCase() ?? "FILE").slice(0, 5);
}

function partitionTurnBlocks(blocks: AgentTurnBlock[]) {
  const processBlocks: ProcessBlock[] = [];
  const textBlocks: TextBlock[] = [];
  const proposalBlocks: ProposalBlock[] = [];
  for (const b of blocks) {
    if (b.type === "thinking" || b.type === "tool") {
      processBlocks.push(b);
    } else if (b.type === "text") {
      textBlocks.push(b);
    } else if (b.type === "proposal") {
      proposalBlocks.push(b);
    }
  }
  return { processBlocks, textBlocks, proposalBlocks };
}

function formatProcessSummary(processBlocks: ProcessBlock[]): string {
  const hasThinking = processBlocks.some((b) => b.type === "thinking");
  const toolCount = processBlocks.filter((b) => b.type === "tool").length;
  if (hasThinking && toolCount > 0) {
    return t("agent.thoughtAndTools", { count: toolCount });
  }
  if (toolCount > 0) {
    return t("agent.usedTools", { count: toolCount });
  }
  if (hasThinking) {
    return t("agent.deepThinkingProcess");
  }
  return t("agent.processSteps", { count: processBlocks.length });
}

function toggleExpand(mapRef: Record<string, boolean>, id: string) {
  mapRef[id] = !mapRef[id];
}

function truncateText(text: string, maxLen: number) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function formatShortTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function proposalStatusLabel(status: AgentEditProposal["status"]) {
  if (status === "accepted") return t("agent.propStatusAccepted");
  if (status === "rejected") return t("agent.propStatusRejected");
  if (status === "outdated") return t("agent.propStatusOutdated");
  return t("agent.propStatusPending");
}

function proposalBadgeClass(status: AgentEditProposal["status"]) {
  if (status === "accepted") return "badge-published";
  if (status === "outdated") return "badge-modified";
  return "";
}

async function copyText(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
  }
}

async function copyReplyText(msgId: string, text: string) {
  try {
    await copyText(text);
    copiedMessageId.value = msgId;
    setTimeout(() => {
      if (copiedMessageId.value === msgId) copiedMessageId.value = null;
    }, 1400);
  } catch {
    // Ignore clipboard write errors
  }
}

async function onMarkdownClick(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const copyBtn = target.closest(".agent-code-copy");
  if (!(copyBtn instanceof HTMLButtonElement)) return;
  const code = copyBtn.getAttribute("data-copy-code") ?? "";
  try {
    await copyText(code);
    copyBtn.textContent = t("common.copied");
    setTimeout(() => {
      copyBtn.textContent = t("common.copy");
    }, 1400);
  } catch {
    // Ignore clipboard errors
  }
}

async function openDetail(commentId: string) {
  const key = props.docKey;
  if (!key || !commentId) return;
  const seq = ++detailSeq;
  loadingDetail.value = true;
  detailError.value = "";
  try {
    const detail = await window.studio.getAgentComment({
      docKey: key,
      localFilePath: props.localFilePath ?? null,
      siteUrl: props.siteUrl ?? null,
      commentId,
      currentMarkdown: props.docBody,
    });
    if (seq !== detailSeq || key !== props.docKey) return;
    selectedDetail.value = detail;
  } catch (err) {
    if (seq !== detailSeq) return;
    detailError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === detailSeq) loadingDetail.value = false;
  }
}

function onReopen(commentId: string) {
  if (selectedDetail.value?.id === commentId) {
    selectedDetail.value = null;
  }
  emit("reopen-comment", commentId);
}

function onDelete(commentId: string) {
  if (selectedDetail.value?.id === commentId) {
    selectedDetail.value = null;
  }
  emit("delete-comment", commentId);
}

watch(
  () => props.docKey,
  () => {
    detailSeq += 1;
    selectedDetail.value = null;
    detailError.value = "";
  },
);

watch(resolvedThreads, (list) => {
  const active = selectedDetail.value;
  if (active && !list.some((t) => t.id === active.id)) {
    selectedDetail.value = null;
  }
});
</script>
