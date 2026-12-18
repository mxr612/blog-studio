<template>
  <aside class="agent-margin" :aria-label="t('agent.marginAria')">
    <div v-if="!settingsConfigured" class="agent-unconfigured-banner">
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

    <!-- Anchored Margin Canvas (Only Open / Unresolved Conversations, Always Expanded) -->
    <div
      class="agent-margin-canvas"
      :style="{ minHeight: `${Math.max(120, layoutResult.totalHeight)}px` }"
    >
      <!-- New Comment Composer Card (Anchored to Selection or Document Top) -->
      <div
        v-if="composerVisible"
        :ref="(el) => setSlotRef('__composer__', el)"
        class="agent-margin-slot is-focused"
        :style="{
          transform: `translateY(${layoutResult.tops['__composer__'] ?? 0}px)`,
        }"
      >
        <form
          class="agent-composer-card"
          :class="{ 'is-drag-over': dragOverComposer }"
          @submit.prevent="submitNewComment"
          @dragenter="onComposerDragEnter"
          @dragover="onComposerDragOver"
          @dragleave="onComposerDragLeave"
          @drop="onComposerDrop"
        >
          <div v-if="composerMode === 'document'" class="agent-composer-top">
            <span class="badge">{{ t("agent.docCommentBadge") }}</span>
          </div>

          <div v-if="newCommentAttachments.length > 0" class="agent-attachment-strip">
            <div
              v-for="att in newCommentAttachments"
              :key="att.id"
              class="agent-attachment-chip"
              :class="`is-${att.kind}`"
              :title="att.name"
            >
              <img
                v-if="att.kind === 'image' && att.previewUrl"
                :src="att.previewUrl"
                :alt="att.name"
                class="agent-attachment-thumb"
              />
              <span v-else class="agent-attachment-ext">{{
                fileExtLabel(att.name)
              }}</span>
              <span class="agent-attachment-name truncate">{{ att.name }}</span>
              <span class="agent-attachment-size">{{
                formatAttachmentSize(att.size)
              }}</span>
              <button
                type="button"
                class="agent-attachment-remove"
                :aria-label="t('agent.removeAttachmentAria')"
                @click="removeNewCommentAttachment(att.id)"
              >
                ×
              </button>
            </div>
          </div>

          <textarea
            ref="newCommentInputRef"
            v-model="newCommentPrompt"
            class="agent-textarea"
            rows="3"
            :placeholder="
              composerMode === 'selection'
                ? t('agent.composerSelectionPlaceholder')
                : t('agent.composerDocPlaceholder')
            "
            :disabled="creatingComment"
            @keydown="onNewCommentKeydown"
            @paste="onNewCommentPaste"
          />
          <div v-if="composerError" class="agent-error-text">
            {{ composerError }}
          </div>
          <div class="agent-composer-footer">
            <div class="agent-footer-controls">
              <button
                type="button"
                class="agent-footer-control-btn agent-footer-settings-btn"
                :class="{ 'is-open': isFooterOpen('__composer__') }"
                :title="footerSettingsTitle('__composer__')"
                :aria-expanded="isFooterOpen('__composer__')"
                aria-haspopup="menu"
                @click.stop="toggleFooterPopover('__composer__', $event)"
              >
                <PermissionIcon
                  class="agent-perm-icon"
                  :class="`is-${footerPermission('__composer__')}`"
                  :permission="footerPermission('__composer__')"
                />
                <span class="agent-footer-control-model-label">{{
                  footerSummary('__composer__')
                }}</span>
                <svg
                  class="agent-footer-chevron"
                  viewBox="0 0 24 24"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </div>
            <div class="agent-reply-actions">
              <button
                class="btn btn-quiet btn-xs"
                type="button"
                @click="cancelComposer"
              >
                {{ t("common.cancel") }}
              </button>
              <button
                class="btn btn-primary btn-xs"
                type="submit"
                :disabled="
                  creatingComment ||
                  (!newCommentPrompt.trim() && newCommentAttachments.length === 0)
                "
              >
                {{ creatingComment ? t("common.sending") : t("common.send") }}
              </button>
            </div>
          </div>
        </form>
      </div>

      <!-- Always-Expanded Unresolved Thread Cards -->
      <div
        v-for="thread in openThreads"
        :key="thread.id"
        :ref="(el) => setSlotRef(thread.id, el)"
        class="agent-margin-slot"
        :class="{
          'is-focused': !composerVisible && selectedCommentId === thread.id,
        }"
        :style="{
          transform: `translateY(${layoutResult.tops[thread.id] ?? 0}px)`,
        }"
        @pointerdown="emit('select-comment', thread.id)"
      >
        <div
          class="agent-card-expanded"
          :class="{
            'is-focused': !composerVisible && selectedCommentId === thread.id,
            'is-drag-over': Boolean(dragOverThreadMap[thread.id]),
          }"
          @dragenter="onThreadDragEnter(thread.id, $event)"
          @dragover="onThreadDragOver(thread.id, $event)"
          @dragleave="onThreadDragLeave(thread.id)"
          @drop="onThreadDrop(thread.id, $event)"
        >
          <div
            v-if="thread.scopeType === 'document'"
            class="agent-detail-anchor"
          >
            <div class="agent-detail-anchor-meta">
              <span class="badge">{{ t("agent.docBadge") }}</span>
              <span class="agent-thread-title truncate" style="font-size: 12px">
                {{ thread.title || t("agent.docThreadFallback") }}
              </span>
            </div>
          </div>

          <div class="agent-messages-wrap">
            <div
              :ref="(el) => setMessagesScrollRef(thread.id, el)"
              class="agent-messages-list"
              @scroll="onMessagesScroll(thread.id)"
            >
              <div
                v-if="!getDetail(thread.id) && !isThreadStreaming(thread.id)"
                class="muted"
                style="font-size: 12px; padding: 4px 2px"
              >
                {{ t("agent.loadingThread") }}
              </div>

              <template v-for="detail in [getDetail(thread.id)]" :key="thread.id">
                <template v-if="detail">
                  <div
                    v-for="msg in detail.messages"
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

                    <!-- User message -->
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

                    <!-- Persisted Assistant Message: Collapsed Process Group -> Reply Text -> Bottom Proposals -->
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
                            <span>{{
                              formatProcessSummary(parts.processBlocks)
                            }}</span>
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
                                  @click="
                                    toggleExpand(expandedThinkingIds, pBlock.id)
                                  "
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
                                  <span
                                    class="agent-tool-status-icon"
                                    aria-hidden="true"
                                  >
                                    <CircleAlert v-if="pBlock.status === 'error'" :size="12" aria-hidden="true" /><Check v-else :size="12" aria-hidden="true" />
                                  </span>
                                  <span class="agent-tool-name">{{
                                    agentToolLabel(pBlock.name, pBlock.label)
                                  }}</span>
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
                                    expandedToolIds[pBlock.id] &&
                                    pBlock.resultPreview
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
                          v-html="renderSettledMarkdown(tBlock.text)"
                        />
                        <!-- eslint-enable vue/no-v-html -->

                        <template
                          v-for="prBlock in parts.proposalBlocks"
                          :key="prBlock.id"
                        >
                          <template
                            v-for="prop in [
                              findProposalById(detail, prBlock.proposalId),
                            ]"
                            :key="prBlock.proposalId"
                          >
                            <div
                              v-if="prop"
                              class="agent-diff-card"
                              :class="[
                                `is-${prop.status}`,
                                {
                                  'is-settled':
                                    isProposalSettled(prop.status) &&
                                    !expandedProposalIds[prop.id],
                                },
                              ]"
                            >
                              <template
                                v-if="
                                  isProposalSettled(prop.status) &&
                                  !expandedProposalIds[prop.id]
                                "
                              >
                                <button
                                  type="button"
                                  class="agent-diff-settled-row"
                                  @click="
                                    toggleExpand(expandedProposalIds, prop.id)
                                  "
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
                                  <span class="agent-chevron"><ChevronRight :size="12" aria-hidden="true" /></span>
                                </button>
                              </template>
                              <template v-else>
                                <div class="agent-diff-head">
                                  <span class="agent-diff-title">{{
                                    prop.targetText ? t("agent.propEditTitle") : t("agent.propInsertTitle")
                                  }}</span>
                                  <div class="field-row" style="gap: 4px">
                                    <span
                                      class="badge"
                                      :class="proposalBadgeClass(prop.status)"
                                    >
                                      {{ proposalStatusLabel(prop.status) }}
                                    </span>
                                    <button
                                      v-if="isProposalSettled(prop.status)"
                                      type="button"
                                      class="btn btn-quiet btn-xs"
                                      @click="
                                        toggleExpand(expandedProposalIds, prop.id)
                                      "
                                    >
                                      {{ t("common.collapse") }}
                                    </button>
                                  </div>
                                </div>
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
                                  <pre>{{
                                    prop.replacement || t("agent.deleteParagraph")
                                  }}</pre>
                                </div>
                                <div
                                  v-if="prop.bibtex"
                                  class="agent-diff-block is-bib"
                                >
                                  <span class="agent-diff-sign">Bib</span>
                                  <pre>{{ prop.bibtex }}</pre>
                                </div>
                                <div
                                  v-if="prop.status === 'pending'"
                                  class="agent-diff-actions"
                                >
                                  <button
                                    type="button"
                                    class="btn btn-primary btn-xs"
                                    @click="
                                      emit('apply-proposal', {
                                        commentId: thread.id,
                                        proposal: prop,
                                        resolveAfter: true,
                                      })
                                    "
                                  >
                                    {{
                                      prop.targetText ? t("agent.acceptAndResolve") : t("agent.insertAndResolve")
                                    }}
                                  </button>
                                  <button
                                    type="button"
                                    class="btn btn-sm"
                                    @click="
                                      emit('apply-proposal', {
                                        commentId: thread.id,
                                        proposal: prop,
                                        resolveAfter: false,
                                      })
                                    "
                                  >
                                    {{
                                      prop.targetText ? t("agent.acceptEdit") : t("agent.propInsertTitle")
                                    }}
                                  </button>
                                  <button
                                    type="button"
                                    class="btn btn-quiet btn-xs"
                                    @click="rejectProposal(thread.id, prop.id)"
                                  >
                                    {{ t("common.ignore") }}
                                  </button>
                                </div>
                              </template>
                            </div>
                          </template>
                        </template>
                      </template>
                    </template>

                    <!-- Fallback for legacy messages without blocks -->
                    <template v-else>
                      <div
                        v-if="msg.tools && msg.tools.length > 0"
                        class="agent-process-group"
                      >
                        <button
                          type="button"
                          class="agent-process-toggle"
                          @click="toggleExpand(expandedProcessIds, msg.id)"
                        >
                          <span class="agent-tool-status-icon"><Check :size="12" aria-hidden="true" /></span>
                          <span>{{ t("agent.usedTools", { count: msg.tools.length }) }}</span>
                          <span class="agent-chevron">
                            <ChevronDown v-if="expandedProcessIds[msg.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                          </span>
                        </button>
                        <div
                          v-if="expandedProcessIds[msg.id]"
                          class="agent-process-group-body"
                        >
                          <div
                            v-for="tool in msg.tools"
                            :key="tool.toolCallId"
                            class="agent-tool-row is-done"
                          >
                            <div class="agent-tool-row-head">
                              <span class="agent-tool-status-icon"><Check :size="12" aria-hidden="true" /></span>
                              <span class="agent-tool-name">{{ agentToolLabel(tool.name, tool.label) }}</span>
                              <span
                                v-if="tool.argSummary"
                                class="agent-tool-arg truncate"
                              >
                                {{ tool.argSummary }}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                      <!-- eslint-disable vue/no-v-html -->
                      <div
                        v-if="msg.text"
                        class="agent-md"
                        @click="onMarkdownClick"
                        v-html="renderSettledMarkdown(msg.text)"
                      />
                      <!-- eslint-enable vue/no-v-html -->
                    </template>
                  </div>

                  <!-- Unlinked fallback proposals (legacy) -->
                  <div
                    v-for="proposal in getUnlinkedProposals(detail)"
                    :key="proposal.id"
                    class="agent-diff-card"
                    :class="`is-${proposal.status}`"
                  >
                    <div class="agent-diff-head">
                      <span class="agent-diff-title">{{
                        proposal.targetText ? t("agent.propEditTitle") : t("agent.propInsertTitle")
                      }}</span>
                      <span
                        class="badge"
                        :class="proposalBadgeClass(proposal.status)"
                      >
                        {{ proposalStatusLabel(proposal.status) }}
                      </span>
                    </div>
                    <div v-if="proposal.rationale" class="agent-diff-rationale">
                      {{ proposal.rationale }}
                    </div>
                    <div
                      v-if="proposal.targetText"
                      class="agent-diff-block is-del"
                    >
                      <span class="agent-diff-sign">-</span>
                      <pre>{{ proposal.targetText }}</pre>
                    </div>
                    <div class="agent-diff-block is-add">
                      <span class="agent-diff-sign">+</span>
                      <pre>{{ proposal.replacement || t("agent.deleteParagraph") }}</pre>
                    </div>
                    <div
                      v-if="proposal.bibtex"
                      class="agent-diff-block is-bib"
                    >
                      <span class="agent-diff-sign">Bib</span>
                      <pre>{{ proposal.bibtex }}</pre>
                    </div>
                    <div
                      v-if="proposal.status === 'pending'"
                      class="agent-diff-actions"
                    >
                      <button
                        type="button"
                        class="btn btn-primary btn-xs"
                        @click="
                          emit('apply-proposal', {
                            commentId: thread.id,
                            proposal,
                            resolveAfter: true,
                          })
                        "
                      >
                        {{ proposal.targetText ? t("agent.acceptAndResolve") : t("agent.insertAndResolve") }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        @click="
                          emit('apply-proposal', {
                            commentId: thread.id,
                            proposal,
                            resolveAfter: false,
                          })
                        "
                      >
                        {{ proposal.targetText ? t("agent.acceptEdit") : t("agent.propInsertTitle") }}
                      </button>
                      <button
                        type="button"
                        class="btn btn-quiet btn-xs"
                        @click="rejectProposal(thread.id, proposal.id)"
                      >
                        {{ t("common.ignore") }}
                      </button>
                    </div>
                  </div>
                </template>
              </template>

              <!-- Sealed Pre-Steer Live Segments -->
              <template v-if="isThreadStreaming(thread.id)">
                <div
                  v-for="item in getLiveHistory(thread.id)"
                  :key="item.id"
                  class="agent-msg"
                  :class="`is-${item.role}`"
                >
                  <div class="agent-msg-head">
                    <span class="agent-msg-role">
                      {{ item.role === "user" ? t("agent.roleUser") : t("agent.roleAssistant") }}
                    </span>
                  </div>
                  <template v-if="item.role === 'user'">
                    <div v-if="item.text" class="agent-msg-body">
                      {{ item.text }}
                    </div>
                    <div
                      v-if="item.attachments && item.attachments.length > 0"
                      class="agent-msg-attachments"
                    >
                      <template v-for="att in item.attachments" :key="att.id">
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
                  <template v-else>
                    <template
                      v-for="parts in [partitionLiveBlocks(item.blocks)]"
                      :key="item.id"
                    >
                      <div
                        v-if="parts.processBlocks.length > 0"
                        class="agent-process-group"
                      >
                        <button
                          type="button"
                          class="agent-process-toggle"
                          @click="toggleExpand(expandedProcessIds, item.id)"
                        >
                          <span class="agent-tool-status-icon"><Check :size="12" aria-hidden="true" /></span>
                          <span>{{
                            formatProcessSummary(parts.processBlocks)
                          }}</span>
                          <span class="agent-chevron">
                            <ChevronDown v-if="expandedProcessIds[item.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                          </span>
                        </button>
                        <div
                          v-if="expandedProcessIds[item.id]"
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
                                @click="
                                  toggleExpand(expandedThinkingIds, pBlock.id)
                                "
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
                                {{ pBlock.targetText }}
                              </div>
                            </div>

                            <div
                              v-else-if="pBlock.type === 'tool'"
                              class="agent-tool-row"
                              :class="`is-${pBlock.status === 'error' ? 'error' : 'done'}`"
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
                                <span
                                  class="agent-tool-status-icon"
                                  aria-hidden="true"
                                >
                                  <CircleAlert v-if="pBlock.status === 'error'" :size="12" aria-hidden="true" /><Check v-else :size="12" aria-hidden="true" />
                                </span>
                                <span class="agent-tool-name">{{
                                  agentToolLabel(pBlock.name, pBlock.label)
                                }}</span>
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
                                  expandedToolIds[pBlock.id] &&
                                  pBlock.resultPreview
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
                        v-html="renderSettledMarkdown(tBlock.targetText)"
                      />
                      <!-- eslint-enable vue/no-v-html -->
                    </template>
                  </template>
                </div>
              </template>

              <!-- Live Streaming Assistant Bubble -->
              <div
                v-if="isThreadStreaming(thread.id)"
                class="agent-msg is-assistant is-streaming"
              >
                <div class="agent-msg-head">
                  <span class="agent-msg-role">
                    {{ t("agent.roleAssistant") }}
                    <span class="agent-streaming-pill">
                      <span class="agent-pulse-dot" />
                      {{ t("agent.generating") }}
                    </span>
                  </span>
                </div>

                <div
                  v-if="getLiveBlocks(thread.id).length === 0"
                  class="agent-thinking-placeholder"
                >
                  <span class="agent-pulse-dot" />
                  <span>{{
                    getLiveHistory(thread.id).length > 0
                      ? t("agent.steerContinuing")
                      : t("agent.analyzingContext")
                  }}</span>
                </div>

                <template
                  v-for="(block, bIdx) in getLiveBlocks(thread.id)"
                  :key="block.id"
                >
                  <div
                    v-if="block.type === 'thinking'"
                    class="agent-thinking-card is-live"
                  >
                    <button
                      type="button"
                      class="agent-thinking-toggle"
                      @click="toggleLiveThinking(block)"
                    >
                      <span
                        class="agent-thinking-dot"
                        :class="{ 'is-active': !liveHasTextStarted(thread.id) }"
                      />
                      <span>{{
                        liveHasTextStarted(thread.id) ? t("agent.deepThinking") : t("agent.deepThinkingActive")
                      }}</span>
                      <span class="agent-chevron">
                        <ChevronRight v-if="block.collapsed" :size="12" aria-hidden="true" /><ChevronDown v-else :size="12" aria-hidden="true" />
                      </span>
                    </button>
                    <div v-if="!block.collapsed" class="agent-thinking-body">
                      {{ block.targetText.slice(0, block.displayedLen) }}
                      <span
                        v-if="isBlockTyping(block)"
                        class="agent-typing-caret"
                        aria-hidden="true"
                      />
                    </div>
                  </div>

                  <div
                    v-else-if="block.type === 'tool'"
                    class="agent-tool-row"
                    :class="`is-${block.status}`"
                  >
                    <button
                      type="button"
                      class="agent-tool-row-head"
                      :disabled="!block.resultPreview"
                      @click="
                        block.resultPreview &&
                        toggleExpand(expandedToolIds, block.id)
                      "
                    >
                      <span
                        v-if="block.status === 'running'"
                        class="agent-tool-spinner"
                        aria-hidden="true"
                      />
                      <span
                        v-else
                        class="agent-tool-status-icon"
                        aria-hidden="true"
                      >
                        <CircleAlert v-if="block.status === 'error'" :size="12" aria-hidden="true" /><Check v-else :size="12" aria-hidden="true" />
                      </span>
                      <span class="agent-tool-name">{{ agentToolLabel(block.name, block.label) }}</span>
                      <span
                        v-if="block.argSummary"
                        class="agent-tool-arg truncate"
                      >
                        {{ block.argSummary }}
                      </span>
                      <span class="agent-tool-meta">
                        <span v-if="block.status === 'running'">{{ t("agent.running") }}</span>
                        <template v-else>
                          <span v-if="block.resultSummary">{{
                            block.resultSummary
                          }}</span>
                          <span v-if="block.durationMs !== undefined">
                            · {{ formatDuration(block.durationMs) }}
                          </span>
                          <span v-if="block.resultPreview" class="agent-chevron">
                            <ChevronDown v-if="expandedToolIds[block.id]" :size="12" aria-hidden="true" /><ChevronRight v-else :size="12" aria-hidden="true" />
                          </span>
                        </template>
                      </span>
                    </button>
                    <pre
                      v-if="expandedToolIds[block.id] && block.resultPreview"
                      class="agent-tool-preview"
                    >{{ block.resultPreview }}</pre>
                  </div>

                  <!-- eslint-disable vue/no-v-html -->
                  <div
                    v-else-if="block.type === 'text'"
                    class="agent-md"
                    @click="onMarkdownClick"
                    v-html="
                      renderAgentMarkdown(
                        block.targetText.slice(0, block.displayedLen),
                        {
                          streaming: true,
                          caret: shouldShowTextCaret(thread.id, bIdx),
                        },
                      )
                    "
                  />
                  <!-- eslint-enable vue/no-v-html -->
                </template>

                <!-- Pending Approval Requests (Direct Edit or Local CLI) -->
                <div
                  v-for="req in getPendingApprovals(thread.id)"
                  :key="req.requestId"
                  class="agent-approval-card"
                >
                  <template v-if="req.kind === 'bash'">
                    <div class="agent-diff-head">
                      <span class="agent-diff-title">{{ t("agent.approvalBash") }}</span>
                      <span class="badge badge-modified">{{ t("agent.pendingConfirm") }}</span>
                    </div>
                    <div v-if="req.cwd" class="agent-diff-rationale">
                      {{ t("agent.cwdLabel", { cwd: req.cwd }) }}
                    </div>
                    <div class="agent-diff-block is-cmd">
                      <span class="agent-diff-sign">$</span>
                      <pre>{{ req.command || "" }}</pre>
                    </div>
                  </template>
                  <template v-else-if="req.kind === 'bibliography'">
                    <div class="agent-diff-head">
                      <span class="agent-diff-title">{{
                        req.bibAction === "remove"
                          ? t("agent.approvalBibRemove")
                          : t("agent.approvalBibUpsert")
                      }}</span>
                      <span class="badge badge-modified">{{ t("agent.pendingConfirm") }}</span>
                    </div>
                    <div v-if="req.rationale" class="agent-diff-rationale">
                      {{ req.rationale }}
                    </div>
                    <div
                      v-if="req.bibAction === 'remove'"
                      class="agent-diff-block is-del"
                    >
                      <span class="agent-diff-sign">-</span>
                      <pre>{{
                        (req.bibKeys ?? []).map((k) => `@${k}`).join(", ")
                      }}</pre>
                    </div>
                    <div v-else class="agent-diff-block is-bib">
                      <span class="agent-diff-sign">Bib</span>
                      <pre>{{ req.bibtex || "" }}</pre>
                    </div>
                  </template>
                  <template v-else>
                    <div class="agent-diff-head">
                      <span class="agent-diff-title">{{ t("agent.approvalEdit") }}</span>
                      <span class="badge badge-modified">{{ t("agent.pendingConfirm") }}</span>
                    </div>
                    <div v-if="req.rationale" class="agent-diff-rationale">
                      {{ req.rationale }}
                    </div>
                    <div v-if="req.targetText" class="agent-diff-block is-del">
                      <span class="agent-diff-sign">-</span>
                      <pre>{{ req.targetText }}</pre>
                    </div>
                    <div class="agent-diff-block is-add">
                      <span class="agent-diff-sign">+</span>
                      <pre>{{ req.replacement || t("agent.deleteParagraph") }}</pre>
                    </div>
                  </template>
                  <div class="agent-diff-actions">
                    <button
                      type="button"
                      class="btn btn-primary btn-xs"
                      @click="respondApproval(req.requestId, true, false)"
                    >
                      {{ t("agent.allowOnce") }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      @click="respondApproval(req.requestId, true, true)"
                    >
                      {{ t("agent.allowTurn") }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-quiet btn-xs"
                      @click="respondApproval(req.requestId, false, false)"
                    >
                      {{ t("agent.reject") }}
                    </button>
                  </div>
                </div>
              </div>

              <!-- Queued Interjections waiting for current call to finish -->
              <template v-if="isThreadStreaming(thread.id)">
                <div
                  v-for="steer in getQueuedSteers(thread.id)"
                  :key="steer.steerId"
                  class="agent-msg is-user is-queued-steer"
                >
                  <div class="agent-msg-head">
                    <span class="agent-msg-role">
                      {{ t("agent.roleUser") }}
                      <span class="agent-steer-pill">{{ t("agent.steerQueuedBadge") }}</span>
                    </span>
                  </div>
                  <div v-if="steer.text" class="agent-msg-body">{{ steer.text }}</div>
                  <div
                    v-if="steer.attachments && steer.attachments.length > 0"
                    class="agent-msg-attachments"
                  >
                    <template v-for="att in steer.attachments" :key="att.id">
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
                </div>
              </template>
            </div>

            <button
              v-if="isThreadStreaming(thread.id) && !isThreadNearBottom(thread.id)"
              type="button"
              class="agent-scroll-bottom-btn"
              @click="jumpToBottom(thread.id)"
            >
              <ArrowDown :size="14" aria-hidden="true" /> {{ t("agent.scrollToLatest") }}
            </button>
          </div>

          <form
            class="agent-reply-box"
            @submit.prevent="submitReply(thread.id)"
          >
            <div v-if="panelErrorsMap[thread.id]" class="agent-error-text">
              {{ panelErrorsMap[thread.id] }}
            </div>
            <div
              v-if="(replyAttachmentsMap[thread.id] ?? []).length > 0"
              class="agent-attachment-strip"
            >
              <div
                v-for="att in replyAttachmentsMap[thread.id]"
                :key="att.id"
                class="agent-attachment-chip"
                :class="`is-${att.kind}`"
                :title="att.name"
              >
                <img
                  v-if="att.kind === 'image' && att.previewUrl"
                  :src="att.previewUrl"
                  :alt="att.name"
                  class="agent-attachment-thumb"
                />
                <span v-else class="agent-attachment-ext">{{
                  fileExtLabel(att.name)
                }}</span>
                <span class="agent-attachment-name truncate">{{ att.name }}</span>
                <span class="agent-attachment-size">{{
                  formatAttachmentSize(att.size)
                }}</span>
                <button
                  type="button"
                  class="agent-attachment-remove"
                  :aria-label="t('agent.removeAttachmentAria')"
                  @click="removeReplyAttachment(thread.id, att.id)"
                >
                  ×
                </button>
              </div>
            </div>
            <textarea
              :value="replyPromptsMap[thread.id] ?? ''"
              class="agent-textarea"
              rows="2"
              :placeholder="
                isThreadStreaming(thread.id)
                  ? t('agent.replySteerPlaceholder')
                  : t('agent.replyPlaceholder')
              "
              @input="onReplyInput(thread.id, $event)"
              @keydown="onReplyKeydown(thread.id, $event)"
              @paste="onReplyPaste(thread.id, $event)"
            />
            <div
              v-if="
                isThreadStreaming(thread.id) &&
                getQueuedSteers(thread.id).length > 0
              "
              class="muted"
              style="font-size: 11px"
            >
              {{ t("agent.steerQueuedCount", { count: getQueuedSteers(thread.id).length }) }}
            </div>
            <div class="agent-composer-footer">
              <div class="agent-footer-controls">
                <button
                  type="button"
                  class="agent-footer-control-btn agent-footer-settings-btn"
                  :class="{ 'is-open': isFooterOpen(thread.id) }"
                  :title="footerSettingsTitle(thread.id)"
                  :aria-expanded="isFooterOpen(thread.id)"
                  aria-haspopup="menu"
                  @click.stop="toggleFooterPopover(thread.id, $event)"
                >
                  <PermissionIcon
                    class="agent-perm-icon"
                    :class="`is-${footerPermission(thread.id)}`"
                    :permission="footerPermission(thread.id)"
                  />
                  <span class="agent-footer-control-model-label">{{
                    footerSummary(thread.id)
                  }}</span>
                  <svg
                    class="agent-footer-chevron"
                    viewBox="0 0 24 24"
                    width="11"
                    height="11"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              </div>
              <div class="agent-reply-actions">
                <button
                  v-if="isThreadStreaming(thread.id)"
                  type="button"
                  class="btn btn-danger btn-xs"
                  @click="stopCurrentTurn(thread.id)"
                >
                  {{ t("agent.stopGenerating") }}
                </button>
                <button
                  v-else
                  type="button"
                  class="btn btn-xs"
                  @click="resolveThread(thread.id)"
                >
                  {{ t("agent.resolved") }}
                </button>
                <button
                  type="submit"
                  class="btn btn-primary btn-xs"
                  :disabled="
                    !(replyPromptsMap[thread.id] ?? '').trim() &&
                    (replyAttachmentsMap[thread.id] ?? []).length === 0
                  "
                >
                  {{ isThreadStreaming(thread.id) ? t("agent.steerBtn") : t("common.send") }}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="activeFooterPopover"
        ref="footerPopoverRef"
        class="agent-footer-popover agent-settings-popover"
        :class="{ 'is-up': activeFooterPopover.openUp }"
        :style="{
          left: `${activeFooterPopover.left}px`,
          top: `${activeFooterPopover.top}px`,
        }"
        role="dialog"
        :aria-label="t('agent.sessionSettingsAria')"
      >
        <template v-if="flatModels.length > 0">
          <div class="agent-footer-popover-head">{{ t("agent.modelHeading") }}</div>
          <div class="agent-settings-popover-models" role="menu">
            <button
              v-for="opt in flatModels"
              :key="opt.key"
              type="button"
              role="menuitemradio"
              class="agent-footer-popover-item"
              :class="{
                active: isPopoverModelActive(opt.providerId, opt.modelId),
                'is-unauthed': !opt.hasAuth,
              }"
              :aria-checked="isPopoverModelActive(opt.providerId, opt.modelId)"
              :title="`${opt.providerLabel} · ${opt.modelId}`"
              @click="onSelectPopoverModel(opt.providerId, opt.modelId)"
            >
              <svg
                class="agent-footer-popover-check"
                :style="{
                  visibility: isPopoverModelActive(opt.providerId, opt.modelId)
                    ? 'visible'
                    : 'hidden',
                }"
                viewBox="0 0 24 24"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12l5 5L20 7" />
              </svg>
              <span class="agent-footer-popover-title">{{ opt.modelName }}</span>
              <span class="agent-footer-popover-meta">
                {{ opt.providerLabel }}{{ opt.hasAuth ? "" : t("agent.missingAuthSuffix") }}
              </span>
            </button>
          </div>
          <div class="agent-settings-popover-divider" />
        </template>

        <template v-if="currentPopoverThinkingOptions.length > 0">
          <div class="agent-footer-popover-head">{{ t("agent.thinkingHeading") }}</div>
          <div class="agent-settings-popover-segmented" role="radiogroup" :aria-label="t('agent.thinkingHeading')">
            <button
              v-for="opt in currentPopoverThinkingOptions"
              :key="opt.value"
              type="button"
              role="radio"
              :class="{ active: currentPopoverThinking === opt.value }"
              :aria-checked="currentPopoverThinking === opt.value"
              :title="opt.desc"
              @click="onSelectPopoverThinking(opt.value)"
            >
              {{ opt.shortLabel }}
            </button>
          </div>
        </template>

        <div class="agent-footer-popover-head">{{ t("agent.permissionHeading") }}</div>
        <div class="agent-settings-popover-segmented" role="radiogroup" :aria-label="t('agent.permissionAria')">
          <button
            v-for="opt in PERMISSION_OPTIONS"
            :key="opt.value"
            type="button"
            role="radio"
            :class="{ active: currentPopoverPermission === opt.value }"
            :aria-checked="currentPopoverPermission === opt.value"
            @click="onSelectPopoverPermission(opt.value)"
          >
            <PermissionIcon :permission="opt.value" />
            <span>{{ opt.label }}</span>
          </button>
        </div>
        <div class="agent-settings-popover-desc">
          {{ permissionDesc(currentPopoverPermission) }}
        </div>
      </div>
    </Teleport>
  </aside>
</template>

<script setup lang="ts">
import { ArrowDown, Check, ChevronDown, ChevronRight, CircleAlert } from "lucide-vue-next";
import {
  computed,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance,
  type FunctionalComponent,
} from "vue";
import type {
  AgentCommentThreadDetail,
  AgentCommentThreadSummary,
  AgentDocumentSnapshotInput,
  AgentEditPermission,
  AgentEditProposal,
  AgentMessageAttachmentView,
  AgentSettingsSource,
  AgentSettingsView,
  AgentStreamEvent,
  AgentThinkingLevel,
  AgentTurnBlock,
  LocalPiConfigView,
  SelectionAnchor,
} from "../types/studio";
import {
  extractFilesFromDataTransfer,
  formatAttachmentSize,
  hasDraggedFiles,
  readComposerFiles,
  toAttachmentInputs,
  toAttachmentViews,
  type AgentComposerAttachment,
} from "../utils/agent-attachments";
import { renderAgentMarkdown } from "../utils/agent-markdown";
import {
  computeAnchoredCommentLayout,
  type AnchoredCommentLayoutItem,
} from "../utils/comment-layout";
import { agentProviderLabel, agentToolLabel, t } from "../i18n";
import { stepTypewriterLength } from "../utils/typewriter";

/** Distinct stroke icons per edit permission: propose = speech bubble, ask = shield-question, auto = bolt. */
const PERMISSION_ICON_PATHS: Record<AgentEditPermission, string[]> = {
  propose: ["M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
  ask: [
    "M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3z",
    "M10 9.5a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2V13",
    "M12 16h.01",
  ],
  auto: ["M13 3L5 14h6l-1 7 8-11h-6l1-7z"],
};

const PermissionIcon: FunctionalComponent<{ permission: AgentEditPermission }> = (
  iconProps,
) =>
  h(
    "svg",
    {
      viewBox: "0 0 24 24",
      width: 13,
      height: 13,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    (PERMISSION_ICON_PATHS[iconProps.permission] ?? PERMISSION_ICON_PATHS.propose).map(
      (d) => h("path", { d }),
    ),
  );
PermissionIcon.props = ["permission"];

type LiveTurnBlock =
  | {
      type: "thinking";
      id: string;
      targetText: string;
      displayedLen: number;
      collapsed: boolean;
    }
  | {
      type: "text";
      id: string;
      targetText: string;
      displayedLen: number;
    }
  | {
      type: "tool";
      id: string;
      toolCallId: string;
      name: string;
      label: string;
      argSummary: string;
      status: "running" | "done" | "error";
      resultSummary?: string;
      resultPreview?: string;
      durationMs?: number;
    };

interface PendingApprovalItem {
  requestId: string;
  toolCallId: string;
  kind?: "edit" | "bash" | "bibliography";
  toolName?: string;
  command?: string;
  cwd?: string;
  bibAction?: "upsert" | "remove";
  bibtex?: string;
  bibKeys?: string[];
  targetText: string;
  replacement: string;
  rationale: string;
}

type LiveHistoryItem =
  | {
      id: string;
      role: "assistant";
      blocks: LiveTurnBlock[];
    }
  | {
      id: string;
      role: "user";
      steerId: string;
      text: string;
      attachments?: AgentMessageAttachmentView[];
      timestamp: number;
    };

interface QueuedSteerItem {
  steerId: string;
  text: string;
  attachments?: AgentMessageAttachmentView[];
  timestamp: number;
}

const props = defineProps<{
  docKey: string;
  docTitle: string;
  docSummary?: string;
  docTags: string[];
  docBody: string;
  docRevision: number;
  docBibliography?: string;
  docPostId?: string | null;
  docLocalFilePath?: string | null;
  docSiteUrl?: string | null;
  settingsConfigured: boolean;
  defaultEditPermission: AgentEditPermission;
  anchorOffsets: Record<string, number>;
  pendingSelectionAnchor: SelectionAnchor | null;
  pendingSelectionTop: number | null;
  documentComposerOpen: boolean;
  selectedCommentId: string | null;
}>();

const emit = defineEmits<{
  "open-settings": [];
  "select-comment": [commentId: string | null];
  "clear-pending-selection": [];
  "clear-document-composer": [];
  "threads-updated": [threads: AgentCommentThreadSummary[]];
  "apply-proposal": [
    payload: {
      commentId: string;
      proposal: AgentEditProposal;
      resolveAfter?: boolean;
    },
  ];
  "scroll-to-anchor": [commentId: string];
  "update-default-permission": [permission: AgentEditPermission];
  toast: [message: string, kind?: "info" | "error"];
}>();

const threads = ref<AgentCommentThreadSummary[]>([]);
const detailsMap = ref<Record<string, AgentCommentThreadDetail>>({});
const replyPromptsMap = ref<Record<string, string>>({});
const panelErrorsMap = ref<Record<string, string>>({});
const isNearBottomMap = ref<Record<string, boolean>>({});
const scrollRefsById = new Map<string, HTMLElement>();

const newCommentPrompt = ref("");
const newCommentAttachments = ref<AgentComposerAttachment[]>([]);
const replyAttachmentsMap = ref<Record<string, AgentComposerAttachment[]>>({});
const dragOverComposer = ref(false);
const dragOverThreadMap = ref<Record<string, boolean>>({});
let composerDragDepth = 0;
const threadDragDepthMap = new Map<string, number>();
const composerError = ref("");
const composerEditPermission = ref<AgentEditPermission>(
  props.defaultEditPermission,
);
const agentSource = ref<AgentSettingsSource>("pi");
const localPi = ref<LocalPiConfigView | null>(null);
const appProvider = ref("");
const appProviderLabel = ref("");
const appModels = ref<string[]>([]);
const appModelThinkingLevels = ref<Record<string, AgentThinkingLevel[]>>({});
const appHasApiKey = ref(false);
const defaultThinkingLevel = ref<AgentThinkingLevel>("off");
const defaultModelProvider = ref("");
const defaultModelId = ref("");
const composerThinkingLevel = ref<AgentThinkingLevel>("off");
const composerModelProvider = ref("");
const composerModelId = ref("");

const PERMISSION_OPTIONS = computed<
  ReadonlyArray<{
    value: AgentEditPermission;
    label: string;
    desc: string;
  }>
>(() => [
  {
    value: "propose",
    label: t("agent.perm.propose.label"),
    desc: t("agent.perm.propose.desc"),
  },
  {
    value: "ask",
    label: t("agent.perm.ask.label"),
    desc: t("agent.perm.ask.desc"),
  },
  {
    value: "auto",
    label: t("agent.perm.auto.label"),
    desc: t("agent.perm.auto.desc"),
  },
]);

const THINKING_OPTIONS = computed<
  ReadonlyArray<{
    value: AgentThinkingLevel;
    label: string;
    shortLabel: string;
    desc: string;
  }>
>(() => [
  {
    value: "off",
    label: t("agent.think.off.label"),
    shortLabel: t("agent.think.off.short"),
    desc: t("agent.think.off.desc"),
  },
  {
    value: "minimal",
    label: t("agent.think.minimal.label"),
    shortLabel: t("agent.think.minimal.short"),
    desc: t("agent.think.minimal.desc"),
  },
  {
    value: "low",
    label: t("agent.think.low.label"),
    shortLabel: t("agent.think.low.short"),
    desc: t("agent.think.low.desc"),
  },
  {
    value: "medium",
    label: t("agent.think.medium.label"),
    shortLabel: t("agent.think.medium.short"),
    desc: t("agent.think.medium.desc"),
  },
  {
    value: "high",
    label: t("agent.think.high.label"),
    shortLabel: t("agent.think.high.short"),
    desc: t("agent.think.high.desc"),
  },
  {
    value: "xhigh",
    label: t("agent.think.xhigh.label"),
    shortLabel: t("agent.think.xhigh.short"),
    desc: t("agent.think.xhigh.desc"),
  },
]);

const THINKING_LEVEL_ORDER: ReadonlyArray<AgentThinkingLevel> = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

function clampThinkingToSupported(
  level: AgentThinkingLevel,
  supported: ReadonlyArray<AgentThinkingLevel>,
): AgentThinkingLevel {
  if (supported.length === 0) return level;
  if (supported.includes(level)) return level;
  const reqIdx = THINKING_LEVEL_ORDER.indexOf(level);
  if (reqIdx === -1) return supported[0] ?? "off";
  for (let i = reqIdx; i < THINKING_LEVEL_ORDER.length; i += 1) {
    const cand = THINKING_LEVEL_ORDER[i]!;
    if (supported.includes(cand)) return cand;
  }
  for (let i = reqIdx - 1; i >= 0; i -= 1) {
    const cand = THINKING_LEVEL_ORDER[i]!;
    if (supported.includes(cand)) return cand;
  }
  return supported[0] ?? "off";
}

function formatAgentError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "")
    .trim();
  return cleaned || t("agent.requestFailed");
}

function toThreadSummaryFromDetail(
  detail: AgentCommentThreadDetail,
  isStreaming = detail.isStreaming,
): AgentCommentThreadSummary {
  return {
    id: detail.id,
    docKey: detail.docKey,
    scopeType: detail.scopeType,
    status: detail.status,
    title: detail.title,
    anchor: detail.anchor,
    anchorStatus: detail.anchorStatus,
    editPermission: detail.editPermission,
    thinkingLevel: detail.thinkingLevel,
    modelSource: detail.modelSource,
    modelProvider: detail.modelProvider,
    modelId: detail.modelId,
    pendingProposalCount: detail.pendingProposalCount,
    isStreaming,
    usageStats: detail.usageStats,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

interface FooterPopoverState {
  targetId: "__composer__" | string;
  left: number;
  top: number;
  openUp: boolean;
}

interface FlatModelOption {
  key: string;
  providerId: string;
  providerLabel: string;
  modelId: string;
  modelName: string;
  reasoning: boolean;
  supportedThinkingLevels?: AgentThinkingLevel[];
  hasAuth: boolean;
  authSource: string;
}

interface ModelSelectionDisplay {
  providerId: string;
  providerLabel: string;
  modelId: string;
  modelName: string;
  supportedThinkingLevels?: AgentThinkingLevel[];
}
const activeFooterPopover = ref<FooterPopoverState | null>(null);
const footerPopoverRef = ref<HTMLElement | null>(null);

const creatingComment = ref(false);
const creatingCommentStreamActive = ref(false);
const activeCreatingCommentId = ref<string | null>(null);
const pendingClientRequestId = ref<string | null>(null);

const expandedProcessIds = ref<Record<string, boolean>>({});
const expandedThinkingIds = ref<Record<string, boolean>>({});
const expandedToolIds = ref<Record<string, boolean>>({});
const expandedProposalIds = ref<Record<string, boolean>>({});
const copiedMessageId = ref<string | null>(null);

const newCommentInputRef = ref<HTMLTextAreaElement | null>(null);

// Scoped by `${docKey}::${commentId}` so fast document switching never leaks streams
const liveBlocksMap = ref<Record<string, LiveTurnBlock[]>>({});
const liveHistoryMap = ref<Record<string, LiveHistoryItem[]>>({});
const queuedSteersMap = ref<Record<string, QueuedSteerItem[]>>({});
const streamingFlagsMap = ref<Record<string, boolean>>({});
const pendingApprovalsMap = ref<Record<string, PendingApprovalItem[]>>({});

// Anchored margin layout state
const DEFAULT_EXPANDED_HEIGHT = 280;
const DEFAULT_COMPOSER_HEIGHT = 148;
const measuredHeights = ref<Record<string, number>>({});
const slotElementById = new Map<string, HTMLElement>();
let slotResizeObserver: ResizeObserver | null = null;

function ensureSlotResizeObserver(): ResizeObserver | null {
  if (slotResizeObserver) return slotResizeObserver;
  if (typeof ResizeObserver === "undefined") return null;
  slotResizeObserver = new ResizeObserver((entries) => {
    let changed = false;
    const next = { ...measuredHeights.value };
    for (const entry of entries) {
      const target = entry.target as HTMLElement;
      const id = target.dataset.slotId;
      if (!id) continue;
      const h = Math.ceil(target.offsetHeight || entry.contentRect.height);
      if (h > 0 && next[id] !== h) {
        next[id] = h;
        changed = true;
      }
    }
    if (changed) {
      measuredHeights.value = next;
    }
  });
  return slotResizeObserver;
}

function setSlotRef(
  id: string,
  raw: Element | ComponentPublicInstance | null,
) {
  const el = raw instanceof HTMLElement ? raw : null;
  const prev = slotElementById.get(id);
  if (prev === el) return;
  const obs = ensureSlotResizeObserver();
  if (prev) {
    obs?.unobserve(prev);
    slotElementById.delete(id);
  }
  if (el) {
    el.dataset.slotId = id;
    slotElementById.set(id, el);
    obs?.observe(el);
    const h = Math.ceil(el.offsetHeight);
    if (h > 0 && measuredHeights.value[id] !== h) {
      measuredHeights.value = { ...measuredHeights.value, [id]: h };
    }
  }
}

function setMessagesScrollRef(
  commentId: string,
  raw: Element | ComponentPublicInstance | null,
) {
  if (raw instanceof HTMLElement) {
    scrollRefsById.set(commentId, raw);
  } else {
    scrollRefsById.delete(commentId);
  }
}

let unsubAgent: (() => void) | null = null;
let loadSeq = 0;
let rafId: number | null = null;
let liveSeq = 0;
let pendingEditedBody: { docKey: string; body: string } | null = null;

function currentDocBodyFor(docKey: string): string {
  if (pendingEditedBody && pendingEditedBody.docKey === docKey) {
    return pendingEditedBody.body;
  }
  return props.docBody;
}

function streamKey(docKey: string, commentId: string) {
  return `${docKey}::${commentId}`;
}

function commentIdFromStreamKey(docKey: string, key: string): string | null {
  const prefix = `${docKey}::`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : null;
}

function nextLiveId(prefix: string) {
  liveSeq += 1;
  return `${prefix}_${liveSeq}`;
}

const SETTLED_MD_CACHE_MAX = 128;
const settledMarkdownCache = new Map<string, string>();

function renderSettledMarkdown(markdown: string): string {
  const cached = settledMarkdownCache.get(markdown);
  if (cached !== undefined) return cached;
  const html = renderAgentMarkdown(markdown);
  if (settledMarkdownCache.size >= SETTLED_MD_CACHE_MAX) {
    const oldestKey = settledMarkdownCache.keys().next().value;
    if (oldestKey !== undefined) settledMarkdownCache.delete(oldestKey);
  }
  settledMarkdownCache.set(markdown, html);
  return html;
}

function clearStreamState(key: string) {
  if (key in streamingFlagsMap.value) {
    const { [key]: _removedFlag, ...restFlags } = streamingFlagsMap.value;
    streamingFlagsMap.value = restFlags;
  }
  if (key in liveBlocksMap.value) {
    const { [key]: _removedBlocks, ...restBlocks } = liveBlocksMap.value;
    liveBlocksMap.value = restBlocks;
  }
  if (key in liveHistoryMap.value) {
    const { [key]: _removedHistory, ...restHistory } = liveHistoryMap.value;
    liveHistoryMap.value = restHistory;
  }
  if (key in queuedSteersMap.value) {
    const { [key]: _removedSteers, ...restSteers } = queuedSteersMap.value;
    queuedSteersMap.value = restSteers;
  }
  if (key in pendingApprovalsMap.value) {
    const { [key]: _removedAppr, ...restAppr } = pendingApprovalsMap.value;
    pendingApprovalsMap.value = restAppr;
  }
}

const composerMode = computed<"selection" | "document" | null>(() => {
  if (props.pendingSelectionAnchor) return "selection";
  if (props.documentComposerOpen) return "document";
  return null;
});

const composerVisible = computed(() =>
  Boolean(composerMode.value && !creatingCommentStreamActive.value),
);

const openThreads = computed(() =>
  threads.value.filter((t) => t.status === "open"),
);

const layoutItems = computed<AnchoredCommentLayoutItem[]>(() => {
  const items: AnchoredCommentLayoutItem[] = [];
  if (composerVisible.value) {
    items.push({
      id: "__composer__",
      desiredTop:
        composerMode.value === "document"
          ? 0
          : Math.max(0, props.pendingSelectionTop ?? 0),
      height: measuredHeights.value["__composer__"] ?? DEFAULT_COMPOSER_HEIGHT,
      priority: true,
    });
  }
  for (const t of openThreads.value) {
    const desiredTop =
      t.scopeType === "document"
        ? 0
        : typeof props.anchorOffsets[t.id] === "number"
          ? Math.max(0, props.anchorOffsets[t.id]!)
          : t.id === activeCreatingCommentId.value &&
              typeof props.pendingSelectionTop === "number"
            ? Math.max(0, props.pendingSelectionTop)
            : 0;
    items.push({
      id: t.id,
      desiredTop,
      height: measuredHeights.value[t.id] ?? DEFAULT_EXPANDED_HEIGHT,
      priority: !composerVisible.value && props.selectedCommentId === t.id,
    });
  }
  return items;
});

const layoutResult = computed(() =>
  computeAnchoredCommentLayout(layoutItems.value, { minTop: 4, gap: 12 }),
);

function getDetail(commentId: string): AgentCommentThreadDetail | null {
  return detailsMap.value[commentId] ?? null;
}

function getThreadPermission(commentId: string): AgentEditPermission {
  const detail = detailsMap.value[commentId];
  if (detail?.editPermission) return detail.editPermission;
  const summary = threads.value.find((t) => t.id === commentId);
  if (summary?.editPermission) return summary.editPermission;
  return props.defaultEditPermission;
}

const flatModels = computed<FlatModelOption[]>(() => {
  if (agentSource.value === "app") {
    return appModels.value.map((id) => {
      const supported = appModelThinkingLevels.value[id];
      const normalizedSupported: AgentThinkingLevel[] | undefined =
        Array.isArray(supported) && supported.length > 0
          ? [...supported]
          : undefined;
      return {
        key: `${appProvider.value}::${id}`,
        providerId: appProvider.value,
        providerLabel: agentProviderLabel(appProvider.value, appProviderLabel.value),
        modelId: id,
        modelName: id,
        reasoning: normalizedSupported
          ? normalizedSupported.some((l) => l !== "off")
          : false,
        ...(normalizedSupported
          ? { supportedThinkingLevels: normalizedSupported }
          : {}),
        hasAuth: appHasApiKey.value,
        authSource: "app",
      };
    });
  }
  const providers = localPi.value?.providers ?? [];
  const ordered = [
    ...providers.filter((p) => p.hasAuth),
    ...providers.filter((p) => !p.hasAuth),
  ];
  const items: FlatModelOption[] = [];
  for (const p of ordered) {
    for (const m of p.models ?? []) {
      const supported: AgentThinkingLevel[] =
        Array.isArray(m.supportedThinkingLevels) &&
        m.supportedThinkingLevels.length > 0
          ? [...m.supportedThinkingLevels]
          : m.reasoning
            ? ["off", "minimal", "low", "medium", "high"]
            : ["off"];
      items.push({
        key: `${p.id}::${m.id}`,
        providerId: p.id,
        providerLabel: p.label || p.id,
        modelId: m.id,
        modelName: m.name || m.id,
        reasoning: Boolean(m.reasoning),
        supportedThinkingLevels: supported,
        hasAuth: Boolean(p.hasAuth),
        authSource: p.authSource,
      });
    }
  }
  return items;
});

function resolveDefaultModelSelection(): ModelSelectionDisplay {
  const list = flatModels.value;
  if (list.length === 0) {
    return {
      providerId: "",
      providerLabel:
        agentSource.value === "pi"
          ? t("agent.localPiLabel")
          : agentProviderLabel(appProvider.value, appProviderLabel.value),
      modelId: "",
      modelName: "",
    };
  }
  const defProv = defaultModelProvider.value.trim();
  const defMod = defaultModelId.value.trim();
  const piDefProv =
    agentSource.value === "pi" ? (localPi.value?.defaultProvider?.trim() ?? "") : "";
  const piDefMod =
    agentSource.value === "pi" ? (localPi.value?.defaultModel?.trim() ?? "") : "";

  const picked =
    (defProv &&
      defMod &&
      list.find((m) => m.providerId === defProv && m.modelId === defMod)) ||
    (defProv && list.find((m) => m.providerId === defProv)) ||
    (piDefProv &&
      piDefMod &&
      list.find((m) => m.providerId === piDefProv && m.modelId === piDefMod)) ||
    (piDefProv && list.find((m) => m.providerId === piDefProv)) ||
    list.find((m) => m.hasAuth) ||
    list[0]!;

  return {
    providerId: picked.providerId,
    providerLabel: picked.providerLabel,
    modelId: picked.modelId,
    modelName: picked.modelName,
    ...(picked.supportedThinkingLevels
      ? { supportedThinkingLevels: picked.supportedThinkingLevels }
      : {}),
  };
}

const composerModelSelection = computed<ModelSelectionDisplay>(() => {
  const reqProvider = composerModelProvider.value.trim();
  const reqModel = composerModelId.value.trim();
  if (reqProvider && reqModel) {
    const matched = flatModels.value.find(
      (item) => item.providerId === reqProvider && item.modelId === reqModel,
    );
    if (matched) return matched;
  }
  return resolveDefaultModelSelection();
});

function getThreadThinkingLevel(commentId: string): AgentThinkingLevel {
  const detail = detailsMap.value[commentId];
  if (detail?.thinkingLevel) return detail.thinkingLevel;
  const summary = threads.value.find((t) => t.id === commentId);
  if (summary?.thinkingLevel) return summary.thinkingLevel;
  return defaultThinkingLevel.value;
}

function getThreadModelSelection(commentId: string): ModelSelectionDisplay {
  const detail = detailsMap.value[commentId];
  const summary = threads.value.find((t) => t.id === commentId);
  const source = detail?.modelSource || summary?.modelSource || "";
  const reqProvider = (detail?.modelProvider || summary?.modelProvider || "").trim();
  const reqModel = (detail?.modelId || summary?.modelId || "").trim();
  // Mirrors the backend rule: a thread keeps its model only within the same vendor
  const sameVendor =
    source === agentSource.value &&
    (agentSource.value === "pi" || reqProvider === appProvider.value);
  if (sameVendor && reqProvider && reqModel) {
    const matched = flatModels.value.find(
      (item) => item.providerId === reqProvider && item.modelId === reqModel,
    );
    if (matched) return matched;
    const providerMeta = localPi.value?.providers.find(
      (p) => p.id === reqProvider,
    );
    return {
      providerId: reqProvider,
      providerLabel:
        agentSource.value === "app"
          ? agentProviderLabel(appProvider.value, appProviderLabel.value)
          : providerMeta?.label || reqProvider,
      modelId: reqModel,
      modelName: reqModel,
    };
  }
  return resolveDefaultModelSelection();
}

function isThreadStreaming(commentId: string): boolean {
  const k = streamKey(props.docKey, commentId);
  const detail = detailsMap.value[commentId];
  return Boolean(streamingFlagsMap.value[k] || detail?.isStreaming);
}

function getLiveBlocks(commentId: string): LiveTurnBlock[] {
  return liveBlocksMap.value[streamKey(props.docKey, commentId)] ?? [];
}

function getLiveHistory(commentId: string): LiveHistoryItem[] {
  return liveHistoryMap.value[streamKey(props.docKey, commentId)] ?? [];
}

function getQueuedSteers(commentId: string): QueuedSteerItem[] {
  return queuedSteersMap.value[streamKey(props.docKey, commentId)] ?? [];
}

function getPendingApprovals(commentId: string): PendingApprovalItem[] {
  return pendingApprovalsMap.value[streamKey(props.docKey, commentId)] ?? [];
}

function liveHasTextStarted(commentId: string): boolean {
  return getLiveBlocks(commentId).some(
    (b) => b.type === "text" && b.targetText.length > 0,
  );
}

function findProposalById(
  detail: AgentCommentThreadDetail,
  proposalId: string,
): AgentEditProposal | null {
  return detail.proposals.find((p) => p.id === proposalId) ?? null;
}

function getUnlinkedProposals(
  detail: AgentCommentThreadDetail,
): AgentEditProposal[] {
  const linked = new Set<string>();
  for (const msg of detail.messages) {
    for (const block of msg.blocks ?? []) {
      if (block.type === "proposal") linked.add(block.proposalId);
    }
  }
  return detail.proposals.filter((p) => !linked.has(p.id));
}

type ProcessBlock = Extract<AgentTurnBlock, { type: "thinking" | "tool" }>;
type TextBlock = Extract<AgentTurnBlock, { type: "text" }>;
type ProposalBlock = Extract<AgentTurnBlock, { type: "proposal" }>;
type LiveProcessBlock = Extract<LiveTurnBlock, { type: "thinking" | "tool" }>;
type LiveTextBlock = Extract<LiveTurnBlock, { type: "text" }>;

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

function partitionLiveBlocks(blocks: LiveTurnBlock[]) {
  const processBlocks: LiveProcessBlock[] = [];
  const textBlocks: LiveTextBlock[] = [];
  for (const b of blocks) {
    if (b.type === "thinking" || b.type === "tool") {
      processBlocks.push(b);
    } else if (b.type === "text") {
      textBlocks.push(b);
    }
  }
  return { processBlocks, textBlocks };
}

function formatProcessSummary(
  processBlocks: Array<{ type: "thinking" | "tool" }>,
): string {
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

function toggleLiveThinking(block: LiveTurnBlock) {
  if (block.type === "thinking") {
    block.collapsed = !block.collapsed;
  }
}

function isProposalSettled(status: AgentEditProposal["status"]) {
  return status === "accepted" || status === "rejected";
}

function isBlockTyping(block: LiveTurnBlock): boolean {
  if (block.type !== "thinking" && block.type !== "text") return false;
  return block.displayedLen < block.targetText.length;
}

function shouldShowTextCaret(commentId: string, blockIdx: number): boolean {
  if (!isThreadStreaming(commentId)) return false;
  const blocks = getLiveBlocks(commentId);
  const current = blocks[blockIdx];
  if (!current || current.type !== "text") return false;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]?.type === "text") {
      return i === blockIdx;
    }
  }
  return false;
}

function stepTypewriterFrame() {
  rafId = null;
  let hasMoreWork = false;
  const progressedCommentIds: string[] = [];

  for (const [key, blocks] of Object.entries(liveBlocksMap.value)) {
    let progressedThisStream = false;
    for (const block of blocks) {
      if (block.type !== "thinking" && block.type !== "text") continue;
      if (block.type === "thinking" && block.collapsed) {
        if (block.displayedLen < block.targetText.length) {
          block.displayedLen = block.targetText.length;
        }
        continue;
      }
      if (block.displayedLen < block.targetText.length) {
        if (progressedThisStream) {
          hasMoreWork = true;
          break;
        }
        block.displayedLen = stepTypewriterLength(
          block.displayedLen,
          block.targetText.length,
        );
        progressedThisStream = true;
        const cid = commentIdFromStreamKey(props.docKey, key);
        if (cid) progressedCommentIds.push(cid);
        if (block.displayedLen < block.targetText.length) {
          hasMoreWork = true;
          break;
        }
      }
    }
  }

  for (const cid of progressedCommentIds) {
    if (isThreadNearBottom(cid)) {
      const el = scrollRefsById.get(cid);
      if (el) el.scrollTop = el.scrollHeight;
    }
  }

  if (hasMoreWork) {
    rafId = requestAnimationFrame(stepTypewriterFrame);
  }
}

function ensureTypewriterRaf() {
  if (rafId === null) {
    rafId = requestAnimationFrame(stepTypewriterFrame);
  }
}

function isThreadNearBottom(commentId: string): boolean {
  return isNearBottomMap.value[commentId] ?? true;
}

function onMessagesScroll(commentId: string) {
  const el = scrollRefsById.get(commentId);
  if (!el) return;
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  isNearBottomMap.value[commentId] = distanceFromBottom <= 44;
}

function jumpToBottom(commentId: string) {
  isNearBottomMap.value[commentId] = true;
  const el = scrollRefsById.get(commentId);
  if (el) {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }
}

async function scrollMessagesToBottom(commentId: string, force = false) {
  await nextTick();
  if (!force && !isThreadNearBottom(commentId)) return;
  const el = scrollRefsById.get(commentId);
  if (el) {
    el.scrollTop = el.scrollHeight;
  }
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
    // Ignore clipboard write failures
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

function buildDocumentSnapshot(): AgentDocumentSnapshotInput {
  return {
    title: String(props.docTitle ?? ""),
    summary: String(props.docSummary ?? ""),
    tags: [...(props.docTags ?? [])],
    body: String(props.docBody ?? ""),
    docRevision: Number(props.docRevision ?? 0),
    bibliography: String(props.docBibliography ?? ""),
    postId: props.docPostId ?? null,
    localFilePath: props.docLocalFilePath ?? null,
    siteUrl: props.docSiteUrl ?? null,
  };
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

async function syncOpenDetails() {
  const key = props.docKey;
  if (!key) {
    detailsMap.value = {};
    return;
  }
  const openList = openThreads.value;
  const openIds = new Set(openList.map((t) => t.id));
  const pruned: Record<string, AgentCommentThreadDetail> = {};
  for (const [id, detail] of Object.entries(detailsMap.value)) {
    if (openIds.has(id)) {
      pruned[id] = detail;
    }
  }
  if (Object.keys(pruned).length !== Object.keys(detailsMap.value).length) {
    detailsMap.value = pruned;
  }

  const toFetch = openList.filter((t) => {
    if (isThreadStreaming(t.id)) return false;
    const cached = pruned[t.id];
    if (!cached) return true;
    return (
      cached.updatedAt !== t.updatedAt ||
      cached.pendingProposalCount !== t.pendingProposalCount ||
      cached.editPermission !== t.editPermission ||
      cached.thinkingLevel !== t.thinkingLevel ||
      (cached.modelSource ?? "") !== (t.modelSource ?? "") ||
      (cached.modelProvider ?? "") !== (t.modelProvider ?? "") ||
      (cached.modelId ?? "") !== (t.modelId ?? "") ||
      cached.anchorStatus !== t.anchorStatus ||
      (cached.anchor?.exact ?? "") !== (t.anchor?.exact ?? "")
    );
  });
  if (toFetch.length === 0) return;

  await Promise.all(
    toFetch.map(async (t) => {
      try {
        const detail = await window.studio.getAgentComment({
          docKey: key,
          localFilePath: props.docLocalFilePath ?? null,
          siteUrl: props.docSiteUrl ?? null,
          commentId: t.id,
          currentMarkdown: currentDocBodyFor(key),
        });
        if (key !== props.docKey || !detail || detail.status !== "open") return;
        detailsMap.value = { ...detailsMap.value, [t.id]: detail };
      } catch {
        // Ignore transient detail fetch failures
      }
    }),
  );
}

async function loadThreadDetail(commentId: string) {
  const key = props.docKey;
  if (!key || !commentId) return;
  try {
    const detail = await window.studio.getAgentComment({
      docKey: key,
      localFilePath: props.docLocalFilePath ?? null,
      siteUrl: props.docSiteUrl ?? null,
      commentId,
      currentMarkdown: currentDocBodyFor(key),
    });
    if (key !== props.docKey) return;
    if (detail && detail.status === "open") {
      detailsMap.value = { ...detailsMap.value, [commentId]: detail };
      isNearBottomMap.value[commentId] = true;
      await scrollMessagesToBottom(commentId, true);
    } else if (commentId in detailsMap.value) {
      const { [commentId]: _removed, ...rest } = detailsMap.value;
      detailsMap.value = rest;
    }
  } catch {
    // Ignore transient load error
  }
}

async function loadThreads() {
  const key = props.docKey;
  if (!key) {
    threads.value = [];
    detailsMap.value = {};
    emit("threads-updated", []);
    return;
  }
  const seq = ++loadSeq;
  try {
    const list = await window.studio.listAgentComments({
      docKey: key,
      localFilePath: props.docLocalFilePath ?? null,
      siteUrl: props.docSiteUrl ?? null,
      currentMarkdown: currentDocBodyFor(key),
    });
    if (seq !== loadSeq || key !== props.docKey) return;
    threads.value = list;
    emit("threads-updated", list);
    await syncOpenDetails();
  } catch {
    // Ignore transient list errors when unauthenticated
  }
}

function setComposerPermission(permission: AgentEditPermission) {
  composerEditPermission.value = permission;
  emit("update-default-permission", permission);
}

function permissionLabel(perm: AgentEditPermission): string {
  return (
    PERMISSION_OPTIONS.value.find((item) => item.value === perm)?.label ??
    t("agent.perm.propose.label")
  );
}

function thinkingShortLabel(level: AgentThinkingLevel): string {
  return (
    THINKING_OPTIONS.value.find((item) => item.value === level)?.shortLabel ??
    t("agent.think.off.short")
  );
}

function thinkingFullLabel(level: AgentThinkingLevel): string {
  return (
    THINKING_OPTIONS.value.find((item) => item.value === level)?.label ??
    t("agent.think.off.label")
  );
}

function modelShortLabel(selection: ModelSelectionDisplay): string {
  return selection.modelName || selection.modelId || t("agent.chooseModel");
}

function permissionDesc(perm: AgentEditPermission): string {
  return PERMISSION_OPTIONS.value.find((item) => item.value === perm)?.desc ?? "";
}

function footerPermission(targetId: string): AgentEditPermission {
  return targetId === "__composer__"
    ? composerEditPermission.value
    : getThreadPermission(targetId);
}

function footerThinking(targetId: string): AgentThinkingLevel {
  const raw =
    targetId === "__composer__"
      ? composerThinkingLevel.value
      : getThreadThinkingLevel(targetId);
  return clampThinkingToSupported(raw, getSupportedThinkingForTarget(targetId));
}

function footerModel(targetId: string): ModelSelectionDisplay {
  return targetId === "__composer__"
    ? composerModelSelection.value
    : getThreadModelSelection(targetId);
}

function getSupportedThinkingForTarget(targetId: string): AgentThinkingLevel[] {
  const model = footerModel(targetId);
  if (
    Array.isArray(model.supportedThinkingLevels) &&
    model.supportedThinkingLevels.length > 0
  ) {
    return model.supportedThinkingLevels;
  }
  return ["off", "minimal", "low", "medium", "high"];
}

/** Compact button text: "<model> · <thinking>" (thinking omitted when off). */
function footerSummary(targetId: string): string {
  const level = footerThinking(targetId);
  const thinking = level === "off" ? "" : thinkingShortLabel(level);
  if (flatModels.value.length === 0) {
    return thinking ? t("agent.footerThinking", { level: thinking }) : t("agent.footerSettings");
  }
  const model = modelShortLabel(footerModel(targetId));
  return thinking ? `${model} · ${thinking}` : model;
}

function footerSettingsTitle(targetId: string): string {
  const supported = getSupportedThinkingForTarget(targetId);
  const supportsThinking = supported.some((l) => l !== "off");
  const parts = [
    ...(supportsThinking
      ? [t("agent.footerTitleThinking", { level: thinkingFullLabel(footerThinking(targetId)) })]
      : []),
    t("agent.footerTitlePermission", { perm: permissionLabel(footerPermission(targetId)) }),
  ];
  const model = footerModel(targetId);
  if (flatModels.value.length > 0 && model.modelId) {
    parts.unshift(
      t("agent.footerTitleModel", {
        provider: model.providerLabel,
        model: model.modelName,
      }),
    );
  }
  return parts.join("\n");
}

function isFooterOpen(targetId: string): boolean {
  return activeFooterPopover.value?.targetId === targetId;
}

function isPopoverModelActive(providerId: string, modelId: string): boolean {
  const sel = currentPopoverModelSelection.value;
  return sel.providerId === providerId && sel.modelId === modelId;
}

const currentPopoverPermission = computed<AgentEditPermission>(() => {
  const pop = activeFooterPopover.value;
  return pop ? footerPermission(pop.targetId) : props.defaultEditPermission;
});

const currentPopoverThinking = computed<AgentThinkingLevel>(() => {
  const pop = activeFooterPopover.value;
  return pop ? footerThinking(pop.targetId) : defaultThinkingLevel.value;
});

const currentPopoverThinkingOptions = computed(() => {
  const pop = activeFooterPopover.value;
  if (!pop) return [];
  const supported = getSupportedThinkingForTarget(pop.targetId);
  if (supported.length <= 1 && supported[0] === "off") {
    return [];
  }
  return THINKING_OPTIONS.value.filter((opt) => supported.includes(opt.value));
});

const currentPopoverModelSelection = computed<ModelSelectionDisplay>(() => {
  const pop = activeFooterPopover.value;
  return pop ? footerModel(pop.targetId) : resolveDefaultModelSelection();
});

function toggleFooterPopover(targetId: "__composer__" | string, event: MouseEvent) {
  if (activeFooterPopover.value?.targetId === targetId) {
    activeFooterPopover.value = null;
    return;
  }
  const btn = event.currentTarget as HTMLElement | null;
  if (!btn) return;
  const rect = btn.getBoundingClientRect();
  const popWidth = 272;
  const modelRows = Math.min(flatModels.value.length, 8);
  const estHeight = 190 + (modelRows > 0 ? 40 + modelRows * 30 : 0);
  const openUp =
    rect.top > estHeight + 16 || window.innerHeight - rect.bottom < estHeight + 16;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 12));
  const top = openUp ? rect.top - 6 : rect.bottom + 6;
  activeFooterPopover.value = { targetId, left, top, openUp };
}

// Selections keep the combined panel open so several settings can be adjusted at once
function onSelectPopoverPermission(perm: AgentEditPermission) {
  const pop = activeFooterPopover.value;
  if (!pop) return;
  if (pop.targetId === "__composer__") {
    setComposerPermission(perm);
  } else {
    void updateThreadSettings(pop.targetId, { editPermission: perm });
  }
}

function onSelectPopoverThinking(level: AgentThinkingLevel) {
  const pop = activeFooterPopover.value;
  if (!pop) return;
  if (pop.targetId === "__composer__") {
    void setComposerThinkingLevel(level);
  } else {
    void updateThreadSettings(pop.targetId, { thinkingLevel: level });
  }
}

function onSelectPopoverModel(providerId: string, modelId: string) {
  const pop = activeFooterPopover.value;
  if (!pop) return;
  if (pop.targetId === "__composer__") {
    void setComposerModel(providerId, modelId);
  } else {
    void updateThreadSettings(pop.targetId, {
      modelProvider: providerId,
      modelId,
    });
  }
}

function applySettingsView(view: AgentSettingsView) {
  agentSource.value = view.source ?? "pi";
  localPi.value = view.localPi ?? null;
  appProvider.value = view.provider;
  appProviderLabel.value =
    view.presets?.find((p) => p.id === view.provider)?.label ?? view.provider;
  appModels.value = view.models?.length ? [...view.models] : [view.model];
  appModelThinkingLevels.value = view.modelThinkingLevels
    ? { ...view.modelThinkingLevels }
    : {};
  appHasApiKey.value = view.hasApiKey;
  defaultThinkingLevel.value = view.thinkingLevel ?? "off";
  defaultModelProvider.value =
    view.source === "pi" ? (view.piProvider ?? "") : view.provider;
  defaultModelId.value =
    view.source === "pi" ? (view.piModel ?? "") : view.model;
  const defSel = resolveDefaultModelSelection();
  if (!composerMode.value) {
    composerThinkingLevel.value = defaultThinkingLevel.value;
    composerModelProvider.value = defSel.providerId;
    composerModelId.value = defSel.modelId;
  } else if (!composerModelProvider.value || !composerModelId.value) {
    composerThinkingLevel.value = defaultThinkingLevel.value;
    composerModelProvider.value = defSel.providerId;
    composerModelId.value = defSel.modelId;
  }
}

async function syncSettingsFromBackend() {
  if (typeof window.studio?.getAgentSettings !== "function") return;
  try {
    const view = await window.studio.getAgentSettings();
    applySettingsView(view);
  } catch {
    // Ignore transient settings read failure
  }
}

async function setComposerThinkingLevel(level: AgentThinkingLevel) {
  const prev = composerThinkingLevel.value;
  const prevDefault = defaultThinkingLevel.value;
  composerThinkingLevel.value = level;
  defaultThinkingLevel.value = level;
  if (typeof window.studio?.saveAgentSettings !== "function") return;
  try {
    const saved = await window.studio.saveAgentSettings({
      thinkingLevel: level,
    });
    applySettingsView(saved);
    composerThinkingLevel.value = saved.thinkingLevel ?? level;
  } catch {
    composerThinkingLevel.value = prev;
    defaultThinkingLevel.value = prevDefault;
  }
}

async function setComposerModel(providerId: string, modelId: string) {
  const prevProvider = composerModelProvider.value;
  const prevModel = composerModelId.value;
  const prevDefProvider = defaultModelProvider.value;
  const prevDefModel = defaultModelId.value;
  composerModelProvider.value = providerId;
  composerModelId.value = modelId;
  defaultModelProvider.value = providerId;
  defaultModelId.value = modelId;
  if (typeof window.studio?.saveAgentSettings !== "function") return;
  try {
    const saved = await window.studio.saveAgentSettings(
      agentSource.value === "pi"
        ? { piProvider: providerId, piModel: modelId }
        : { model: modelId },
    );
    applySettingsView(saved);
    composerModelProvider.value = providerId;
    composerModelId.value = modelId;
  } catch {
    composerModelProvider.value = prevProvider;
    composerModelId.value = prevModel;
    defaultModelProvider.value = prevDefProvider;
    defaultModelId.value = prevDefModel;
  }
}

function onGlobalPopoverPointerDown(event: PointerEvent) {
  if (!activeFooterPopover.value) return;
  const target = event.target;
  if (target instanceof Node && footerPopoverRef.value?.contains(target)) {
    return;
  }
  if (target instanceof Element && target.closest(".agent-footer-control-btn")) {
    return;
  }
  activeFooterPopover.value = null;
}

function onGlobalPopoverKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && activeFooterPopover.value) {
    activeFooterPopover.value = null;
  }
}

function onGlobalPopoverScroll(event: Event) {
  if (!activeFooterPopover.value) return;
  const target = event.target;
  if (target instanceof Node && footerPopoverRef.value?.contains(target)) {
    return;
  }
  activeFooterPopover.value = null;
}

async function updateThreadSettings(
  commentId: string,
  patch: {
    editPermission?: AgentEditPermission;
    thinkingLevel?: AgentThinkingLevel;
    modelProvider?: string;
    modelId?: string;
  },
) {
  const docKeyAtCall = props.docKey;
  if (!docKeyAtCall) return;

  threads.value = threads.value.map((t) =>
    t.id === commentId ? { ...t, ...patch } : t,
  );
  const existingDetail = detailsMap.value[commentId];
  if (existingDetail) {
    detailsMap.value = {
      ...detailsMap.value,
      [commentId]: { ...existingDetail, ...patch },
    };
  }
  if (patch.editPermission !== undefined) {
    emit("update-default-permission", patch.editPermission);
  }
  if (patch.thinkingLevel !== undefined) {
    defaultThinkingLevel.value = patch.thinkingLevel;
  }
  if (patch.modelProvider !== undefined && patch.modelId !== undefined) {
    defaultModelProvider.value = patch.modelProvider;
    defaultModelId.value = patch.modelId;
  }

  try {
    const updated = await window.studio.updateAgentCommentPermission({
      docKey: docKeyAtCall,
      localFilePath: props.docLocalFilePath ?? null,
      siteUrl: props.docSiteUrl ?? null,
      commentId,
      ...patch,
    });
    if (docKeyAtCall !== props.docKey) return;
    if (updated) {
      threads.value = threads.value.map((t) =>
        t.id === commentId ? { ...t, ...updated } : t,
      );
      const latestDetail = detailsMap.value[commentId];
      if (latestDetail) {
        detailsMap.value = {
          ...detailsMap.value,
          [commentId]: {
            ...latestDetail,
            editPermission: updated.editPermission,
            thinkingLevel: updated.thinkingLevel,
            modelSource: updated.modelSource,
            modelProvider: updated.modelProvider,
            modelId: updated.modelId,
          },
        };
      }
      emit("threads-updated", threads.value);
    }
  } catch (err) {
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [commentId]: formatAgentError(err),
    };
    await loadThreads();
  }
}

function resolveAttachmentLocalPath(file: File): string {
  return window.studio?.getPathForFile?.(file) ?? "";
}

function fileExtLabel(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(String(name ?? "").trim());
  const ext = m?.[1]?.toUpperCase() ?? "FILE";
  return ext.slice(0, 5);
}

async function addComposerAttachments(files: File[]) {
  const res = await readComposerFiles(
    files,
    newCommentAttachments.value,
    resolveAttachmentLocalPath,
  );
  if (res.added.length > 0) {
    newCommentAttachments.value = [...newCommentAttachments.value, ...res.added];
  }
  if (res.error) {
    composerError.value = res.error;
  }
}

async function addReplyAttachments(commentId: string, files: File[]) {
  const existing = replyAttachmentsMap.value[commentId] ?? [];
  const res = await readComposerFiles(
    files,
    existing,
    resolveAttachmentLocalPath,
  );
  if (res.added.length > 0) {
    replyAttachmentsMap.value = {
      ...replyAttachmentsMap.value,
      [commentId]: [...existing, ...res.added],
    };
  }
  if (res.error) {
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [commentId]: res.error,
    };
  }
}

function removeNewCommentAttachment(attId: string) {
  newCommentAttachments.value = newCommentAttachments.value.filter(
    (a) => a.id !== attId,
  );
}

function removeReplyAttachment(commentId: string, attId: string) {
  const remaining = (replyAttachmentsMap.value[commentId] ?? []).filter(
    (a) => a.id !== attId,
  );
  if (remaining.length > 0) {
    replyAttachmentsMap.value = {
      ...replyAttachmentsMap.value,
      [commentId]: remaining,
    };
  } else if (commentId in replyAttachmentsMap.value) {
    const { [commentId]: _removed, ...rest } = replyAttachmentsMap.value;
    replyAttachmentsMap.value = rest;
  }
}

function onNewCommentPaste(event: ClipboardEvent) {
  const files = extractFilesFromDataTransfer(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  void addComposerAttachments(files);
}

function onReplyPaste(commentId: string, event: ClipboardEvent) {
  const files = extractFilesFromDataTransfer(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  void addReplyAttachments(commentId, files);
}

function onComposerDragEnter(event: DragEvent) {
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  composerDragDepth += 1;
  dragOverComposer.value = true;
}

function onComposerDragOver(event: DragEvent) {
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  dragOverComposer.value = true;
}

function onComposerDragLeave() {
  composerDragDepth = Math.max(0, composerDragDepth - 1);
  if (composerDragDepth === 0) {
    dragOverComposer.value = false;
  }
}

function onComposerDrop(event: DragEvent) {
  composerDragDepth = 0;
  dragOverComposer.value = false;
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  const files = extractFilesFromDataTransfer(event.dataTransfer);
  if (files.length > 0) {
    void addComposerAttachments(files);
  }
}

function onThreadDragEnter(commentId: string, event: DragEvent) {
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  threadDragDepthMap.set(
    commentId,
    (threadDragDepthMap.get(commentId) ?? 0) + 1,
  );
  dragOverThreadMap.value = { ...dragOverThreadMap.value, [commentId]: true };
}

function onThreadDragOver(commentId: string, event: DragEvent) {
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  if (!dragOverThreadMap.value[commentId]) {
    dragOverThreadMap.value = { ...dragOverThreadMap.value, [commentId]: true };
  }
}

function onThreadDragLeave(commentId: string) {
  const nextDepth = Math.max(0, (threadDragDepthMap.get(commentId) ?? 0) - 1);
  if (nextDepth === 0) {
    threadDragDepthMap.delete(commentId);
    if (commentId in dragOverThreadMap.value) {
      const { [commentId]: _removed, ...rest } = dragOverThreadMap.value;
      dragOverThreadMap.value = rest;
    }
  } else {
    threadDragDepthMap.set(commentId, nextDepth);
  }
}

function onThreadDrop(commentId: string, event: DragEvent) {
  threadDragDepthMap.delete(commentId);
  if (commentId in dragOverThreadMap.value) {
    const { [commentId]: _removed, ...rest } = dragOverThreadMap.value;
    dragOverThreadMap.value = rest;
  }
  if (!hasDraggedFiles(event.dataTransfer)) return;
  event.preventDefault();
  const files = extractFilesFromDataTransfer(event.dataTransfer);
  if (files.length > 0) {
    void addReplyAttachments(commentId, files);
  }
}

function cancelComposer() {
  newCommentPrompt.value = "";
  newCommentAttachments.value = [];
  composerDragDepth = 0;
  dragOverComposer.value = false;
  composerError.value = "";
  emit("clear-document-composer");
  emit("clear-pending-selection");
}

function clonePlainAnchor(anchor: SelectionAnchor | null) {
  if (!anchor) return null;
  return {
    exact: String(anchor.exact ?? ""),
    prefix: String(anchor.prefix ?? ""),
    suffix: String(anchor.suffix ?? ""),
    headingPath: [...(anchor.headingPath ?? [])],
    approxCharOffset: Number(anchor.approxCharOffset ?? 0),
    ...(typeof anchor.blockBefore === "string"
      ? { blockBefore: anchor.blockBefore }
      : {}),
    ...(typeof anchor.blockAfter === "string"
      ? { blockAfter: anchor.blockAfter }
      : {}),
    ...(typeof anchor.docRatio === "number" && Number.isFinite(anchor.docRatio)
      ? { docRatio: anchor.docRatio }
      : {}),
  };
}

function isPlainEnterSubmit(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}

async function submitNewComment() {
  const prompt = newCommentPrompt.value.trim();
  const pendingAtts = newCommentAttachments.value;
  const mode = composerMode.value;
  if ((!prompt && pendingAtts.length === 0) || !mode || creatingComment.value) {
    return;
  }

  if (!props.settingsConfigured) {
    emit("open-settings");
    return;
  }

  creatingComment.value = true;
  composerError.value = "";
  const docKeyAtSubmit = props.docKey;
  const anchorCopy =
    mode === "selection" ? clonePlainAnchor(props.pendingSelectionAnchor) : null;
  const selectedPerm = composerEditPermission.value;
  const selectedThinking = footerThinking("__composer__");
  const selectedModel =
    composerModelSelection.value;
  const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  pendingClientRequestId.value = reqId;
  let createdCommentId: string | null = null;

  try {
    const detail = await window.studio.createAgentComment({
      docKey: docKeyAtSubmit,
      scopeType: mode,
      anchor: anchorCopy,
      editPermission: selectedPerm,
      thinkingLevel: selectedThinking,
      ...(selectedModel?.providerId && selectedModel?.modelId
        ? {
            modelProvider: selectedModel.providerId,
            modelId: selectedModel.modelId,
          }
        : {}),
      prompt,
      ...(pendingAtts.length > 0
        ? { attachments: toAttachmentInputs(pendingAtts) }
        : {}),
      clientRequestId: reqId,
      document: buildDocumentSnapshot(),
    });
    createdCommentId = detail.id;
    if (docKeyAtSubmit !== props.docKey) return;
    activeCreatingCommentId.value = null;
    creatingCommentStreamActive.value = false;
    newCommentPrompt.value = "";
    newCommentAttachments.value = [];
    composerError.value = "";
    composerDragDepth = 0;
    dragOverComposer.value = false;
    clearStreamState(streamKey(docKeyAtSubmit, detail.id));
    const summary = toThreadSummaryFromDetail(detail, false);
    if (threads.value.some((t) => t.id === detail.id)) {
      threads.value = threads.value.map((t) =>
        t.id === detail.id ? summary : t,
      );
    } else {
      threads.value = [summary, ...threads.value];
    }
    emit("threads-updated", threads.value);
    emit("clear-document-composer");
    emit("clear-pending-selection");
    detailsMap.value = {
      ...detailsMap.value,
      [detail.id]: { ...detail, isStreaming: false },
    };
    emit("select-comment", detail.id);
    await loadThreads();
    await scrollMessagesToBottom(detail.id, true);
  } catch (err) {
    const message = formatAgentError(err);
    const failedId = activeCreatingCommentId.value || createdCommentId;
    activeCreatingCommentId.value = null;
    creatingCommentStreamActive.value = false;
    if (failedId) {
      clearStreamState(streamKey(docKeyAtSubmit, failedId));
      if (failedId in detailsMap.value) {
        const { [failedId]: _removed, ...rest } = detailsMap.value;
        detailsMap.value = rest;
      }
      if (failedId in panelErrorsMap.value) {
        const { [failedId]: _removedErr, ...restErrs } = panelErrorsMap.value;
        panelErrorsMap.value = restErrs;
      }
      if (threads.value.some((t) => t.id === failedId)) {
        threads.value = threads.value.filter((t) => t.id !== failedId);
        emit("threads-updated", threads.value);
      }
      if (props.selectedCommentId === failedId) {
        emit("select-comment", null);
      }
    }
    if (docKeyAtSubmit === props.docKey) {
      if (composerMode.value) {
        composerError.value = message;
        void nextTick().then(() => newCommentInputRef.value?.focus());
      } else {
        emit("toast", message, "error");
      }
    }
  } finally {
    if (pendingClientRequestId.value === reqId) {
      pendingClientRequestId.value = null;
    }
    creatingComment.value = false;
  }
}

async function executeNormalReply(
  docKeyAtSubmit: string,
  commentId: string,
  prompt: string,
  pendingAtts: AgentComposerAttachment[],
) {
  const existing = detailsMap.value[commentId];
  if (existing) {
    detailsMap.value = {
      ...detailsMap.value,
      [commentId]: {
        ...existing,
        messages: [
          ...existing.messages,
          {
            id: `pending_u_${Date.now()}`,
            role: "user",
            text: prompt,
            ...(pendingAtts.length > 0
              ? { attachments: toAttachmentViews(pendingAtts) }
              : {}),
            timestamp: Date.now(),
          },
        ],
      },
    };
  }
  await scrollMessagesToBottom(commentId, true);

  try {
    const updated = await window.studio.replyAgentComment({
      docKey: docKeyAtSubmit,
      commentId,
      prompt,
      ...(pendingAtts.length > 0
        ? { attachments: toAttachmentInputs(pendingAtts) }
        : {}),
      document: buildDocumentSnapshot(),
    });
    if (docKeyAtSubmit !== props.docKey) return;
    clearStreamState(streamKey(docKeyAtSubmit, commentId));
    detailsMap.value = {
      ...detailsMap.value,
      [commentId]: { ...updated, isStreaming: false },
    };
    await loadThreads();
    await scrollMessagesToBottom(commentId);
  } catch (err) {
    clearStreamState(streamKey(docKeyAtSubmit, commentId));
    const currentDetail = detailsMap.value[commentId];
    if (currentDetail?.isStreaming) {
      detailsMap.value = {
        ...detailsMap.value,
        [commentId]: { ...currentDetail, isStreaming: false },
      };
    }
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [commentId]: formatAgentError(err),
    };
    if (prompt && !(replyPromptsMap.value[commentId] ?? "")) {
      replyPromptsMap.value = { ...replyPromptsMap.value, [commentId]: prompt };
    }
    if (
      pendingAtts.length > 0 &&
      (replyAttachmentsMap.value[commentId] ?? []).length === 0
    ) {
      replyAttachmentsMap.value = {
        ...replyAttachmentsMap.value,
        [commentId]: pendingAtts,
      };
    }
    if (docKeyAtSubmit === props.docKey) {
      await loadThreadDetail(commentId);
    }
  }
}

async function submitReply(commentId: string) {
  const prompt = (replyPromptsMap.value[commentId] ?? "").trim();
  const pendingAtts = replyAttachmentsMap.value[commentId] ?? [];
  if (!prompt && pendingAtts.length === 0) return;

  if (!props.settingsConfigured) {
    emit("open-settings");
    return;
  }

  if (commentId in panelErrorsMap.value) {
    const { [commentId]: _cleared, ...restErrs } = panelErrorsMap.value;
    panelErrorsMap.value = restErrs;
  }
  const docKeyAtSubmit = props.docKey;
  const wasStreaming = isThreadStreaming(commentId);
  replyPromptsMap.value = { ...replyPromptsMap.value, [commentId]: "" };
  if (commentId in replyAttachmentsMap.value) {
    const { [commentId]: _removedAtts, ...restAtts } = replyAttachmentsMap.value;
    replyAttachmentsMap.value = restAtts;
  }
  isNearBottomMap.value[commentId] = true;

  if (wasStreaming) {
    try {
      const res = await window.studio.steerAgentComment({
        docKey: docKeyAtSubmit,
        commentId,
        prompt,
        ...(pendingAtts.length > 0
          ? { attachments: toAttachmentInputs(pendingAtts) }
          : {}),
        document: buildDocumentSnapshot(),
      });
      if (docKeyAtSubmit !== props.docKey) return;
      if (res.ok) {
        await scrollMessagesToBottom(commentId, true);
        return;
      }
      await executeNormalReply(docKeyAtSubmit, commentId, prompt, pendingAtts);
    } catch (err) {
      panelErrorsMap.value = {
        ...panelErrorsMap.value,
        [commentId]: formatAgentError(err),
      };
      if (prompt && !(replyPromptsMap.value[commentId] ?? "")) {
        replyPromptsMap.value = { ...replyPromptsMap.value, [commentId]: prompt };
      }
      if (
        pendingAtts.length > 0 &&
        (replyAttachmentsMap.value[commentId] ?? []).length === 0
      ) {
        replyAttachmentsMap.value = {
          ...replyAttachmentsMap.value,
          [commentId]: pendingAtts,
        };
      }
    }
    return;
  }

  await executeNormalReply(docKeyAtSubmit, commentId, prompt, pendingAtts);
}

async function stopCurrentTurn(commentId: string) {
  const res = await window.studio
    .abortAgentTurn({ commentId })
    .catch(() => ({ ok: false }));
  if (!res?.ok) {
    clearStreamState(streamKey(props.docKey, commentId));
    const existing = detailsMap.value[commentId];
    if (existing?.isStreaming) {
      detailsMap.value = {
        ...detailsMap.value,
        [commentId]: { ...existing, isStreaming: false },
      };
    }
    await loadThreadDetail(commentId);
  }
}

async function respondApproval(
  requestId: string,
  approved: boolean,
  alwaysAllow: boolean,
) {
  if (typeof window.studio?.respondAgentEditApproval !== "function") return;
  await window.studio
    .respondAgentEditApproval({ requestId, approved, alwaysAllow })
    .catch(() => {});
}

async function resolveThread(commentId: string) {
  try {
    await window.studio.resolveAgentComment({
      docKey: props.docKey,
      localFilePath: props.docLocalFilePath ?? null,
      siteUrl: props.docSiteUrl ?? null,
      commentId,
      resolved: true,
      document: buildDocumentSnapshot(),
    });
    if (commentId in detailsMap.value) {
      const { [commentId]: _removed, ...rest } = detailsMap.value;
      detailsMap.value = rest;
    }
    if (props.selectedCommentId === commentId) {
      emit("select-comment", null);
    }
    await loadThreads();
  } catch (err) {
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [commentId]: formatAgentError(err),
    };
  }
}

async function rejectProposal(commentId: string, proposalId: string) {
  try {
    await window.studio.updateAgentProposalStatus({
      docKey: props.docKey,
      localFilePath: props.docLocalFilePath ?? null,
      siteUrl: props.docSiteUrl ?? null,
      commentId,
      proposalId,
      status: "rejected",
    });
    await loadThreadDetail(commentId);
    await loadThreads();
  } catch (err) {
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [commentId]: formatAgentError(err),
    };
  }
}

function onNewCommentKeydown(event: KeyboardEvent) {
  if (isPlainEnterSubmit(event)) {
    event.preventDefault();
    void submitNewComment();
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelComposer();
  }
}

function onReplyInput(commentId: string, event: Event) {
  const target = event.target;
  const val = target instanceof HTMLTextAreaElement ? target.value : "";
  replyPromptsMap.value = { ...replyPromptsMap.value, [commentId]: val };
}

function onReplyKeydown(commentId: string, event: KeyboardEvent) {
  if (isPlainEnterSubmit(event)) {
    event.preventDefault();
    void submitReply(commentId);
  }
}

function ensureLiveBlocks(key: string): LiveTurnBlock[] {
  if (!liveBlocksMap.value[key]) {
    liveBlocksMap.value = { ...liveBlocksMap.value, [key]: [] };
  }
  return liveBlocksMap.value[key]!;
}

function handleAgentEvent(event: AgentStreamEvent) {
  if (event.type === "settings_changed") {
    applySettingsView(event.settings);
    return;
  }
  if (event.docKey !== props.docKey) return;

  if (event.type === "comments_changed") {
    void nextTick().then(() => loadThreads());
    return;
  }

  if (event.type === "comment_created") {
    if (
      event.clientRequestId &&
      event.clientRequestId === pendingClientRequestId.value
    ) {
      pendingClientRequestId.value = null;
      activeCreatingCommentId.value = event.commentId;
      creatingCommentStreamActive.value = true;
      if (!threads.value.some((t) => t.id === event.commentId)) {
        threads.value = [
          toThreadSummaryFromDetail(event.thread, true),
          ...threads.value,
        ];
        emit("threads-updated", threads.value);
      }
      detailsMap.value = {
        ...detailsMap.value,
        [event.commentId]: event.thread,
      };
      emit("select-comment", event.commentId);
      const key = streamKey(event.docKey, event.commentId);
      streamingFlagsMap.value = { ...streamingFlagsMap.value, [key]: true };
      liveBlocksMap.value = { ...liveBlocksMap.value, [key]: [] };
      liveHistoryMap.value = { ...liveHistoryMap.value, [key]: [] };
      isNearBottomMap.value[event.commentId] = true;
      void scrollMessagesToBottom(event.commentId, true);
    }
    return;
  }

  if (event.type === "document_edited") {
    pendingEditedBody = {
      docKey: event.docKey,
      body: event.nextBody,
    };
    return;
  }

  const key = streamKey(event.docKey, event.commentId);

  if (event.type === "turn_start") {
    streamingFlagsMap.value = { ...streamingFlagsMap.value, [key]: true };
    liveBlocksMap.value = { ...liveBlocksMap.value, [key]: [] };
    liveHistoryMap.value = { ...liveHistoryMap.value, [key]: [] };
    void scrollMessagesToBottom(event.commentId);
    return;
  }

  if (event.type === "steer_queued") {
    const existing = queuedSteersMap.value[key] ?? [];
    if (!existing.some((item) => item.steerId === event.steerId)) {
      queuedSteersMap.value = {
        ...queuedSteersMap.value,
        [key]: [
          ...existing,
          {
            steerId: event.steerId,
            text: event.text,
            ...(event.attachments ? { attachments: event.attachments } : {}),
            timestamp: event.timestamp,
          },
        ],
      };
      void scrollMessagesToBottom(event.commentId, true);
    }
    return;
  }

  if (event.type === "steer_injected") {
    const existingQueued = queuedSteersMap.value[key] ?? [];
    const remaining = existingQueued.filter(
      (item) => item.steerId !== event.steerId,
    );
    if (remaining.length > 0) {
      queuedSteersMap.value = { ...queuedSteersMap.value, [key]: remaining };
    } else if (key in queuedSteersMap.value) {
      const { [key]: _removedSteer, ...restSteers } = queuedSteersMap.value;
      queuedSteersMap.value = restSteers;
    }

    const prevBlocks = liveBlocksMap.value[key] ?? [];
    const nextHistory = [...(liveHistoryMap.value[key] ?? [])];
    if (prevBlocks.length > 0) {
      for (const b of prevBlocks) {
        if (b.type === "thinking" || b.type === "text") {
          b.displayedLen = b.targetText.length;
        }
      }
      nextHistory.push({
        id: nextLiveId("live_a"),
        role: "assistant",
        blocks: prevBlocks,
      });
      liveBlocksMap.value = { ...liveBlocksMap.value, [key]: [] };
    }
    nextHistory.push({
      id: nextLiveId("live_u"),
      role: "user",
      steerId: event.steerId,
      text: event.text,
      ...(event.attachments ? { attachments: event.attachments } : {}),
      timestamp: event.timestamp,
    });
    liveHistoryMap.value = { ...liveHistoryMap.value, [key]: nextHistory };
    void scrollMessagesToBottom(event.commentId);
    return;
  }

  if (event.type === "thinking_delta") {
    const blocks = ensureLiveBlocks(key);
    const last = blocks[blocks.length - 1];
    if (last && last.type === "thinking") {
      last.targetText += event.delta;
    } else {
      blocks.push({
        type: "thinking",
        id: nextLiveId("live_th"),
        targetText: event.delta,
        displayedLen: 0,
        collapsed: true,
      });
    }
    ensureTypewriterRaf();
    return;
  }

  if (event.type === "text_delta") {
    const blocks = ensureLiveBlocks(key);
    const last = blocks[blocks.length - 1];
    if (last && last.type === "text") {
      last.targetText += event.delta;
    } else {
      blocks.push({
        type: "text",
        id: nextLiveId("live_tx"),
        targetText: event.delta,
        displayedLen: 0,
      });
    }
    ensureTypewriterRaf();
    return;
  }

  if (event.type === "tool_start") {
    const blocks = ensureLiveBlocks(key);
    blocks.push({
      type: "tool",
      id: nextLiveId("live_tl"),
      toolCallId: event.toolCallId,
      name: event.toolName,
      label: event.label,
      argSummary: event.argSummary ?? "",
      status: "running",
    });
    void scrollMessagesToBottom(event.commentId);
    return;
  }

  if (event.type === "tool_end") {
    const blocks = ensureLiveBlocks(key);
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const b = blocks[i];
      if (b && b.type === "tool" && b.toolCallId === event.toolCallId) {
        b.status = event.isError ? "error" : "done";
        b.durationMs = event.durationMs;
        b.resultSummary = event.resultSummary;
        b.resultPreview = event.resultPreview;
        break;
      }
    }
    return;
  }

  if (event.type === "proposal_created") {
    return;
  }

  if (event.type === "edit_approval_request") {
    const existing = pendingApprovalsMap.value[key] ?? [];
    if (!existing.some((item) => item.requestId === event.requestId)) {
      pendingApprovalsMap.value = {
        ...pendingApprovalsMap.value,
        [key]: [
          ...existing,
          {
            requestId: event.requestId,
            toolCallId: event.toolCallId,
            kind: event.kind,
            toolName: event.toolName,
            command: event.command,
            cwd: event.cwd,
            bibAction: event.bibAction,
            bibtex: event.bibtex,
            bibKeys: event.bibKeys,
            targetText: event.targetText,
            replacement: event.replacement,
            rationale: event.rationale,
          },
        ],
      };
      void scrollMessagesToBottom(event.commentId, true);
    }
    return;
  }

  if (event.type === "edit_approval_resolved") {
    const existing = pendingApprovalsMap.value[key] ?? [];
    const next = existing.filter((item) => item.requestId !== event.requestId);
    if (next.length > 0) {
      pendingApprovalsMap.value = { ...pendingApprovalsMap.value, [key]: next };
    } else if (key in pendingApprovalsMap.value) {
      const { [key]: _removed, ...rest } = pendingApprovalsMap.value;
      pendingApprovalsMap.value = rest;
    }
    return;
  }

  if (event.type === "turn_end") {
    clearStreamState(key);
    if (event.thread) {
      const settledSummary = toThreadSummaryFromDetail(event.thread, false);
      if (threads.value.some((t) => t.id === event.commentId)) {
        threads.value = threads.value.map((t) =>
          t.id === event.commentId ? settledSummary : t,
        );
        emit("threads-updated", threads.value);
      }
    }
    if (event.thread && event.thread.status === "open") {
      detailsMap.value = {
        ...detailsMap.value,
        [event.commentId]: { ...event.thread, isStreaming: false },
      };
      void scrollMessagesToBottom(event.commentId);
    }
    return;
  }

  if (event.type === "turn_error") {
    clearStreamState(key);
    const existing = detailsMap.value[event.commentId];
    if (existing?.isStreaming) {
      detailsMap.value = {
        ...detailsMap.value,
        [event.commentId]: { ...existing, isStreaming: false },
      };
    }
    panelErrorsMap.value = {
      ...panelErrorsMap.value,
      [event.commentId]: event.error,
    };
  }
}

function migrateStreamRecord<T>(
  record: Record<string, T>,
  fromPrefix: string,
  toPrefix: string,
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k.startsWith(fromPrefix)) {
      next[`${toPrefix}${k.slice(fromPrefix.length)}`] = v;
      changed = true;
    } else {
      next[k] = v;
    }
  }
  return changed ? next : record;
}

watch(
  () => props.docKey,
  (nextDocKey, prevDocKey) => {
    pendingEditedBody = null;
    newCommentPrompt.value = "";
    newCommentAttachments.value = [];
    composerDragDepth = 0;
    dragOverComposer.value = false;
    composerError.value = "";
    replyPromptsMap.value = {};
    replyAttachmentsMap.value = {};
    threadDragDepthMap.clear();
    dragOverThreadMap.value = {};
    panelErrorsMap.value = {};
    pendingClientRequestId.value = null;
    activeCreatingCommentId.value = null;
    creatingCommentStreamActive.value = false;

    if (prevDocKey && prevDocKey !== nextDocKey) {
      const fromPrefix = `${prevDocKey}::`;
      const toPrefix = `${nextDocKey}::`;
      streamingFlagsMap.value = migrateStreamRecord(
        streamingFlagsMap.value,
        fromPrefix,
        toPrefix,
      );
      liveBlocksMap.value = migrateStreamRecord(
        liveBlocksMap.value,
        fromPrefix,
        toPrefix,
      );
      liveHistoryMap.value = migrateStreamRecord(
        liveHistoryMap.value,
        fromPrefix,
        toPrefix,
      );
      queuedSteersMap.value = migrateStreamRecord(
        queuedSteersMap.value,
        fromPrefix,
        toPrefix,
      );
      pendingApprovalsMap.value = migrateStreamRecord(
        pendingApprovalsMap.value,
        fromPrefix,
        toPrefix,
      );
    } else {
      detailsMap.value = {};
    }

    void loadThreads();
  },
  { immediate: true },
);

watch(
  () => props.docBody,
  () => {
    pendingEditedBody = null;
  },
);

watch(
  () => props.defaultEditPermission,
  (perm) => {
    if (!composerMode.value) {
      composerEditPermission.value = perm;
    }
  },
);

watch(
  () => props.settingsConfigured,
  () => {
    void syncSettingsFromBackend();
  },
);

watch(
  composerMode,
  async (mode) => {
    if (mode) {
      composerEditPermission.value = props.defaultEditPermission;
      composerThinkingLevel.value = defaultThinkingLevel.value;
      const defSel = resolveDefaultModelSelection();
      composerModelProvider.value = defSel.providerId;
      composerModelId.value = defSel.modelId;
      composerError.value = "";
      newCommentPrompt.value = "";
      newCommentAttachments.value = [];
      composerDragDepth = 0;
      dragOverComposer.value = false;
      await nextTick();
      if (composerVisible.value) {
        newCommentInputRef.value?.focus();
      }
    }
  },
  { immediate: true },
);

onMounted(() => {
  void syncSettingsFromBackend();
  if (typeof window.studio?.onAgentEvent === "function") {
    unsubAgent = window.studio.onAgentEvent(handleAgentEvent);
  }
  window.addEventListener("pointerdown", onGlobalPopoverPointerDown);
  window.addEventListener("keydown", onGlobalPopoverKeydown);
  window.addEventListener("scroll", onGlobalPopoverScroll, true);
});

onBeforeUnmount(() => {
  activeFooterPopover.value = null;
  window.removeEventListener("pointerdown", onGlobalPopoverPointerDown);
  window.removeEventListener("keydown", onGlobalPopoverKeydown);
  window.removeEventListener("scroll", onGlobalPopoverScroll, true);
  unsubAgent?.();
  unsubAgent = null;
  slotResizeObserver?.disconnect();
  slotResizeObserver = null;
  slotElementById.clear();
  scrollRefsById.clear();
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
});

function syncLocalAnchor(
  commentId: string,
  anchor: SelectionAnchor,
  anchorStatus: "attached" | "detached",
) {
  const nextAnchor = clonePlainAnchor(anchor);
  threads.value = threads.value.map((t) =>
    t.id === commentId ? { ...t, anchor: nextAnchor, anchorStatus } : t,
  );
  const existing = detailsMap.value[commentId];
  if (existing) {
    detailsMap.value = {
      ...detailsMap.value,
      [commentId]: {
        ...existing,
        anchor: nextAnchor,
        anchorStatus,
      },
    };
  }
}

defineExpose({
  refreshThreads: loadThreads,
  refreshActiveDetail: (commentId?: string) => {
    if (commentId) {
      void loadThreadDetail(commentId);
      return;
    }
    for (const t of openThreads.value) {
      void loadThreadDetail(t.id);
    }
  },
  syncLocalAnchor,
});
</script>
