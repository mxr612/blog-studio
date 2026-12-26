<template>
  <WorkspaceShell>
    <template #sidebar-header>
      <div class="sidebar-mode-switch" role="tablist" :aria-label="t('posts.sidebarAria')">
        <button
          class="sidebar-mode-btn"
          :class="{ active: sidebarMode === 'posts' }"
          role="tab"
          :aria-selected="sidebarMode === 'posts'"
          type="button"
          @click="sidebarMode = 'posts'"
        >
          {{ t("posts.tabPosts") }}
        </button>
        <button
          class="sidebar-mode-btn"
          :class="{ active: sidebarMode === 'outline' }"
          role="tab"
          :aria-selected="sidebarMode === 'outline'"
          :disabled="!hasActiveDoc"
          :title="hasActiveDoc ? t('posts.outlineTitle') : t('posts.outlineDisabledTitle')"
          type="button"
          @click="sidebarMode = 'outline'"
        >
          {{ t("posts.tabOutline") }}
        </button>
      </div>
      <button
        v-if="sidebarMode === 'posts'"
        class="btn btn-primary btn-sm"
        type="button"
        @click="createNewDraft"
      >
        {{ t("posts.newBtn") }}
      </button>
    </template>

    <template v-if="sidebarMode === 'posts'" #sidebar-top>
      <input
        v-model="search"
        class="search-input"
        :placeholder="t('posts.searchPlaceholder')"
      />
      <div class="filter-pills">
        <button
          v-for="tab in statusTabs"
          :key="tab.value"
          class="pill-btn"
          :class="{ active: statusFilter === tab.value }"
          :aria-pressed="statusFilter === tab.value"
          type="button"
          @click="toggleStatusFilter(tab.value)"
        >
          {{ tab.label }}
        </button>
      </div>
    </template>

    <template #sidebar-list>
      <nav
        v-if="sidebarMode === 'outline'"
        class="outline-list"
        :aria-label="t('posts.outlineTitle')"
      >
        <div v-if="headings.length === 0" class="muted outline-empty">
          {{ t("posts.outlineEmpty") }}
        </div>
        <button
          v-for="(h, idx) in headings"
          :key="idx"
          class="outline-item"
          :style="{ paddingLeft: `${8 + (h.level - 1) * 12}px` }"
          :title="h.text"
          type="button"
          @click="
            sourceMode
              ? sourceEditorRef?.scrollToHeading(idx)
              : crepeRef?.scrollToHeading(idx)
          "
        >
          {{ h.text || t("posts.emptyHeading") }}
        </button>
      </nav>
      <template v-else>
        <div v-if="loading" class="muted" style="padding: 16px">
          {{ t("posts.loadingList") }}
        </div>
        <div
          v-else-if="filteredPosts.length === 0"
          class="muted"
          style="padding: 16px"
        >
          {{ t("posts.noMatch") }}
        </div>
        <button
          v-for="item in filteredPosts"
          :key="item.key"
          class="post-item"
          :class="{
            active: isSelected(item),
            pending: pendingSelectKey === item.key,
            'context-open': contextMenu?.item.key === item.key,
          }"
          type="button"
          @click="selectPost(item)"
          @contextmenu.prevent="openPostContextMenu($event, item)"
        >
          <div class="post-item-title">{{ item.title || t("common.untitled") }}</div>
          <div class="post-item-meta">
            <div class="post-item-sites">
              <span
                v-for="chip in itemSiteBadges(item).chips"
                :key="chip.key"
                class="badge badge-site"
                :class="[`site-tone-${chip.tone}`, { 'is-dashed': chip.dashed }]"
                :title="chip.title"
              >
                {{ chip.label }}
              </span>
              <span
                v-if="itemSiteBadges(item).overflow > 0"
                class="badge badge-site"
                :title="itemSiteBadges(item).overflowTitle"
              >
                +{{ itemSiteBadges(item).overflow }}
              </span>
            </div>
            <span class="post-item-date">{{
              formatShortDate(postDisplayDate(item))
            }}</span>
          </div>
        </button>
      </template>
    </template>

    <template #topbar-left>
      <button
        v-if="hasActiveDoc"
        class="btn btn-quiet topbar-icon-btn"
        :class="{ active: referencesOpen }"
        type="button"
        :aria-label="t('posts.refsLabel')"
        :title="bibEntryCount > 0 ? t('posts.refsWithCount', { count: bibEntryCount }) : t('posts.refsLabel')"
        @click="toggleReferencesPanel"
      >
        <svg
          class="topbar-icon-svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v18H4.5A2.5 2.5 0 0 1 2 18.5v-13Z"
          />
          <path
            d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v18h7.5a2.5 2.5 0 0 0 2.5-2.5v-13Z"
          />
        </svg>
        <span v-if="bibEntryCount > 0" class="topbar-icon-badge">{{
          bibEntryCount > 99 ? "99+" : bibEntryCount
        }}</span>
        <span
          v-if="zoteroBinding"
          class="zotero-dot topbar-icon-dot"
          :class="{
            synced: zoteroStatus === 'synced',
            syncing: zoteroStatus === 'syncing',
            offline: zoteroStatus === 'offline' || zoteroStatus === 'error',
          }"
        />
      </button>
      <button
        v-if="hasActiveDoc"
        class="btn btn-quiet topbar-icon-btn"
        :class="{ active: historyOpen }"
        type="button"
        :aria-label="t('posts.historyAria')"
        :title="t('posts.historyTitle')"
        @click="toggleHistoryPanel"
      >
        <svg
          class="topbar-icon-svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      </button>
      <button
        v-if="hasActiveDoc"
        class="btn btn-quiet topbar-icon-btn"
        :class="{ active: resolvedHistoryOpen }"
        type="button"
        :aria-label="t('posts.agentHistoryAria')"
        :title="
          resolvedAgentThreadCount > 0
            ? t('posts.agentHistoryWithCount', { count: resolvedAgentThreadCount })
            : t('posts.agentHistoryAria')
        "
        @click="toggleResolvedHistoryPanel"
      >
        <svg
          class="topbar-icon-svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
        <span v-if="resolvedAgentThreadCount > 0" class="topbar-icon-badge">{{
          resolvedAgentThreadCount > 99 ? "99+" : resolvedAgentThreadCount
        }}</span>
      </button>
    </template>

    <template #topbar-right>
      <button
        v-if="authedWechatSites.length > 0"
        class="btn btn-quiet btn-sm topbar-wechat-btn"
        :class="{ active: wechatBundleOpen }"
        type="button"
        :title="t('posts.wechatBundleTitle')"
        @click="openWechatBundleModal()"
      >
        <span>{{ t("posts.wechatBundleBtn") }}</span>
      </button>
      <template v-if="hasActiveDoc">
        <button
          class="btn btn-quiet btn-sm topbar-wechat-btn"
          :class="{ active: wechatPreviewOpen }"
          type="button"
          :title="t('posts.wechatPreviewTitle')"
          @click="openWechatPreviewModal()"
        >
          <span>{{ t("posts.wechatPreviewBtn") }}</span>
        </button>
        <button
          class="btn btn-quiet btn-sm topbar-wechat-btn"
          :class="{ active: exportModalOpen }"
          type="button"
          :title="t('posts.exportTitle')"
          @click="openExportModal()"
        >
          <span>{{ t("posts.exportBtn") }}</span>
        </button>
        <button
          class="btn btn-quiet btn-sm topbar-mode-btn"
          :class="{ active: sourceMode }"
          type="button"
          :aria-pressed="sourceMode"
          :title="
            sourceMode
              ? t('posts.switchToWysiwyg')
              : t('posts.switchToSource')
          "
          @click="toggleSourceMode"
        >
          <svg
            class="topbar-mode-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="8 6 2 12 8 18" />
            <polyline points="16 6 22 12 16 18" />
            <line x1="13.5" y1="4" x2="10.5" y2="20" />
          </svg>
          <span>{{ t("posts.sourceBtn") }}</span>
        </button>
        <button
          class="btn btn-primary btn-sm"
          type="button"
          :disabled="pushingRemote"
          :title="t('posts.publishBtnTitle')"
          @click="openPublishModal()"
        >
          {{ publishActionLabel }}
        </button>
      </template>
    </template>

    <template #banner>
      <div v-if="externalNotice" class="notice-banner">
        <span>{{ externalNotice.message }}</span>
        <div class="topbar-group">
          <button
            class="btn btn-sm"
            type="button"
            @click="reloadFromExternal()"
          >
            {{ t("posts.loadExternal") }}
          </button>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="externalNotice = null"
          >
            {{ t("common.ignore") }}
          </button>
        </div>
      </div>
    </template>

    <div v-if="!hasActiveDoc" class="empty-state">
      <p style="font-size: 16px; color: var(--text); margin: 0">
        {{ t("posts.emptyStatePrompt") }}
      </p>
      <button class="btn btn-primary" type="button" @click="createNewDraft">
        {{ t("posts.newPostBtn") }}
      </button>
    </div>

    <template v-else>
      <EditorFindBar
        v-if="findOpen"
        ref="findBarRef"
        v-model="findQuery"
        v-model:case-sensitive="findCaseSensitive"
        :total="findTotal"
        :active-index="findActiveIndex"
        @next="stepFindMatch(1)"
        @prev="stepFindMatch(-1)"
        @close="closeFindBar"
      />
      <div class="document-scroll" :class="{ 'with-agent-margin': showOpenAgentMargin }">
        <div
          ref="documentStageRef"
          class="document-stage"
          :class="{ 'has-agent-margin': showOpenAgentMargin }"
        >
          <div
            ref="documentSheetRef"
            class="document-sheet"
            :class="{ 'has-doc-references': hasDocReferences }"
          >
            <div class="doc-title-row">
              <textarea
                ref="titleInputRef"
                v-model="draft.title"
                class="doc-title-input"
                rows="1"
                :placeholder="t('posts.titlePlaceholder')"
                @input="onTitleInput"
                @keydown="onTitleKeydown"
              />
              <button
                type="button"
                class="doc-title-comment-btn"
                :title="t('posts.newDocCommentAria')"
                :aria-label="t('posts.newDocCommentAria')"
                @click="startDocumentComment"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill-rule="evenodd"
                    clip-rule="evenodd"
                    d="M4 3.5H20A1.5 1.5 0 0 1 21.5 5V16A1.5 1.5 0 0 1 20 17.5H7L3.2 20.6A0.45 0.45 0 0 1 2.5 20.25V5A1.5 1.5 0 0 1 4 3.5ZM4.1 5.1H19.9V15.9H6.45L4.1 17.85V5.1Z"
                  />
                  <path
                    d="M11.25 7.25H12.75V9.75H15.25V11.25H12.75V13.75H11.25V11.25H8.75V9.75H11.25V7.25Z"
                  />
                </svg>
              </button>
            </div>
            <div class="doc-meta">
              <div class="doc-tags-row" :aria-label="t('posts.tagsAria')">
                <span class="doc-word-count">{{ t("posts.wordCount", { count: wordCount }) }}</span>
                <span v-for="tag in draft.tags" :key="tag" class="doc-tag-chip">
                  <span># {{ tag }}</span>
                  <button
                    class="doc-tag-remove"
                    type="button"
                    :aria-label="t('posts.removeTagAria', { tag })"
                    @click="removeTag(tag)"
                  >
                    ×
                  </button>
                </span>
                <input
                  v-model="tagInput"
                  class="doc-tag-input"
                  :placeholder="t('posts.addTagPlaceholder')"
                  @keydown="onTagKeydown"
                  @blur="commitTagInput"
                />
              </div>
              <div class="doc-sites-row" :aria-label="t('posts.sitesAria')">
                <span class="doc-sites-label">{{ t("posts.sitesLabel") }}</span>
                <span
                  v-for="b in draft.siteBindings"
                  :key="`bound:${b.siteUrl}`"
                  class="doc-site-chip is-bound"
                  :class="[
                    `site-tone-${boundSiteChipState(b).tone}`,
                    { 'is-dashed': boundSiteChipState(b).dashed },
                  ]"
                  :title="boundSiteChipTooltip(b)"
                >
                  <span>{{ siteDisplayForUrl(b.siteUrl) }}</span>
                  <span class="doc-site-chip-status">{{
                    boundSiteChipStatusText(b)
                  }}</span>
                  <button
                    v-if="
                      isLiveStatus(b.status) &&
                      b.publicPath &&
                      !isScheduledTimestamp(b.status, b.publishedAt)
                    "
                    class="doc-site-chip-link"
                    type="button"
                    :title="t('posts.openInBrowser')"
                    @click="openSitePostUrl(b.siteUrl, b.publicPath)"
                  >
                    <ArrowUpRight :size="15" aria-hidden="true" />
                  </button>
                  <button
                    class="doc-tag-remove"
                    type="button"
                    :disabled="Boolean(busySiteUrls[b.siteUrl]) || pushingRemote"
                    :aria-label="t('posts.unbindAria', { site: siteDisplayForUrl(b.siteUrl) })"
                    :title="
                      busySiteUrls[b.siteUrl] === 'unbinding'
                        ? t('posts.unbindingProgress')
                        : t('posts.unbindAndDeleteTitle')
                    "
                    @click="requestUnbindSite(b.siteUrl)"
                  >
                    ×
                  </button>
                </span>
                <span
                  v-for="url in pendingTargetSites"
                  :key="`plan:${url}`"
                  class="doc-site-chip is-planned is-dashed"
                  :class="
                    busySiteUrls[url] === 'binding'
                      ? 'site-tone-draft'
                      : 'site-tone-pending'
                  "
                  :title="`${url} (${busySiteUrls[url] === 'binding' ? t('common.syncing') : t('common.pendingSync')})`"
                >
                  <span>{{ siteDisplayForUrl(url) }}</span>
                  <span class="doc-site-chip-status">{{
                    busySiteUrls[url] === "binding" ? t("common.syncing") : t("common.pendingSync")
                  }}</span>
                  <button
                    class="doc-tag-remove"
                    type="button"
                    :disabled="Boolean(busySiteUrls[url]) || pushingRemote"
                    :aria-label="t('posts.cancelBindAria', { site: siteDisplayForUrl(url) })"
                    @click="requestUnbindSite(url)"
                  >
                    ×
                  </button>
                </span>
                <span
                  v-if="
                    draft.siteBindings.length === 0 &&
                    pendingTargetSites.length === 0
                  "
                  class="doc-site-empty muted"
                >
                  {{ t("posts.localOnlyDraft") }}
                </span>
                <div ref="sitePickerRef" class="doc-site-picker-wrap">
                  <button
                    class="doc-site-add-btn"
                    type="button"
                    :aria-expanded="sitePickerOpen"
                    @click="sitePickerOpen = !sitePickerOpen"
                  >
                    {{ t("posts.selectSitesBtn") }}
                  </button>
                  <div
                    v-if="sitePickerOpen"
                    class="site-picker-popover"
                    role="dialog"
                    :aria-label="t('posts.selectSitesAria')"
                  >
                    <div
                      v-if="postCapableSites.length === 0"
                      class="muted"
                      style="font-size: 12px; padding: 4px 2px"
                    >
                      {{ t("posts.noSitesAvailable") }}
                    </div>
                    <label
                      v-for="site in postCapableSites"
                      :key="site.url"
                      class="site-picker-option"
                      :class="{
                        disabled:
                          site.authType === 'none' ||
                          Boolean(busySiteUrls[site.url]) ||
                          pushingRemote,
                      }"
                    >
                      <input
                        type="checkbox"
                        :checked="isTargetOrBoundSite(site.url)"
                        :disabled="
                          site.authType === 'none' ||
                          Boolean(busySiteUrls[site.url]) ||
                          pushingRemote
                        "
                        @change="toggleSiteBinding(site.url)"
                      />
                      <span class="truncate">{{
                        siteDisplayName(site.url, site.alias)
                      }}</span>
                      <span
                        v-if="site.authType === 'none'"
                        class="muted"
                        style="font-size: 11px; margin-left: auto"
                      >
                        {{ t("publish.needsAuth") }}
                      </span>
                      <span
                        v-else-if="busySiteUrls[site.url] === 'binding'"
                        class="muted"
                        style="font-size: 11px; margin-left: auto"
                      >
                        {{ t("common.syncing") }}
                      </span>
                      <span
                        v-else-if="busySiteUrls[site.url] === 'unbinding'"
                        class="muted"
                        style="font-size: 11px; margin-left: auto"
                      >
                        {{ t("common.unbinding") }}
                      </span>
                      <span
                        v-else-if="bindingForSite(site.url)"
                        class="muted"
                        style="font-size: 11px; margin-left: auto"
                      >
                        {{
                          statusLabel(
                            bindingForSite(site.url)!.status,
                            bindingForSite(site.url)!.publishedAt,
                          )
                        }}
                      </span>
                      <span
                        v-else-if="draft.targetSites.includes(site.url)"
                        class="muted"
                        style="font-size: 11px; margin-left: auto"
                      >
                        {{ t("common.pendingSync") }}
                      </span>
                    </label>
                    <div class="site-picker-footer">
                      <button
                        class="btn btn-quiet btn-xs"
                        type="button"
                        style="width: 100%"
                        @click="onAddSiteFromPicker"
                      >
                        {{ t("posts.addNewSite") }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              <div
                v-if="
                  (draft.siteBindings.some((b) => isLiveStatus(b.status)) ||
                    (draft.siteBindings.length === 0 &&
                      isLiveStatus(draft.status))) &&
                  (draft.publishedAt || draft.hasUnpublishedDraft)
                "
                class="doc-subline"
              >
                <span v-if="draft.publishedAt">
                  {{ isDraftScheduled ? t("posts.scheduledPrefix") : t("posts.publishedPrefix")
                  }}{{ formatDateTimeDisplay(draft.publishedAt) }}
                </span>
                <span v-if="draft.publishedAt && draft.hasUnpublishedDraft"
                  >·</span
                >
                <span v-if="draft.hasUnpublishedDraft">{{ t("posts.hasUnpublishedDraft") }}</span>
              </div>
            </div>

            <div class="doc-summary-field">
              <label :for="summaryInputId" class="doc-summary-label">{{ t("posts.summaryLabel") }}</label>
              <textarea
                :id="summaryInputId"
                ref="summaryInputRef"
                v-model="draft.summary"
                class="doc-summary-input"
                rows="1"
                :placeholder="t('posts.summaryPlaceholder')"
                @input="onSummaryInput"
              />
            </div>

            <CrepeEditor
              v-if="!sourceMode"
              ref="crepeRef"
              :model-value="draft.body"
              :doc-key="docVersion"
              :base-url="activePrimarySiteUrl"
              :upload-site-url="singleUploadSiteUrl"
              :local-file-path="draft.localFilePath"
              :bibliography="editorBibPool"
              :citation-style="draft.citationStyle"
              :references-heading="docReferencesHeading"
              :comment-anchors="agentCommentAnchors"
              :active-comment-id="
                pendingSelectionAnchor
                  ? PENDING_SELECTION_ANCHOR_ID
                  : activeAgentCommentId
              "
              @ready="onCrepeReady"
              @update:model-value="onCrepeUpdate"
              @headings="headings = $event"
              @citation-stats="onCitationStats"
              @image-uploaded="onImageUploaded"
              @image-upload-error="onImageUploadError"
              @create-selection-comment="onCreateSelectionComment"
              @select-comment="onSelectEditorComment"
              @comment-anchors-changed="onEditorCommentAnchorsChanged"
            />
            <MarkdownSourceEditor
              v-else
              ref="sourceEditorRef"
              :model-value="draft.body"
              :doc-key="docVersion"
              :upload-site-url="singleUploadSiteUrl"
              :local-file-path="draft.localFilePath"
              :bibliography="editorBibPool"
              :citation-style="draft.citationStyle"
              :comment-anchors="agentCommentAnchors"
              @update:model-value="onSourceMarkdownUpdate"
              @headings="headings = $event"
              @citation-stats="onCitationStats"
              @image-uploaded="onImageUploaded"
              @image-upload-error="onImageUploadError"
              @create-selection-comment="onCreateSelectionComment"
            />

            <section
              v-if="hasDocReferences"
              class="doc-references-preview"
              contenteditable="false"
              :aria-label="docReferencesHeading"
            >
              <h2 class="doc-references-heading">{{ docReferencesHeading }}</h2>

              <div
                v-if="citationStats.missingKeys.length > 0"
                class="doc-references-missing"
              >
                <span>{{ t("posts.missingCitationLabel") }}</span>
                <span
                  v-for="k in citationStats.missingKeys"
                  :key="k"
                  class="references-missing-tag"
                >
                  @{{ k }}
                </span>
              </div>

              <ol
                v-if="citationStats.referenceHtmls.length > 0"
                class="doc-references-list"
                :class="docReferencesLayoutClass"
              >
                <!-- eslint-disable vue/no-v-html -->
                <li
                  v-for="item in citationStats.referenceHtmls"
                  :key="item.key"
                  class="doc-references-item"
                  v-html="item.html"
                />
                <!-- eslint-enable vue/no-v-html -->
              </ol>
            </section>
          </div>

          <AgentCommentsPanel
            v-if="showOpenAgentMargin"
            ref="agentPanelRef"
            :doc-key="agentDocKey"
            :doc-title="draft.title"
            :doc-summary="draft.summary"
            :doc-tags="draft.tags"
            :doc-body="draft.body"
            :doc-revision="agentDocRevision"
            :doc-bibliography="editorBibPool"
            :doc-post-id="draft.id || null"
            :doc-local-file-path="draft.localFilePath"
            :doc-site-url="draft.siteUrl || null"
            :settings-configured="Boolean(agentConfigured)"
            :default-edit-permission="props.agentEditPermission ?? 'propose'"
            :anchor-offsets="commentAnchorOffsets"
            :pending-selection-anchor="pendingSelectionAnchor"
            :pending-selection-top="pendingSelectionTop"
            :document-composer-open="documentComposerOpen"
            :selected-comment-id="activeAgentCommentId"
            @open-settings="emit('open-agent-settings')"
            @update-default-permission="emit('update-agent-permission', $event)"
            @select-comment="activeAgentCommentId = $event"
            @clear-pending-selection="
              pendingSelectionAnchor = null;
              pendingSelectionTop = null;
            "
            @clear-document-composer="documentComposerOpen = false"
            @threads-updated="agentThreads = $event"
            @apply-proposal="onApplyAgentProposal"
            @scroll-to-anchor="onScrollToAgentAnchor"
            @toast="(message, kind) => emit('toast', message, kind)"
          />
        </div>
      </div>
    </template>

    <Teleport to="body">
      <div
        v-if="contextMenu"
        ref="contextMenuRef"
        class="context-menu"
        role="menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @contextmenu.prevent
      >
        <button
          class="context-menu-item"
          type="button"
          role="menuitem"
          :disabled="pushingRemote"
          @click="openPublishModal(contextMenu.item)"
        >
          {{ t("posts.publishEllipsis") }}
        </button>
        <button
          v-if="authedWechatSites.length > 0"
          class="context-menu-item"
          type="button"
          role="menuitem"
          @click="addContextItemToWechatBundle(contextMenu.item)"
        >
          {{ t("posts.addToWechatBundle") }}
        </button>
        <button
          v-if="
            contextMenu.item.syncState === 'remote-only' &&
            contextMenu.item.siteUrl &&
            isWechatSiteUrl(contextMenu.item.siteUrl) &&
            linkableLocalPosts.length > 0
          "
          class="context-menu-item"
          type="button"
          role="menuitem"
          @click="promptLinkRemoteWechatPost(contextMenu.item)"
        >
          {{ t("posts.linkRemoteToLocal") }}
        </button>
        <button
          class="context-menu-item"
          type="button"
          role="menuitem"
          @click="openExportModal(contextMenu.item)"
        >
          {{ t("posts.exportEllipsis") }}
        </button>
        <template
          v-for="section in contextMenuSections"
          :key="section.siteUrl"
        >
          <div class="context-menu-divider" role="separator" />
          <div class="context-menu-section-header">
            <span class="context-menu-site-name truncate">{{
              section.siteName
            }}</span>
            <span
              class="badge badge-site context-menu-site-badge"
              :class="[
                `site-tone-${section.chipState.tone}`,
                { 'is-dashed': section.chipState.dashed },
              ]"
            >
              {{ section.statusText }}
            </span>
          </div>
          <button
            v-if="section.canView"
            class="context-menu-item"
            type="button"
            role="menuitem"
            @click="openSitePostUrl(section.siteUrl, section.publicPath)"
          >
            {{ t("posts.openPost") }} <ArrowUpRight :size="14" aria-hidden="true" />
          </button>
          <button
            v-if="section.canView"
            class="context-menu-item"
            type="button"
            role="menuitem"
            @click="copySitePostUrl(section.siteUrl, section.publicPath)"
          >
            {{ t("posts.copyLink") }}
          </button>
          <button
            v-if="section.canPublish"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="
              openPublishModal(contextMenu.item, { siteUrl: section.siteUrl })
            "
          >
            {{ t("posts.publishEllipsis") }}
          </button>
          <button
            v-if="section.canUpdate"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="
              openPublishModal(contextMenu.item, { siteUrl: section.siteUrl })
            "
          >
            {{ t("posts.updateEllipsis") }}
          </button>
          <button
            v-if="section.canDiscardDraft"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="discardPublishedDraft(contextMenu.item, [section.siteUrl])"
          >
            {{ t("posts.discardDraft") }}
          </button>
          <button
            v-if="section.canRevertToDraft"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="setPostStatusDraft(contextMenu.item, [section.siteUrl])"
          >
            {{ t("posts.revertToDraft") }}
          </button>
          <button
            v-if="section.canRemoveFromSite"
            class="context-menu-item danger"
            type="button"
            role="menuitem"
            :disabled="pushingRemote || Boolean(busySiteUrls[section.siteUrl])"
            @click="unbindSiteFromContextMenu(contextMenu.item, section.siteUrl)"
          >
            {{
              isWechatSiteUrl(section.siteUrl) && isLiveStatus(section.status)
                ? t("posts.unlinkWechatPublished")
                : t("posts.deleteFromSite")
            }}
          </button>
          <button
            v-if="section.canCancelTarget"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote || Boolean(busySiteUrls[section.siteUrl])"
            @click="unbindSiteFromContextMenu(contextMenu.item, section.siteUrl)"
          >
            {{ t("posts.cancelBinding") }}
          </button>
        </template>
        <template
          v-if="
            contextMenuSections.length > 0 ||
            contextMenu.item.id ||
            contextMenu.item.localFilePath
          "
        >
          <div class="context-menu-divider" role="separator" />
          <button
            class="context-menu-item danger"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="deleteFromContextMenu(contextMenu.item)"
          >
            {{ contextMenuSections.length > 0 ? t("posts.deletePermanently") : t("posts.deleteDraft") }}
          </button>
        </template>
      </div>

      <div
        v-if="hasActiveDoc && referencesOpen"
        class="modal-backdrop"
        @click.self="referencesOpen = false"
      >
        <ReferencesPanel
          :bibliography="editorBibPool"
          :citation-style="draft.citationStyle"
          :cited-counts="citationStats.citedCounts"
          :missing-keys="citationStats.missingKeys"
          :zotero-binding="zoteroBinding"
          :zotero-status="zoteroStatus"
          :zotero-last-sync-at="zoteroLastSyncAt"
          @update:citation-style="onCitationStyleChange"
          @upload-bib="onUploadBib"
          @clear-bib="onClearBib"
          @insert-citation="onInsertCitation"
          @bind-zotero="onBindZotero"
          @unbind-zotero="onUnbindZotero"
          @sync-zotero="syncActiveZotero({ manual: true })"
          @close="referencesOpen = false"
        />
      </div>

      <div
        v-if="hasActiveDoc && historyOpen"
        class="modal-backdrop"
        @click.self="historyOpen = false"
      >
        <div
          class="modal-card history-modal-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-modal-title"
        >
          <div class="modal-header">
            <h3 id="history-modal-title" class="modal-title">
              {{ t("posts.editHistoryHeading") }}<span
                v-if="historyListDesc.length > 0"
                class="modal-title-count"
              >({{ historyListDesc.length }})</span>
            </h3>
            <button
              class="btn btn-quiet btn-sm modal-close"
              type="button"
              :aria-label="t('common.close')"
              @click="historyOpen = false"
            >
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
          <div class="history-modal-body">
            <p class="muted history-panel-hint" style="margin-top: 0">
              {{ t("posts.editHistoryHint") }}
            </p>
            <div
              v-if="historyListDesc.length === 0"
              class="muted"
              style="font-size: 13px; padding: 20px 0; text-align: center"
            >
              {{ t("posts.noHistory") }}
            </div>
            <div
              v-for="entry in historyListDesc"
              :key="entry.id"
              class="history-item"
            >
              <div class="history-item-top">
                <span class="history-item-time">{{ formatHistoryTime(entry.at) }}</span>
                <span class="badge">{{ historyReasonLabels[entry.reason] ?? entry.reason }}</span>
                <span class="muted">{{ t("posts.wordCount", { count: entry.body.replace(/\s+/g, "").length }) }}</span>
              </div>
              <div class="history-item-actions">
                <button
                  class="btn btn-quiet btn-sm"
                  type="button"
                  @click="historyPreviewEntry = entry"
                >
                  {{ t("common.preview") }}
                </button>
                <button
                  class="btn btn-sm"
                  type="button"
                  @click="restoreHistoryEntry(entry)"
                >
                  {{ t("posts.restoreVersion") }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div
        v-if="hasActiveDoc && resolvedHistoryOpen"
        class="modal-backdrop"
        @click.self="resolvedHistoryOpen = false"
      >
        <AgentHistoryPanel
          :doc-key="agentDocKey"
          :doc-body="draft.body"
          :local-file-path="draft.localFilePath"
          :site-url="draft.siteUrl || null"
          :threads="agentThreads"
          :settings-configured="Boolean(agentConfigured)"
          @close="resolvedHistoryOpen = false"
          @open-settings="onOpenSettingsFromHistory"
          @start-document-comment="onStartDocCommentFromHistory"
          @reopen-comment="onReopenAgentComment"
          @delete-comment="onDeleteAgentComment"
          @scroll-to-anchor="onScrollToAgentAnchor"
        />
      </div>

      <div
        v-if="historyPreviewEntry"
        class="modal-backdrop"
        @click.self="historyPreviewEntry = null"
      >
        <div
          class="modal-card history-preview-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-preview-title"
        >
          <div class="modal-header">
            <h3 id="history-preview-title" class="modal-title">
              {{ t("posts.historyPreviewTitle", { time: formatHistoryTime(historyPreviewEntry.at) }) }}
              <span class="badge">{{
                historyReasonLabels[historyPreviewEntry.reason] ??
                historyPreviewEntry.reason
              }}</span>
            </h3>
            <button
              class="btn btn-quiet btn-sm modal-close"
              type="button"
              :aria-label="t('common.close')"
              @click="historyPreviewEntry = null"
            >
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
          <div class="history-preview-body">
            <h1 class="history-preview-title">
              {{ historyPreviewEntry.title || t("common.untitled") }}
            </h1>
            <div class="history-preview-meta">
              <span>{{ t("posts.wordCount", { count: historyPreviewEntry.body.replace(/\s+/g, "").length }) }}</span>
              <span
                v-for="tag in historyPreviewEntry.tags"
                :key="tag"
                class="doc-tag-chip"
                ># {{ tag }}</span
              >
            </div>
            <p
              v-if="historyPreviewEntry.summary"
              class="history-preview-summary"
            >
              {{ historyPreviewEntry.summary }}
            </p>
            <CrepeEditor
              readonly
              :model-value="historyPreviewEntry.body"
              :doc-key="`history:${historyPreviewEntry.id}`"
              :base-url="activePrimarySiteUrl"
              :bibliography="historyPreviewEntry.bibliography"
              :citation-style="normalizeCitationStyle(historyPreviewEntry.citationStyle)"
            />
          </div>
          <div class="modal-footer">
            <button
              class="btn btn-sm"
              type="button"
              @click="historyPreviewEntry = null"
            >
              {{ t("common.close") }}
            </button>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              @click="restoreFromPreview"
            >
              {{ t("posts.restoreVersion") }}
            </button>
          </div>
        </div>
      </div>

      <PublishModal
        :open="publishModalOpen"
        :post-title="publishModalTarget?.title ?? draft.title"
        :initial-wechat-meta="publishModalTarget?.wechatMeta ?? draft.wechatMeta"
        :sites="config.sites"
        :site-statuses="siteStatuses"
        :selected-site-urls="publishModalTarget?.targetSites ?? []"
        :site-bindings="publishModalTarget?.siteBindings ?? []"
        :focus-site-url="publishModalTarget?.focusSiteUrl ?? null"
        :current-status="publishModalTarget?.status ?? draft.status"
        :current-exclude-from-rss="
          Boolean(
            publishModalTarget
              ? publishModalTarget.excludeFromRss
              : draft.excludeFromRss,
          )
        "
        :current-published-at="
          publishModalTarget?.publishedAt ?? draft.publishedAt
        "
        :has-unpublished-draft="
          Boolean(
            publishModalTarget
              ? publishModalTarget.hasUnpublishedDraft
              : draft.hasUnpublishedDraft,
          )
        "
        :submitting="pushingRemote"
        :results="publishModalResults"
        :recently-added-site-url="recentlyAddedSiteUrl"
        :recently-added-site-seq="recentlyAddedSiteSeq"
        @close="closePublishModal"
        @submit="onPublishModalSubmit"
        @discard-draft="onPublishModalDiscardDraft"
        @revert-to-draft="onPublishModalRevertToDraft"
        @add-site="onAddSiteFromModal"
        @open-wechat-preview="onOpenWechatPreviewFromPublish"
        @open-wechat-bundle="onOpenWechatBundleFromPublish"
      />

      <WechatBundleModal
        :open="wechatBundleOpen"
        :wechat-sites="authedWechatSites"
        :posts="posts"
        :initial-site-url="wechatBundleSeedSiteUrl"
        :initial-doc-id="wechatBundleSeedDocId"
        @close="wechatBundleOpen = false"
        @updated="refreshList(true, true)"
        @toast="(m, k) => emit('toast', m, k)"
      />

      <WechatPreviewModal
        :open="wechatPreviewOpen"
        :title="wechatPreviewDoc.title"
        :body="wechatPreviewDoc.body"
        :bibliography="wechatPreviewDoc.bibliography"
        :citation-style="wechatPreviewDoc.citationStyle"
        :base-url="wechatPreviewDoc.baseUrl"
        :local-file-path="wechatPreviewDoc.localFilePath"
        :initial-wechat-meta="wechatPreviewDoc.wechatMeta"
        :wechat-sites="authedWechatSites"
        :site-bindings="wechatPreviewDoc.siteBindings"
        :has-wechat-sites="hasWechatSites"
        :syncing-draft="syncingWechatPreviewDraft"
        :from-publish-modal="wechatPreviewFromPublish"
        @close="closeWechatPreviewModal"
        @update:wechat-meta="onWechatPreviewMetaChange"
        @sync-draft="onSyncWechatDraftFromPreview"
        @open-publish="onPublishFromWechatPreview"
        @toast="(m, k) => emit('toast', m, k)"
      />

      <ExportModal
        :open="exportModalOpen"
        :title="exportModalTarget?.title ?? draft.title"
        :summary="exportModalTarget?.summary ?? draft.summary"
        :body="exportModalTarget?.body ?? draft.body"
        :tags="exportModalTarget?.tags ?? draft.tags"
        :status="exportModalTarget?.status ?? draft.status"
        :slug="draft.slug"
        :published-at="exportModalTarget?.publishedAt ?? draft.publishedAt"
        :updated-at="draft.updatedAt"
        :bibliography="exportModalTarget?.bibliography ?? draft.bibliography"
        :citation-style="exportModalTarget?.citationStyle ?? draft.citationStyle"
        :base-url="exportModalBaseUrl"
        :local-file-path="exportModalTarget?.localFilePath ?? draft.localFilePath"
        :initial-theme="draft.wechatMeta?.theme"
        :exclude-from-rss="exportModalTarget?.excludeFromRss ?? draft.excludeFromRss"
        @close="closeExportModal"
        @toast="(m, k) => emit('toast', m, k)"
      />
    </Teleport>
  </WorkspaceShell>
</template>

<script setup lang="ts">
import { ArrowUpRight, X } from "lucide-vue-next";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  toRaw,
  useId,
  watch,
} from "vue";
import {
  isPublishedWechatPostId,
  isWechatSiteUrl,
  normalizeWechatThemeId,
  siteDisplayName,
} from "@mxr612/blog-cli/site-utils";
import type {
  ActiveDraftMirror,
  AgentCommentThreadSummary,
  AgentEditPermission,
  AgentEditProposal,
  CitationStyle,
  EditHistoryEntry,
  EditHistoryReason,
  PostSiteBinding,
  PostStatus,
  PostTranslation,
  PostWechatMeta,
  PublishMultiSiteResult,
  PublishTimeMode,
  SelectionAnchor,
  StudioConfigView,
  StudioPostItem,
  StudioSiteStatus,
  SyncState,
  WechatMassTarget,
  WechatPublishMode,
  WechatThemeId,
  ZoteroCollectionBinding,
  ZoteroCollectionItem,
} from "../types/studio";
import AgentCommentsPanel from "./AgentCommentsPanel.vue";
import AgentHistoryPanel from "./AgentHistoryPanel.vue";
import CrepeEditor, {
  type CitationStatsPayload,
  type HeadingItem,
} from "./CrepeEditor.vue";
import EditorFindBar from "./EditorFindBar.vue";
import ExportModal from "./ExportModal.vue";
import MarkdownSourceEditor from "./MarkdownSourceEditor.vue";
import WechatBundleModal from "./WechatBundleModal.vue";
import PublishModal from "./PublishModal.vue";
import ReferencesPanel from "./ReferencesPanel.vue";
import WechatPreviewModal from "./WechatPreviewModal.vue";
import WorkspaceShell from "./WorkspaceShell.vue";
import { t } from "../i18n";
import { renderStudioPostForWechat } from "../utils/wechat-preview";
import { wrapMatchIndex } from "../utils/editor-find";
import {
  applyBridgeBodyPatch,
  applyMarkdownEditProposal,
} from "../utils/edit-proposal";
import type { CommentAnchorUpdate } from "../editor/comment-anchor-feature";
import {
  isBlankDraft,
  normalizeBodyForCompare,
} from "@mxr612/blog-cli/draft-compare";
import {
  mergeBibtexPools,
  pruneBibtexForMarkdown,
  removeBibtexEntries,
  upsertBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  normalizeCitationStyle,
  parseBibtexEntries,
} from "../utils/citations";
import {
  buildPostContextMenuSections,
  canAutoSyncPostStatus,
  canRefreshActiveDocFromRemote,
  hasLocalImagesInMarkdown,
  hasPendingDraftItems,
  hasStagedLocalImagesInMarkdown,
  itemMatchesStatusFilter,
  resolveSiteChipVisualState,
  resolveZoteroSyncDecision,
  shouldSyncActiveDocOnFlush,
  type PostContextMenuSiteSection,
  type SiteChipTone,
  type SiteChipVisualState,
} from "../utils/post-sync";

const props = defineProps<{
  config: StudioConfigView;
  recentlyAddedSiteUrl?: string | null;
  recentlyAddedSiteSeq?: number;
  agentConfigured?: boolean;
  agentEditPermission?: AgentEditPermission;
}>();

const emit = defineEmits<{
  toast: [message: string, kind?: "info" | "error"];
  "open-agent-settings": [];
  "update-agent-permission": [permission: AgentEditPermission];
  "add-site": [initial?: { url?: string; username?: string }];
}>();

const statusTabs = computed<{ value: PostStatus; label: string }[]>(() => [
  { value: "draft", label: t("common.draft") },
  { value: "published", label: t("common.published") },
  { value: "hidden", label: t("common.hidden") },
]);

function isLiveStatus(status: PostStatus | string): boolean {
  return status === "published" || status === "hidden";
}

const posts = ref<StudioPostItem[]>([]);
const siteStatuses = ref<StudioSiteStatus[]>([]);
const loading = ref(true);
const remoteOk = ref(true);
const browserOnline = ref(
  typeof navigator === "undefined" ? true : navigator.onLine,
);
const isOffline = computed(() => !remoteOk.value || !browserOnline.value);
const search = ref("");
const statusFilter = ref<PostStatus | null>("draft");

function toggleStatusFilter(status: PostStatus) {
  statusFilter.value = statusFilter.value === status ? null : status;
}

function isAuthError(err: unknown) {
  return err instanceof Error && err.message.includes("AUTH_REQUIRED");
}

function isNetworkError(err: unknown) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /NETWORK_ERROR|Request to .+ failed|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|ERR_NETWORK/i.test(
    msg,
  );
}

function isResultOfflineFailure(r: {
  offline?: boolean;
  error?: string | null;
}) {
  return typeof r.offline === "boolean" ? r.offline : isNetworkError(r.error);
}

function resolveOriginBlogSiteUrl(
  siteUrl: string | null | undefined,
  bindings: Array<{ siteUrl: string }>,
): string | null {
  if (siteUrl && !isWechatSiteUrl(siteUrl)) {
    return siteUrl;
  }
  const boundBlog = bindings.find(
    (b) => b.siteUrl && !isWechatSiteUrl(b.siteUrl),
  )?.siteUrl;
  if (boundBlog) {
    return boundBlog;
  }
  if (
    activePrimarySiteUrl.value &&
    !isWechatSiteUrl(activePrimarySiteUrl.value)
  ) {
    return activePrimarySiteUrl.value;
  }
  return null;
}

const PENDING_SELECTION_ANCHOR_ID = "__pending_selection__";
const sidebarMode = ref<"posts" | "outline">("posts");
const referencesOpen = ref(false);
const resolvedHistoryOpen = ref(false);
const agentPanelRef = ref<InstanceType<typeof AgentCommentsPanel> | null>(null);
const agentDocKey = ref("");
const agentDocRevision = ref(1);
const agentThreads = ref<AgentCommentThreadSummary[]>([]);
const activeAgentCommentId = ref<string | null>(null);
const pendingSelectionAnchor = ref<SelectionAnchor | null>(null);
const pendingSelectionTop = ref<number | null>(null);
const documentComposerOpen = ref(false);
const documentStageRef = ref<HTMLElement | null>(null);
const documentSheetRef = ref<HTMLElement | null>(null);
const titleInputRef = ref<HTMLTextAreaElement | null>(null);
const summaryInputRef = ref<HTMLTextAreaElement | null>(null);
const summaryInputId = useId();
const commentAnchorOffsets = ref<Record<string, number>>({});
let anchorMeasureRaf: number | null = null;
let sheetResizeObserver: ResizeObserver | null = null;

function resizeTitleTextarea() {
  const el = titleInputRef.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function resizeSummaryTextarea() {
  const el = summaryInputRef.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function onTitleInput() {
  if (/[\r\n]/.test(draft.title)) {
    draft.title = draft.title.replace(/[\r\n]+/g, " ");
  }
  markDirty();
  void nextTick().then(() => {
    resizeTitleTextarea();
    scheduleMeasureCommentAnchors();
  });
}

function onSummaryInput() {
  if (/\r/.test(draft.summary)) {
    draft.summary = draft.summary.replace(/\r\n?/g, "\n");
  }
  markDirty();
  if (
    hasActiveDoc.value &&
    agentDocKey.value &&
    agentThreads.value.some((t) => t.isStreaming)
  ) {
    void window.studio
      .syncAgentLiveDocument?.({
        docKey: agentDocKey.value,
        document: {
          title: draft.title,
          summary: draft.summary,
          tags: [...draft.tags],
          body: draft.body,
          docRevision: agentDocRevision.value,
          bibliography: editorBibPool.value,
          postId: draft.id || null,
          localFilePath: draft.localFilePath,
          siteUrl: draft.siteUrl || null,
        },
      })
      .catch(() => {});
  }
  void nextTick().then(() => {
    resizeSummaryTextarea();
    scheduleMeasureCommentAnchors();
  });
}

function onTitleKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
  }
}

const openAgentThreadCount = computed(
  () => agentThreads.value.filter((t) => t.status === "open").length,
);

const resolvedAgentThreadCount = computed(
  () => agentThreads.value.filter((t) => t.status === "resolved").length,
);

const showOpenAgentMargin = computed(
  () =>
    openAgentThreadCount.value > 0 ||
    pendingSelectionAnchor.value !== null ||
    documentComposerOpen.value,
);

function measureCommentAnchors() {
  const stageEl = documentStageRef.value;
  const sheetEl = documentSheetRef.value;
  if (!stageEl || !sheetEl || !showOpenAgentMargin.value) return;
  const originEl =
    stageEl.querySelector<HTMLElement>(".agent-margin-canvas") ?? stageEl;
  const originTop = originEl.getBoundingClientRect().top;
  const next: Record<string, number> = {};
  const spans = sheetEl.querySelectorAll<HTMLElement>("[data-comment-id]");
  for (const span of spans) {
    const id = span.getAttribute("data-comment-id");
    if (!id || id in next) continue;
    next[id] = Math.max(0, Math.round(span.getBoundingClientRect().top - originTop));
  }
  commentAnchorOffsets.value = next;
  if (
    pendingSelectionAnchor.value &&
    typeof next[PENDING_SELECTION_ANCHOR_ID] === "number"
  ) {
    pendingSelectionTop.value = next[PENDING_SELECTION_ANCHOR_ID];
  }
}

function scheduleMeasureCommentAnchors() {
  if (typeof requestAnimationFrame === "undefined") {
    measureCommentAnchors();
    return;
  }
  if (anchorMeasureRaf !== null) return;
  anchorMeasureRaf = requestAnimationFrame(() => {
    anchorMeasureRaf = null;
    measureCommentAnchors();
  });
}

watch(documentSheetRef, (sheetEl) => {
  sheetResizeObserver?.disconnect();
  sheetResizeObserver = null;
  if (sheetEl && typeof ResizeObserver !== "undefined") {
    sheetResizeObserver = new ResizeObserver(() => {
      resizeTitleTextarea();
      resizeSummaryTextarea();
      scheduleMeasureCommentAnchors();
    });
    sheetResizeObserver.observe(sheetEl);
    resizeTitleTextarea();
    resizeSummaryTextarea();
    scheduleMeasureCommentAnchors();
  }
});

const agentCommentAnchors = computed(() => {
  const list = agentThreads.value
    .filter((t) => t.scopeType === "selection" && t.anchor)
    .map((t) => ({
      id: t.id,
      anchor: t.anchor,
      status: t.status,
    }));
  if (pendingSelectionAnchor.value) {
    list.push({
      id: PENDING_SELECTION_ANCHOR_ID,
      anchor: pendingSelectionAnchor.value,
      status: "open" as const,
    });
  }
  return list;
});
const headings = ref<HeadingItem[]>([]);
const citationStats = ref<CitationStatsPayload>({
  citedCounts: {},
  missingKeys: [],
  referenceHtmls: [],
  referenceLayout: "plain",
});
const zoteroBinding = ref<ZoteroCollectionBinding | null>(null);
const zoteroStatus = ref<"idle" | "syncing" | "synced" | "offline" | "error">(
  "idle",
);
const zoteroLastSyncAt = ref<string | null>(null);
const candidateBib = ref("");
let zoteroPollTimer: ReturnType<typeof setInterval> | null = null;
let zoteroSyncInFlight = false;
const crepeRef = ref<InstanceType<typeof CrepeEditor> | null>(null);
const sourceEditorRef = ref<InstanceType<typeof MarkdownSourceEditor> | null>(
  null,
);
const sourceMode = ref(false);
const findBarRef = ref<InstanceType<typeof EditorFindBar> | null>(null);
const findOpen = ref(false);
const findQuery = ref("");
const findCaseSensitive = ref(false);
const findTotal = ref(0);
const findActiveIndex = ref(-1);
const tagInput = ref("");

interface PublishTarget {
  isActive: boolean;
  docId?: string | null;
  id?: string;
  siteUrl?: string | null;
  focusSiteUrl?: string | null;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  publishedAt: string | null;
  bibliography: string;
  citationStyle: CitationStyle;
  hasUnpublishedDraft: boolean;
  localFilePath: string | null;
  wechatMeta?: PostWechatMeta | null;
}

const sitePickerRef = ref<HTMLElement | null>(null);
const sitePickerOpen = ref(false);
const contextMenuRef = ref<HTMLElement | null>(null);
const contextMenu = ref<{
  x: number;
  y: number;
  item: StudioPostItem;
} | null>(null);
const publishModalOpen = ref(false);
const publishModalTarget = ref<PublishTarget | null>(null);
const publishModalResults = ref<PublishMultiSiteResult[] | null>(null);
const wechatPreviewOpen = ref(false);
const wechatPreviewFromPublish = ref(false);
const syncingWechatPreviewDraft = ref(false);
const wechatBundleOpen = ref(false);
const wechatBundleSeedDocId = ref<string | null>(null);
const wechatBundleSeedSiteUrl = ref<string | null>(null);
const exportModalOpen = ref(false);
const exportModalTarget = ref<PublishTarget | null>(null);
let addSiteSource: "picker" | "modal" | null = null;
const nowMs = ref(Date.now());

const autoSaving = ref(false);
const syncPending = ref(false);
const syncingDraft = ref(false);
const pushingRemote = ref(false);
const busySiteUrls = reactive<Record<string, "binding" | "unbinding">>({});
const pendingSiteOps = new Set<Promise<unknown>>();

function trackSiteOp<T>(promise: Promise<T>): Promise<T> {
  pendingSiteOps.add(promise);
  void promise.finally(() => {
    pendingSiteOps.delete(promise);
  });
  return promise;
}

async function waitForPendingSiteOps() {
  while (pendingSiteOps.size > 0) {
    await Promise.all([...pendingSiteOps]);
  }
}

const hasActiveDoc = ref(false);
watch(hasActiveDoc, (open) => {
  if (!open) {
    sidebarMode.value = "posts";
    closeFindBar(false);
  }
});
const docVersion = ref(0);
const activeKey = ref("");
const externalNotice = ref<{ filePath: string; message: string } | null>(null);

let editSeq = 0;
// Identity of the open document. Bumped only when a different document (or
// none) is loaded, unlike `docVersion`, which also changes when the editor is
// remounted for the same document (external reload, bridge patch, restore).
// Async work captures it and must not touch `draft` once it moved.
let docSession = 0;
// Latest-wins token for post switching: a slow fetch for an earlier click
// must never load over a later one.
let selectToken = 0;
const pendingSelectKey = ref<string | null>(null);
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
const WECHAT_AUTO_SYNC_DEBOUNCE_MS = 20_000;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let wechatAutoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setInterval> | null = null;
let nowTimer: ReturnType<typeof setInterval> | null = null;
let savePromise: Promise<void> | null = null;
let savePendingAfterFlight = false;
let syncDraftPromise: Promise<void> | null = null;
let wechatSyncPromise: Promise<void> | null = null;

const draft = reactive({
  id: "" as string,
  docId: "" as string,
  siteUrl: "" as string,
  targetSites: [] as string[],
  siteBindings: [] as PostSiteBinding[],
  slug: "" as string,
  title: "",
  summary: "",
  body: "",
  status: "draft" as PostStatus,
  excludeFromRss: false,
  tags: [] as string[],
  publishedAt: null as string | null,
  hasPublishedAt: false,
  bibliography: "",
  citationStyle: "apa" as CitationStyle,
  sourceLocale: "" as string,
  translationStatus: "missing",
  translations: undefined as
    Partial<Record<"zh" | "en", PostTranslation>> | undefined,
  updatedAt: "" as string,
  hasUnpublishedDraft: false,
  draftUpdatedAt: null as string | null,
  publicPath: "",
  localFilePath: null as string | null,
  wechatMeta: null as PostWechatMeta | null,
  dirty: false,
});

watch(
  [() => draft.title, titleInputRef, showOpenAgentMargin],
  () => {
    resizeTitleTextarea();
  },
  { flush: "post" },
);

watch(
  [() => draft.summary, summaryInputRef, showOpenAgentMargin],
  () => {
    resizeSummaryTextarea();
    scheduleMeasureCommentAnchors();
  },
  { flush: "post" },
);

const postCapableSites = computed(() =>
  props.config.sites.filter((s) => s.features?.posts !== false),
);

const hasWechatSites = computed(() =>
  props.config.sites.some(
    (s) => isWechatSiteUrl(s.url) && s.authType !== "none",
  ),
);

const authedWechatSites = computed(() =>
  props.config.sites.filter(
    (s) => isWechatSiteUrl(s.url) && s.authType !== "none",
  ),
);

const activePrimarySiteUrl = computed(() => {
  if (draft.siteUrl && !isWechatSiteUrl(draft.siteUrl)) {
    return draft.siteUrl;
  }
  const nonWechatBinding = draft.siteBindings.find(
    (b) => !isWechatSiteUrl(b.siteUrl),
  );
  return nonWechatBinding?.siteUrl || "";
});

const wechatPreviewDoc = computed(() => {
  const t = publishModalTarget.value;
  if (wechatPreviewFromPublish.value && t && !t.isActive) {
    const originBlog =
      (t.siteUrl && !isWechatSiteUrl(t.siteUrl) ? t.siteUrl : "") ||
      t.siteBindings.find((b) => !isWechatSiteUrl(b.siteUrl))?.siteUrl ||
      "";
    return {
      isActive: false,
      docId: t.docId ?? null,
      localFilePath: t.localFilePath ?? null,
      title: t.title,
      body: t.body,
      bibliography: t.bibliography,
      citationStyle: t.citationStyle,
      baseUrl: originBlog,
      siteBindings: t.siteBindings,
      wechatMeta: t.wechatMeta ?? null,
    };
  }
  return {
    isActive: true,
    docId: draft.docId || null,
    localFilePath: draft.localFilePath,
    title: draft.title,
    body: draft.body,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    baseUrl: activePrimarySiteUrl.value,
    siteBindings: draft.siteBindings,
    wechatMeta: draft.wechatMeta ?? null,
  };
});

function resolveWechatThemeForSites(
  meta: PostWechatMeta | null | undefined,
  siteUrls: string[],
): WechatThemeId {
  if (meta?.theme) {
    return normalizeWechatThemeId(meta.theme);
  }
  for (const url of siteUrls) {
    if (!isWechatSiteUrl(url)) continue;
    const site = props.config.sites.find((s) => s.url === url);
    if (site?.wechat?.defaultTheme) {
      return normalizeWechatThemeId(site.wechat.defaultTheme);
    }
  }
  const fallbackSite = props.config.sites.find((s) => isWechatSiteUrl(s.url));
  return normalizeWechatThemeId(fallbackSite?.wechat?.defaultTheme ?? "classic");
}

const singleUploadSiteUrl = computed(() => {
  if (draft.siteBindings.length === 1 && draft.targetSites.length <= 1) {
    const candidate = draft.siteBindings[0]?.siteUrl || draft.siteUrl || null;
    if (candidate && isWechatSiteUrl(candidate)) return null;
    return candidate;
  }
  return null;
});

const pendingTargetSites = computed(() => {
  const bound = new Set(draft.siteBindings.map((b) => b.siteUrl));
  return draft.targetSites.filter((url) => !bound.has(url));
});

function siteDisplayForUrl(siteUrl: string): string {
  const matched = props.config.sites.find((s) => s.url === siteUrl);
  return siteDisplayName(siteUrl, matched?.alias ?? null);
}

const contextMenuSections = computed<PostContextMenuSiteSection[]>(() => {
  if (!contextMenu.value) return [];
  const item = contextMenu.value.item;
  return buildPostContextMenuSections({
    item,
    resolveSiteName: siteDisplayForUrl,
    isScheduled: isScheduledTimestamp,
    isActiveDirty: isSelected(item) && draft.dirty,
    isSiteOffline: (url) => !remoteOkForSite(url),
    busySiteUrls,
  });
});

function itemHasLiveUnpublishedDraft(item: {
  status: PostStatus | string;
  draft?: unknown;
  hasDraft?: boolean;
  syncState?: SyncState;
  siteBindings?: PostSiteBinding[];
}): boolean {
  const bindings = item.siteBindings ?? [];
  if (bindings.length > 0) {
    return bindings.some(
      (b) =>
        !isWechatSiteUrl(b.siteUrl) &&
        isLiveStatus(b.status) &&
        (Boolean(b.hasDraft) || b.syncState === "modified"),
    );
  }
  return Boolean(
    isLiveStatus(item.status) &&
      (item.draft || item.hasDraft || item.syncState === "modified"),
  );
}

function isSiteConfirmedOffline(
  siteUrl: string,
  bindingOffline?: boolean,
): boolean {
  return Boolean(bindingOffline || !remoteOkForSite(siteUrl));
}

function updateSiteReachability(
  siteUrl: string,
  ok: boolean,
  error: string | null = null,
) {
  const idx = siteStatuses.value.findIndex((s) => s.url === siteUrl);
  if (idx < 0) return;
  const prev = siteStatuses.value[idx]!;
  siteStatuses.value[idx] = {
    ...prev,
    remoteOk: ok,
    remoteError: ok ? null : (error ?? prev.remoteError ?? "offline"),
  };
}

function boundSiteChipState(b: PostSiteBinding): SiteChipVisualState {
  if (isWechatSiteUrl(b.siteUrl) && isLiveStatus(b.status)) {
    return resolveSiteChipVisualState({
      bound: true,
      status: b.status,
      hasDraft: false,
      syncState: "synced",
      offline: false,
      pendingSync: false,
    });
  }
  const syncState = b.syncState ?? "synced";
  const offline = isSiteConfirmedOffline(b.siteUrl, b.offline);
  const hasUnsynced =
    syncState === "modified" || syncState === "local-only";
  const hasDraft = Boolean(
    b.hasDraft || (isLiveStatus(b.status) && (draft.dirty || hasUnsynced)),
  );
  return resolveSiteChipVisualState({
    bound: true,
    status: b.status,
    hasDraft,
    syncState,
    offline,
    pendingSync: Boolean(offline && (draft.dirty || hasUnsynced)),
  });
}

function boundSiteChipStatusText(b: PostSiteBinding): string {
  if (busySiteUrls[b.siteUrl] === "unbinding") return t("common.unbinding");
  const state = boundSiteChipState(b);
  if (state.tone === "pending") return t("common.pendingSync");
  if (isWechatSiteUrl(b.siteUrl) && b.status === "draft") {
    return b.syncState === "modified"
      ? t("posts.statusDraftBoxModified")
      : t("common.draftBox");
  }
  const base = statusLabel(b.status, b.publishedAt);
  const withDraft =
    isLiveStatus(b.status) && state.dashed
      ? t("posts.statusWithDraft", { base })
      : base;
  if (b.status === "published" && b.excludeFromRss) {
    return `${withDraft} · ${t("common.noRss")}`;
  }
  return withDraft;
}

function boundSiteChipTooltip(b: PostSiteBinding): string {
  return `${b.siteUrl} (${boundSiteChipStatusText(b)})`;
}

function siteChipTooltip(
  siteName: string,
  state: SiteChipVisualState,
  statusText: string,
): string {
  if (state.tone === "pending") return t("posts.siteTitlePending", { site: siteName });
  if (state.tone === "published") {
    return state.dashed
      ? t("posts.siteTitlePublishedDraft", { site: siteName })
      : t("posts.siteTitlePlain", { site: siteName, status: statusText });
  }
  if (state.tone === "hidden") {
    return state.dashed
      ? t("posts.siteTitleHiddenDraft", { site: siteName })
      : t("posts.siteTitlePlain", { site: siteName, status: statusText });
  }
  return t("posts.statusWithDraft", { base: siteName });
}

function itemSiteBadges(item: StudioPostItem): {
  chips: Array<{
    key: string;
    label: string;
    tone: SiteChipTone;
    dashed: boolean;
    title: string;
  }>;
  overflow: number;
  overflowTitle: string;
} {
  const activeSelected = isSelected(item);
  const bound = item.siteBindings ?? [];
  const boundSet = new Set(bound.map((b) => b.siteUrl));
  const planned = (item.targetSites ?? []).filter((u) => !boundSet.has(u));
  const all: Array<{
    key: string;
    label: string;
    tone: SiteChipTone;
    dashed: boolean;
    title: string;
  }> = [
    ...bound.map((b) => {
      const label = siteDisplayForUrl(b.siteUrl);
      const isPublishedWechat =
        isWechatSiteUrl(b.siteUrl) && isLiveStatus(b.status);
      const syncState = isPublishedWechat ? "synced" : (b.syncState ?? "synced");
      const offline = isPublishedWechat
        ? false
        : isSiteConfirmedOffline(b.siteUrl, b.offline);
      const hasUnsynced =
        !isPublishedWechat &&
        (syncState === "modified" || syncState === "local-only");
      const activeDirty = !isPublishedWechat && activeSelected && draft.dirty;
      const hasDraft = isPublishedWechat
        ? false
        : Boolean(
            b.hasDraft ||
              (isLiveStatus(b.status) && (activeDirty || hasUnsynced)),
          );
      const state = resolveSiteChipVisualState({
        bound: true,
        status: b.status,
        hasDraft,
        syncState,
        offline,
        pendingSync: isPublishedWechat
          ? false
          : Boolean(offline && (activeDirty || hasUnsynced)),
      });
      const articleCount =
        typeof b.articleCount === "number" ? b.articleCount : 0;
      const isMultiWechat = isWechatSiteUrl(b.siteUrl) && articleCount > 1;
      const slotIdx = (b.articleIndex ?? 0) + 1;
      const slotSuffix = isMultiWechat ? ` ${slotIdx}/${articleCount}` : "";
      const slotTitleNote = isMultiWechat
        ? ` · ${
            (b.articleIndex ?? 0) === 0
              ? t("posts.slotHead", { index: slotIdx, total: articleCount })
              : t("posts.slotSub", { index: slotIdx, total: articleCount })
          }`
        : "";
      return {
        key: `b:${b.siteUrl}`,
        label: `${label}${slotSuffix}`,
        tone: state.tone,
        dashed: state.dashed,
        title:
          siteChipTooltip(
            label,
            state,
            b.status === "published" && b.excludeFromRss
              ? `${statusLabel(b.status, b.publishedAt)} · ${t("common.noRss")}`
              : statusLabel(b.status, b.publishedAt),
          ) + slotTitleNote,
      };
    }),
    ...planned.map((u) => {
      const label = siteDisplayForUrl(u);
      const isBinding = activeSelected && busySiteUrls[u] === "binding";
      const state = resolveSiteChipVisualState({
        bound: false,
        syncing: isBinding,
      });
      return {
        key: `p:${u}`,
        label,
        tone: state.tone,
        dashed: state.dashed,
        title: isBinding
          ? t("posts.siteTitleSyncing", { site: label })
          : t("posts.siteTitlePending", { site: label }),
      };
    }),
  ];
  if (all.length === 0) {
    const state = resolveSiteChipVisualState({ localOnly: true });
    return {
      chips: [
        {
          key: "local",
          label: t("common.local"),
          tone: state.tone,
          dashed: state.dashed,
          title: t("posts.localOnlyTitle"),
        },
      ],
      overflow: 0,
      overflowTitle: "",
    };
  }
  const chips = all.slice(0, 2);
  const overflow = Math.max(0, all.length - 2);
  const overflowTitle = all
    .slice(2)
    .map((c) => c.label)
    .join(", ");
  return { chips, overflow, overflowTitle };
}

function remoteOkForSite(siteUrl?: string | null): boolean {
  if (!browserOnline.value) return false;
  if (!siteUrl) return remoteOk.value;
  const hit = siteStatuses.value.find((s) => s.url === siteUrl);
  return hit ? hit.remoteOk : remoteOk.value;
}

const wordCount = computed(() => draft.body.replace(/\s+/g, "").length);
const editorBibPool = computed(() =>
  mergeBibtexPools(candidateBib.value, draft.bibliography),
);
const bibEntryCount = computed(
  () => parseBibtexEntries(editorBibPool.value).entries.length,
);
const hasDocReferences = computed(
  () =>
    citationStats.value.referenceHtmls.length > 0 ||
    citationStats.value.missingKeys.length > 0,
);
const docReferencesHeading = computed(() => {
  if (draft.sourceLocale === "en") return "References";
  if (draft.sourceLocale === "zh" || draft.citationStyle === "gb-t-7714") {
    return "参考文献";
  }
  return /[\u3400-\u9fff]/.test(`${draft.title}\n${draft.body.slice(0, 800)}`)
    ? "参考文献"
    : "References";
});
const docReferencesLayoutClass = computed(() => {
  if (citationStats.value.referenceLayout === "numeric") return "is-numeric";
  if (citationStats.value.referenceLayout === "hanging") return "is-hanging";
  return "is-plain";
});
const isDraftFilterOnly = computed(() => statusFilter.value === "draft");

function parseTimeMs(value?: string | null): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

function isScheduledTimestamp(
  status: PostStatus | string,
  publishedAt?: string | null,
): boolean {
  if (!isLiveStatus(status) || !publishedAt) return false;
  return parseTimeMs(publishedAt) > nowMs.value;
}

const isDraftScheduled = computed(() =>
  isScheduledTimestamp(draft.status, draft.publishedAt),
);

function postDisplayDate(item: StudioPostItem): string | null | undefined {
  if (isDraftFilterOnly.value) {
    return item.draftUpdatedAt || item.updatedAt || item.publishedAt;
  }
  return isLiveStatus(item.status)
    ? item.publishedAt || item.updatedAt
    : item.updatedAt || item.publishedAt;
}

function postSortTimestamp(item: StudioPostItem): number {
  return parseTimeMs(postDisplayDate(item));
}

const filteredPosts = computed(() => {
  const q = search.value.trim().toLowerCase();
  return posts.value
    .filter((item) => {
      if (!itemMatchesStatusFilter(item, statusFilter.value)) {
        return false;
      }
      if (!q) return true;
      return [item.title, item.slug, item.summary, ...(item.tags ?? [])]
        .join("\n")
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => {
      const diff = postSortTimestamp(b) - postSortTimestamp(a);
      if (diff !== 0) return diff;
      return (a.title || a.slug || "").localeCompare(b.title || b.slug || "");
    });
});

const hasPendingDrafts = computed(() =>
  hasPendingDraftItems({
    hasActiveDoc: hasActiveDoc.value,
    activeBody: draft.body,
    activeHasRemoteBinding:
      draft.siteBindings.length > 0 || draft.targetSites.length > 0,
    posts: posts.value.map((p) => ({
      status: p.status,
      syncState: p.syncState,
      hasPendingLocalImages: p.hasPendingLocalImages,
      hasRemoteBinding:
        (p.siteBindings?.length ?? 0) > 0 || (p.targetSites?.length ?? 0) > 0,
    })),
  }),
);

const activeListPost = computed(() => {
  if (!hasActiveDoc.value) return null;
  return (
    posts.value.find(
      (item) =>
        (draft.docId && item.docId === draft.docId) ||
        (draft.localFilePath && item.localFilePath === draft.localFilePath) ||
        (draft.id && item.id === draft.id) ||
        item.key === activeKey.value,
    ) ?? null
  );
});

const publishActionLabel = computed(() =>
  pushingRemote.value ? t("posts.publishingBtn") : t("posts.publishBtn"),
);

function statusLabel(status: PostStatus | string, publishedAt?: string | null) {
  if (status === "published") {
    return isScheduledTimestamp(status, publishedAt)
      ? t("common.scheduled")
      : t("common.published");
  }
  if (status === "hidden") return t("common.hidden");
  return t("common.draft");
}

function clearTimers() {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (wechatAutoSyncTimer) {
    clearTimeout(wechatAutoSyncTimer);
    wechatAutoSyncTimer = null;
  }
  syncPending.value = false;
}

function stopZoteroPolling() {
  if (zoteroPollTimer) {
    clearInterval(zoteroPollTimer);
    zoteroPollTimer = null;
  }
}

function startZoteroPolling() {
  stopZoteroPolling();
  if (!hasActiveDoc.value || !zoteroBinding.value) return;
  zoteroPollTimer = setInterval(() => {
    void syncActiveZotero({ manual: false });
  }, 30_000);
}

function toPlainWechatMeta(
  meta: PostWechatMeta | null | undefined,
): PostWechatMeta | null {
  if (!meta) return null;
  const raw = toRaw(meta);
  const plain: PostWechatMeta = {};
  if (typeof raw.author === "string") plain.author = raw.author;
  if (typeof raw.digest === "string") plain.digest = raw.digest;
  if (typeof raw.coverImage === "string") plain.coverImage = raw.coverImage;
  if (typeof raw.theme === "string") plain.theme = raw.theme;
  if (typeof raw.contentSourceUrl === "string") {
    plain.contentSourceUrl = raw.contentSourceUrl;
  }
  if (typeof raw.needOpenComment === "boolean") {
    plain.needOpenComment = raw.needOpenComment;
  }
  if (typeof raw.onlyFansCanComment === "boolean") {
    plain.onlyFansCanComment = raw.onlyFansCanComment;
  }
  if (typeof raw.footnoteLinks === "boolean") {
    plain.footnoteLinks = raw.footnoteLinks;
  }
  return plain;
}

function toPlainZoteroBinding(
  binding: ZoteroCollectionBinding,
): ZoteroCollectionBinding {
  return {
    port: Number(binding.port) || 23119,
    libraryType: binding.libraryType === "group" ? "group" : "user",
    libraryId: String(binding.libraryId || "0"),
    libraryName: String(binding.libraryName || "My Library"),
    collectionKey: String(binding.collectionKey || "__all__"),
    collectionPath: String(binding.collectionPath || ""),
    ...(typeof binding.bbtLibraryId === "number"
      ? { bbtLibraryId: binding.bbtLibraryId }
      : {}),
    ...(typeof binding.lastSyncedAt === "string"
      ? { lastSyncedAt: binding.lastSyncedAt }
      : {}),
  };
}

async function syncActiveZotero(options: { manual: boolean }) {
  if (!hasActiveDoc.value || !zoteroBinding.value || zoteroSyncInFlight) return;
  const bindingSnap = toPlainZoteroBinding(zoteroBinding.value);
  const docVerSnap = docSession;
  const keySnap = activeKey.value;
  zoteroSyncInFlight = true;
  zoteroStatus.value = "syncing";

  try {
    const res = await window.studio.syncZoteroCollection({
      port: bindingSnap.port,
      autoDiscover: true,
      binding: bindingSnap,
    });
    if (
      !hasActiveDoc.value ||
      docSession !== docVerSnap ||
      activeKey.value !== keySnap
    ) {
      return;
    }
    if (!res.ok) {
      zoteroStatus.value = res.reason === "offline" ? "offline" : "error";
      return;
    }
    const syncedAt = new Date().toISOString();
    zoteroStatus.value = "synced";
    zoteroLastSyncAt.value = syncedAt;
    if (typeof res.port === "number" && res.port !== bindingSnap.port) {
      const updatedBinding: ZoteroCollectionBinding = {
        ...bindingSnap,
        port: res.port,
        lastSyncedAt: syncedAt,
      };
      zoteroBinding.value = updatedBinding;
      void window.studio
        .setZoteroBinding({
          postId: draft.id || null,
          localFilePath: draft.localFilePath,
          siteUrl: draft.siteUrl || null,
          binding: toPlainZoteroBinding(updatedBinding),
        })
        .catch(() => {});
    }
    const nextPool = res.bibtex ?? "";
    const poolCount = parseBibtexEntries(nextPool).entries.length;
    if (options.manual || nextPool.trim() || !candidateBib.value.trim()) {
      candidateBib.value = nextPool;
      persistBibPool(nextPool);
    }
    const mergedPool = mergeBibtexPools(nextPool, draft.bibliography);
    const nextCitedBib = pruneBibtexForMarkdown(
      draft.body,
      mergedPool,
      draft.bibliography,
    );
    const bibChanged =
      normalizeBodyForCompare(nextCitedBib) !==
      normalizeBodyForCompare(draft.bibliography);
    const decision = resolveZoteroSyncDecision({
      manual: options.manual,
      nextBib: nextCitedBib,
      currentBib: draft.bibliography,
      status: draft.status,
      hasUnpublishedDraft: draft.hasUnpublishedDraft,
      bibChanged,
    });
    if (decision.applyInMemory) {
      draft.bibliography = nextCitedBib;
    }
    if (decision.markDirty) {
      markDirty();
    }
    if (options.manual) {
      const citedCount = parseBibtexEntries(nextCitedBib).entries.length;
      if (poolCount === 0) {
        emit("toast", t("posts.zoteroEmpty"));
      } else if (bibChanged) {
        emit(
          "toast",
          t("posts.zoteroSynced", { pool: poolCount, cited: citedCount }),
        );
      } else {
        emit(
          "toast",
          t("posts.zoteroUpToDate", { pool: poolCount, cited: citedCount }),
        );
      }
    }
  } catch {
    if (
      hasActiveDoc.value &&
      docSession === docVerSnap &&
      activeKey.value === keySnap
    ) {
      zoteroStatus.value = "offline";
    }
  } finally {
    zoteroSyncInFlight = false;
  }
}

function syncCitedBibliography(bodyText = draft.body): boolean {
  const nextCited = pruneBibtexForMarkdown(
    bodyText,
    editorBibPool.value,
    draft.bibliography,
  );
  if (
    normalizeBodyForCompare(nextCited) ===
    normalizeBodyForCompare(draft.bibliography)
  ) {
    return false;
  }
  draft.bibliography = nextCited;
  return true;
}

async function persistBibPoolAsync(bibtex: string) {
  if (!draft.id && !draft.localFilePath) return;
  await window.studio
    .setBibPool({
      postId: draft.id || null,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      bibtex,
    })
    .catch(() => {});
}

function persistBibPool(bibtex: string) {
  void persistBibPoolAsync(bibtex);
}

function applyBodyPatchInPlace(nextBody: string): string {
  if (sourceMode.value) {
    draft.body = nextBody;
    return nextBody;
  }
  const inPlace = crepeRef.value?.patchMarkdownInPlace(nextBody);
  if (inPlace?.ok) {
    draft.body = inPlace.markdown;
    return inPlace.markdown;
  }
  draft.body = nextBody;
  docVersion.value += 1;
  return nextBody;
}

async function applyIncrementalBibMutation(mutation: {
  action: "upsert" | "remove";
  bibtex?: string;
  keys?: string[];
}) {
  const basePool = mergeBibtexPools(candidateBib.value, draft.bibliography);
  const prevCitedBib = draft.bibliography;
  if (mutation.action === "upsert") {
    const res = upsertBibtexEntries(basePool, mutation.bibtex ?? "");
    candidateBib.value = res.bibtex;
    await persistBibPoolAsync(res.bibtex);
    const citedChanged = syncCitedBibliography(draft.body);
    if (
      citedChanged ||
      normalizeBodyForCompare(draft.bibliography) !==
        normalizeBodyForCompare(prevCitedBib)
    ) {
      markDirty();
    }
    return {
      ok: true,
      addedKeys: res.addedKeys,
      updatedKeys: res.updatedKeys,
      removedKeys: [] as string[],
      notFoundKeys: [] as string[],
      nextPool: res.bibtex,
    };
  }

  const res = removeBibtexEntries(basePool, mutation.keys ?? []);
  candidateBib.value = res.bibtex;
  await persistBibPoolAsync(res.bibtex);
  draft.bibliography = removeBibtexEntries(
    draft.bibliography,
    mutation.keys ?? [],
  ).bibtex;
  syncCitedBibliography(draft.body);
  if (
    normalizeBodyForCompare(draft.bibliography) !==
    normalizeBodyForCompare(prevCitedBib)
  ) {
    markDirty();
  }
  return {
    ok: true,
    addedKeys: [] as string[],
    updatedKeys: [] as string[],
    removedKeys: res.removedKeys,
    notFoundKeys: res.notFoundKeys,
    nextPool: res.bibtex,
  };
}

async function loadBibPoolForActiveDoc() {
  if (!hasActiveDoc.value || (!draft.id && !draft.localFilePath)) {
    candidateBib.value = draft.bibliography.trim() ? draft.bibliography : "";
    return;
  }
  const docVerSnap = docSession;
  const keySnap = activeKey.value;
  try {
    const pool = await window.studio.getBibPool({
      postId: draft.id || null,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
    });
    if (
      !hasActiveDoc.value ||
      docSession !== docVerSnap ||
      activeKey.value !== keySnap
    ) {
      return;
    }
    if (pool.trim()) {
      candidateBib.value = pool;
    } else if (draft.bibliography.trim()) {
      candidateBib.value = draft.bibliography;
    }
  } catch {
    if (
      hasActiveDoc.value &&
      docSession === docVerSnap &&
      activeKey.value === keySnap &&
      draft.bibliography.trim()
    ) {
      candidateBib.value = draft.bibliography;
    }
  }
}

async function loadZoteroBindingForActiveDoc() {
  stopZoteroPolling();
  zoteroBinding.value = null;
  zoteroStatus.value = "idle";
  zoteroLastSyncAt.value = null;
  if (!hasActiveDoc.value || (!draft.id && !draft.localFilePath)) return;

  const docVerSnap = docSession;
  const keySnap = activeKey.value;
  try {
    const binding = await window.studio.getZoteroBinding({
      postId: draft.id || null,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
    });
    if (
      !hasActiveDoc.value ||
      docSession !== docVerSnap ||
      activeKey.value !== keySnap
    ) {
      return;
    }
    zoteroBinding.value = binding;
    if (binding) {
      zoteroLastSyncAt.value = binding.lastSyncedAt ?? null;
      startZoteroPolling();
      void syncActiveZotero({ manual: false });
    }
  } catch {
    // Silent fallback: Zotero binding lookup failure never interrupts editing.
  }
}

function onCitationStats(payload: CitationStatsPayload) {
  citationStats.value = payload;
}

function onCitationStyleChange(style: CitationStyle) {
  const nextStyle = normalizeCitationStyle(style);
  if (draft.citationStyle === nextStyle) return;
  draft.citationStyle = nextStyle;
  markDirty();
}

function onUploadBib(bibtex: string) {
  const hadBinding = Boolean(zoteroBinding.value);
  const count = parseBibtexEntries(bibtex).entries.length;
  candidateBib.value = bibtex;
  persistBibPool(bibtex);
  if (syncCitedBibliography(draft.body)) {
    markDirty();
  }
  const citedCount = parseBibtexEntries(draft.bibliography).entries.length;

  if (hadBinding) {
    stopZoteroPolling();
    zoteroBinding.value = null;
    zoteroStatus.value = "idle";
    zoteroLastSyncAt.value = null;
    if (draft.id || draft.localFilePath) {
      void window.studio.clearZoteroBinding({
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
      });
    }
    emit(
      "toast",
      t("posts.bibImportedUnbound", { count, cited: citedCount }),
    );
  } else {
    emit("toast", t("posts.bibImported", { count, cited: citedCount }));
  }
}

function onClearBib() {
  const hadBinding = Boolean(zoteroBinding.value);
  if (hadBinding) {
    stopZoteroPolling();
    zoteroBinding.value = null;
    zoteroStatus.value = "idle";
    zoteroLastSyncAt.value = null;
    if (draft.id || draft.localFilePath) {
      void window.studio.clearZoteroBinding({
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
      });
    }
  }
  candidateBib.value = "";
  if (draft.id || draft.localFilePath) {
    void window.studio
      .clearBibPool({
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
      })
      .catch(() => {});
  }
  if (draft.bibliography) {
    draft.bibliography = "";
    markDirty();
  }
  emit("toast", t("posts.bibCleared"));
}

function onInsertCitation(key: string) {
  if (sourceMode.value) {
    sourceEditorRef.value?.insertCitation(key);
  } else {
    crepeRef.value?.insertCitation(key);
  }
  referencesOpen.value = false;
}

async function onBindZotero(payload: {
  collection: ZoteroCollectionItem;
  port: number;
}) {
  if (!hasActiveDoc.value) return;
  if (!draft.id && !draft.localFilePath) {
    draft.dirty = true;
    await flushAutoSave();
  }
  const binding: ZoteroCollectionBinding = {
    port: payload.port,
    libraryType: payload.collection.libraryType,
    libraryId: payload.collection.libraryId,
    libraryName: payload.collection.libraryName,
    collectionKey: payload.collection.collectionKey,
    collectionPath: payload.collection.path,
    ...(payload.collection.bbtLibraryId !== undefined
      ? { bbtLibraryId: payload.collection.bbtLibraryId }
      : {}),
    lastSyncedAt: new Date().toISOString(),
  };
  try {
    const saved = await window.studio.setZoteroBinding({
      postId: draft.id || null,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      binding: toPlainZoteroBinding(binding),
    });
    zoteroBinding.value = saved;
    startZoteroPolling();
    await syncActiveZotero({ manual: true });
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

async function onUnbindZotero() {
  stopZoteroPolling();
  zoteroBinding.value = null;
  zoteroStatus.value = "idle";
  zoteroLastSyncAt.value = null;
  if (draft.id || draft.localFilePath) {
    await window.studio
      .clearZoteroBinding({
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
      })
      .catch(() => {});
  }
  emit("toast", t("posts.zoteroUnbound"));
}

function resetEditorState() {
  clearTimers();
  stopZoteroPolling();
  zoteroBinding.value = null;
  zoteroStatus.value = "idle";
  zoteroLastSyncAt.value = null;
  candidateBib.value = "";
  citationStats.value = {
    citedCounts: {},
    missingKeys: [],
    referenceHtmls: [],
    referenceLayout: "plain",
  };
  sitePickerOpen.value = false;
  contextMenu.value = null;
  publishModalOpen.value = false;
  publishModalTarget.value = null;
  publishModalResults.value = null;
  wechatPreviewOpen.value = false;
  wechatPreviewFromPublish.value = false;
  savePendingAfterFlight = false;
  docSession += 1;
  selectToken += 1;
  pendingSelectKey.value = null;
  activeHistoryKey = "";
  agentDocKey.value = "";
  agentDocRevision.value = 1;
  agentThreads.value = [];
  activeAgentCommentId.value = null;
  pendingSelectionAnchor.value = null;
  pendingSelectionTop.value = null;
  documentComposerOpen.value = false;
  historyPreviewEntry.value = null;
  historyEntries.value = [];
  hasActiveDoc.value = false;
  activeKey.value = "";
  externalNotice.value = null;
  draft.id = "";
  draft.docId = "";
  draft.siteUrl = "";
  draft.targetSites = [];
  draft.siteBindings = [];
  draft.slug = "";
  draft.title = "";
  draft.summary = "";
  draft.body = "";
  draft.status = "draft";
  draft.excludeFromRss = false;
  draft.tags = [];
  tagInput.value = "";
  draft.publishedAt = null;
  draft.hasPublishedAt = false;
  draft.bibliography = "";
  draft.citationStyle = "apa";
  draft.sourceLocale = "";
  draft.translationStatus = "missing";
  draft.translations = undefined;
  draft.updatedAt = "";
  draft.hasUnpublishedDraft = false;
  draft.draftUpdatedAt = null;
  draft.publicPath = "";
  draft.localFilePath = null;
  draft.wechatMeta = null;
  draft.dirty = false;
  wechatPreviewOpen.value = false;
  wechatPreviewFromPublish.value = false;
}

function shortFilename(filePath: string) {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] ?? filePath;
}

function formatShortDate(value?: string | null) {
  if (!value) return "";
  return value.slice(0, 10);
}

function formatDateTimeDisplay(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isSelected(item: StudioPostItem) {
  return hasActiveDoc.value && item.key === activeKey.value;
}

// ---------------------------------------------------------------------------
// Live editor capture, detached saves and local edit history
// ---------------------------------------------------------------------------

/**
 * Pull edits the editor has not emitted yet (its markdown listener is
 * debounced) into `draft`. Call before reading `draft.body` for anything that
 * persists, compares or replaces content.
 */
function syncLiveEditor() {
  if (!hasActiveDoc.value) return;
  const md = crepeRef.value?.takePendingMarkdown({
    docKey: docVersion.value,
    body: draft.body,
  });
  if (typeof md === "string") onCrepeUpdate(md);
}

interface DocSnapshot {
  key: string;
  historyKey: string;
  id: string;
  docId: string;
  siteUrl: string;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  publishedAt: string | null;
  bibliography: string;
  citationStyle: CitationStyle;
  updatedAt: string;
  sourceLocale: string;
  translationStatus: string;
  localFilePath: string | null;
}

function captureDocSnapshot(): DocSnapshot {
  return {
    key: activeKey.value,
    historyKey: activeHistoryKey,
    id: draft.id,
    docId: draft.docId,
    siteUrl: draft.siteUrl,
    targetSites: [...draft.targetSites],
    siteBindings: draft.siteBindings.map((b) => ({ ...b })),
    slug: draft.slug,
    title: draft.title,
    summary: draft.summary,
    body: draft.body,
    status: draft.status,
    excludeFromRss: draft.excludeFromRss,
    tags: [...draft.tags],
    publishedAt: draft.publishedAt,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    updatedAt: draft.updatedAt,
    sourceLocale: draft.sourceLocale,
    translationStatus: draft.translationStatus,
    localFilePath: draft.localFilePath,
  };
}

function buildLocalSavePayload(snap: DocSnapshot, filePath: string | null) {
  return {
    filePath,
    docId: snap.docId || null,
    targetSites: [...snap.targetSites],
    existingBindings: snap.siteBindings.map((b) => ({
      siteUrl: b.siteUrl,
      postId: b.postId,
      slug: b.slug,
      status: b.status,
      publishedAt: b.publishedAt,
      publicPath: b.publicPath,
      updatedAt: b.updatedAt,
    })),
    post: {
      id: snap.id || undefined,
      slug: snap.slug || undefined,
      title: snap.title,
      summary: snap.summary,
      body: snap.body,
      status: snap.status,
      ...(snap.excludeFromRss !== undefined
        ? { excludeFromRss: snap.excludeFromRss }
        : {}),
      tags: [...snap.tags],
      publishedAt: snap.publishedAt,
      bibliography: snap.bibliography,
      citationStyle: snap.citationStyle,
      sourceLocale: snap.sourceLocale || undefined,
      translationStatus: snap.translationStatus,
      updatedAt: snap.updatedAt || undefined,
    },
  };
}

// All editor-originated local writes go through one queue so a slow earlier
// write can never land after (and clobber) a newer one for the same file.
let localSaveChain: Promise<unknown> = Promise.resolve();
// File path each document key was first saved to, so a write queued before the
// first save of a new document returned does not create a second file.
const resolvedPathByKey = new Map<string, string>();

function queueLocalSave(
  build: () => ReturnType<typeof buildLocalSavePayload>,
): Promise<{ filePath: string; id?: string | null; docId?: string | null }> {
  const run = localSaveChain
    .catch(() => {})
    .then(() => window.studio.saveLocalFile(build()));
  localSaveChain = run.catch(() => {});
  return run;
}

/**
 * Persist a document that is no longer (or about to stop being) the active
 * one. Used whenever the active document is replaced while it still holds
 * unsaved edits, so switching can never drop them.
 */
async function persistDetachedSnapshot(snap: DocSnapshot) {
  recordHistory(
    snap.historyKey,
    "edit",
    snap,
    snap.localFilePath,
    snap.siteUrl || null,
  );
  try {
    const res = await queueLocalSave(() =>
      buildLocalSavePayload(
        snap,
        snap.localFilePath ?? resolvedPathByKey.get(snap.key) ?? null,
      ),
    );
    resolvedPathByKey.set(snap.key, res.filePath);
    const finalKey = historyKeyOf(snap.id || res.id || "", res.filePath, snap.key);
    if (finalKey !== snap.historyKey) {
      migrateHistory(
        snap.historyKey,
        finalKey,
        res.filePath,
        snap.siteUrl || null,
      );
    }
    void refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit(
        "toast",
        t("posts.localSaveFailed", {
          title: snap.title || t("common.untitled"),
          error: err instanceof Error ? err.message : String(err),
        }),
        "error",
      );
    }
  }
}

function historyKeyOf(
  id: string,
  localFilePath: string | null,
  key: string,
): string {
  if (id) return `post:${id}`;
  if (localFilePath) return `file:${shortFilename(localFilePath)}`;
  return `new:${key}`;
}

interface HistoryContent {
  title: string;
  summary?: string;
  body: string;
  tags: string[];
  bibliography: string;
  citationStyle: string;
}

const historyOpen = ref(false);
const historyEntries = ref<EditHistoryEntry[]>([]);
let activeHistoryKey = "";

watch(
  [
    showOpenAgentMargin,
    agentThreads,
    activeAgentCommentId,
    docVersion,
    () => draft.body,
  ],
  () => {
    void nextTick().then(scheduleMeasureCommentAnchors);
  },
  { flush: "post" },
);
let historyChain: Promise<unknown> = Promise.resolve();

function queueHistory<T>(task: () => Promise<T>): Promise<T | undefined> {
  const run = historyChain.then(task).catch(() => undefined);
  historyChain = run;
  return run;
}

function currentContent(): HistoryContent {
  return {
    title: draft.title,
    summary: draft.summary,
    body: draft.body,
    tags: [...draft.tags],
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
  };
}

function sameContent(a: HistoryContent, b: HistoryContent) {
  return (
    a.title === b.title &&
    (a.summary ?? "") === (b.summary ?? "") &&
    normalizeBodyForCompare(a.body) === normalizeBodyForCompare(b.body) &&
    a.bibliography === b.bibliography &&
    (a.citationStyle || "apa") === (b.citationStyle || "apa") &&
    a.tags.join("\u0000") === b.tags.join("\u0000")
  );
}

function recordHistory(
  docKey: string,
  reason: EditHistoryReason,
  content: HistoryContent,
  localFilePath: string | null = draft.localFilePath,
  siteUrl: string | null = draft.siteUrl || null,
) {
  if (!docKey) return;
  const entry = {
    reason,
    title: content.title,
    summary: content.summary ?? "",
    body: content.body,
    tags: [...content.tags],
    bibliography: content.bibliography,
    citationStyle: content.citationStyle,
  };
  void queueHistory(async () => {
    const entries = await window.studio.recordEditHistory({
      docKey,
      localFilePath,
      siteUrl,
      entry,
    });
    if (docKey === activeHistoryKey) historyEntries.value = entries;
  });
}

function migrateHistory(
  fromKey: string,
  toKey: string,
  localFilePath: string | null = draft.localFilePath,
  siteUrl: string | null = draft.siteUrl || null,
) {
  if (!fromKey || !toKey || fromKey === toKey) return;
  void queueHistory(async () => {
    const entries = await window.studio.migrateEditHistory({
      fromKey,
      toKey,
      localFilePath,
      siteUrl,
    });
    if (toKey === activeHistoryKey) historyEntries.value = entries;
  });
  if (typeof window.studio?.migrateAgentDoc === "function") {
    void window.studio
      .migrateAgentDoc({
        fromKey,
        toKey,
        localFilePath,
        siteUrl,
      })
      .then(() => {
        if (toKey === activeHistoryKey) {
          agentDocKey.value = toKey;
          void refreshAgentThreadsForActiveDoc();
        }
      })
      .catch(() => {
        if (toKey === activeHistoryKey) {
          agentDocKey.value = toKey;
        }
      });
  } else if (toKey === activeHistoryKey) {
    agentDocKey.value = toKey;
  }
}

async function refreshAgentThreadsForActiveDoc() {
  const key = agentDocKey.value;
  if (!key || typeof window.studio?.listAgentComments !== "function") {
    agentThreads.value = [];
    return;
  }
  try {
    const list = await window.studio.listAgentComments({
      docKey: key,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      currentMarkdown: draft.body,
    });
    if (key === agentDocKey.value) {
      agentThreads.value = list;
    }
  } catch {
    // Non-fatal while unauthenticated or initializing
  }
}

function loadActiveHistory() {
  const key = activeHistoryKey;
  if (!key) return;
  const localFilePath = draft.localFilePath;
  const siteUrl = draft.siteUrl || null;
  void queueHistory(async () => {
    const entries = await window.studio.listEditHistory({
      docKey: key,
      localFilePath,
      siteUrl,
    });
    if (key === activeHistoryKey) historyEntries.value = entries;
  });
}

/** Re-key the active document's history after it gained a file or an id. */
function ensureActiveHistoryKey() {
  if (!hasActiveDoc.value) return;
  const nextKey = historyKeyOf(draft.id, draft.localFilePath, activeKey.value);
  if (nextKey === activeHistoryKey) return;
  const prevKey = activeHistoryKey;
  activeHistoryKey = nextKey;
  if (!prevKey) {
    agentDocKey.value = nextKey;
    return;
  }
  migrateHistory(prevKey, nextKey);
}

function applyHistoryContent(entry: HistoryContent) {
  const bodyChanged = entry.body !== draft.body;
  draft.title = entry.title;
  if (typeof entry.summary === "string") {
    draft.summary = entry.summary;
  }
  draft.body = entry.body;
  draft.tags = [...entry.tags];
  draft.bibliography = entry.bibliography;
  draft.citationStyle = normalizeCitationStyle(
    entry.citationStyle || draft.citationStyle,
  );
  if (bodyChanged) {
    docVersion.value += 1;
    agentDocRevision.value += 1;
  }
  markDirty();
}

function formatHistoryTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const historyReasonLabels = computed<Record<EditHistoryReason, string>>(() => ({
  open: t("posts.historyReason.open"),
  edit: t("posts.historyReason.edit"),
  "before-external": t("posts.historyReason.beforeExternal"),
  "before-bridge": t("posts.historyReason.beforeBridge"),
  "before-agent": t("posts.historyReason.beforeAgent"),
  "before-restore": t("posts.historyReason.beforeRestore"),
  "before-discard": t("posts.historyReason.beforeDiscard"),
  "before-remote": t("posts.historyReason.beforeRemote"),
  "before-close": t("posts.historyReason.beforeClose"),
}));

const historyListDesc = computed(() => [...historyEntries.value].reverse());

const historyPreviewEntry = ref<EditHistoryEntry | null>(null);

function restoreFromPreview() {
  const entry = historyPreviewEntry.value;
  historyPreviewEntry.value = null;
  if (entry) restoreHistoryEntry(entry);
}

function restoreHistoryEntry(entry: EditHistoryEntry) {
  if (!hasActiveDoc.value) return;
  syncLiveEditor();
  const cur = currentContent();
  if (sameContent(entry, cur)) {
    emit("toast", t("posts.historySame"));
    return;
  }
  recordHistory(activeHistoryKey, "before-restore", cur);
  applyHistoryContent(entry);
  historyOpen.value = false;
  emit(
    "toast",
    t("posts.historyRestored", { time: formatHistoryTime(entry.at) }),
  );
}

function toggleHistoryPanel() {
  historyOpen.value = !historyOpen.value;
  if (historyOpen.value) {
    referencesOpen.value = false;
    resolvedHistoryOpen.value = false;
    loadActiveHistory();
  }
}

function toggleReferencesPanel() {
  referencesOpen.value = !referencesOpen.value;
  if (referencesOpen.value) {
    historyOpen.value = false;
    resolvedHistoryOpen.value = false;
  }
}

function toggleResolvedHistoryPanel() {
  resolvedHistoryOpen.value = !resolvedHistoryOpen.value;
  if (resolvedHistoryOpen.value) {
    historyOpen.value = false;
    referencesOpen.value = false;
  }
}

function onOpenSettingsFromHistory() {
  resolvedHistoryOpen.value = false;
  emit("open-agent-settings");
}

function onStartDocCommentFromHistory() {
  resolvedHistoryOpen.value = false;
  startDocumentComment();
}

function startDocumentComment() {
  pendingSelectionAnchor.value = null;
  pendingSelectionTop.value = null;
  activeAgentCommentId.value = null;
  documentComposerOpen.value = true;
  void nextTick().then(scheduleMeasureCommentAnchors);
}

async function onReopenAgentComment(commentId: string) {
  const key = agentDocKey.value;
  if (!key || !commentId || typeof window.studio?.resolveAgentComment !== "function") {
    return;
  }
  try {
    await window.studio.resolveAgentComment({
      docKey: key,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      commentId,
      resolved: false,
      document: {
        title: draft.title,
        summary: draft.summary,
        tags: [...draft.tags],
        body: draft.body,
        docRevision: agentDocRevision.value,
        bibliography: editorBibPool.value,
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
      },
    });
    activeAgentCommentId.value = commentId;
    resolvedHistoryOpen.value = false;
    await refreshAgentThreadsForActiveDoc();
    await nextTick();
    agentPanelRef.value?.refreshActiveDetail(commentId);
    scheduleMeasureCommentAnchors();
  } catch (err) {
    emit(
      "toast",
      err instanceof Error ? err.message : String(err),
      "error",
    );
  }
}

async function onDeleteAgentComment(commentId: string) {
  const key = agentDocKey.value;
  if (!key || !commentId || typeof window.studio?.deleteAgentComment !== "function") {
    return;
  }
  try {
    await window.studio.deleteAgentComment({
      docKey: key,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      commentId,
    });
    if (activeAgentCommentId.value === commentId) {
      activeAgentCommentId.value = null;
    }
    await refreshAgentThreadsForActiveDoc();
  } catch (err) {
    emit(
      "toast",
      err instanceof Error ? err.message : String(err),
      "error",
    );
  }
}

function onCreateSelectionComment(
  anchor: SelectionAnchor,
  viewportTop?: number,
) {
  let rawViewportTop = viewportTop;
  if (typeof rawViewportTop !== "number" && typeof window !== "undefined") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.height > 0 || rect.top > 0) {
        rawViewportTop = rect.top;
      }
    }
  }
  const measureOriginTop = () => {
    const stageEl = documentStageRef.value;
    if (!stageEl) return null;
    const originEl =
      stageEl.querySelector<HTMLElement>(".agent-margin-canvas") ?? stageEl;
    return originEl.getBoundingClientRect().top;
  };
  const initialOriginTop = measureOriginTop();
  pendingSelectionTop.value =
    initialOriginTop !== null && typeof rawViewportTop === "number"
      ? Math.max(0, Math.round(rawViewportTop - initialOriginTop))
      : null;
  documentComposerOpen.value = false;
  pendingSelectionAnchor.value = anchor;
  activeAgentCommentId.value = null;
  void nextTick().then(() => {
    const postOriginTop = measureOriginTop();
    if (postOriginTop !== null && typeof rawViewportTop === "number") {
      pendingSelectionTop.value = Math.max(
        0,
        Math.round(rawViewportTop - postOriginTop),
      );
    }
    scheduleMeasureCommentAnchors();
  });
}

function onSelectEditorComment(commentId: string) {
  if (commentId === PENDING_SELECTION_ANCHOR_ID) return;
  pendingSelectionAnchor.value = null;
  pendingSelectionTop.value = null;
  documentComposerOpen.value = false;
  activeAgentCommentId.value = commentId;
}

function onScrollToAgentAnchor(commentId: string) {
  resolvedHistoryOpen.value = false;
  const ok = sourceMode.value
    ? sourceEditorRef.value?.scrollToComment(commentId)
    : crepeRef.value?.scrollToComment(commentId);
  if (!ok) {
    emit("toast", t("posts.anchorNotFound"), "error");
  }
}

const pendingAnchorUpdates = new Map<string, CommentAnchorUpdate>();
let pendingAnchorDocKey = "";
let anchorSyncTimer: ReturnType<typeof setTimeout> | null = null;

function clonePlainAnchor(anchor: SelectionAnchor): SelectionAnchor {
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

function cancelPendingAgentAnchors() {
  if (anchorSyncTimer) {
    clearTimeout(anchorSyncTimer);
    anchorSyncTimer = null;
  }
  pendingAnchorUpdates.clear();
  pendingAnchorDocKey = "";
}

function flushPendingAgentAnchors() {
  if (anchorSyncTimer) {
    clearTimeout(anchorSyncTimer);
    anchorSyncTimer = null;
  }
  if (pendingAnchorUpdates.size === 0) return;
  const docKey = pendingAnchorDocKey || agentDocKey.value;
  const updates = [...pendingAnchorUpdates.values()].map((u) => ({
    commentId: u.commentId,
    anchor: clonePlainAnchor(u.anchor),
    anchorStatus: u.anchorStatus,
  }));
  pendingAnchorUpdates.clear();
  pendingAnchorDocKey = "";
  if (
    !docKey ||
    typeof window.studio?.updateAgentCommentAnchors !== "function"
  ) {
    return;
  }
  void window.studio
    .updateAgentCommentAnchors({
      docKey,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      updates,
    })
    .catch(() => {});
}

function onEditorCommentAnchorsChanged(updates: CommentAnchorUpdate[]) {
  if (!hasActiveDoc.value || updates.length === 0) return;
  const currentDocKey = agentDocKey.value;
  if (
    pendingAnchorDocKey &&
    currentDocKey &&
    pendingAnchorDocKey !== currentDocKey
  ) {
    flushPendingAgentAnchors();
  }
  pendingAnchorDocKey = currentDocKey;

  const byId = new Map<string, CommentAnchorUpdate>();
  for (const u of updates) {
    const plain: CommentAnchorUpdate = {
      commentId: u.commentId,
      anchor: clonePlainAnchor(u.anchor),
      anchorStatus: u.anchorStatus,
    };
    if (u.commentId === PENDING_SELECTION_ANCHOR_ID) {
      if (plain.anchorStatus === "attached") {
        pendingSelectionAnchor.value = plain.anchor;
      }
      continue;
    }
    byId.set(u.commentId, plain);
    pendingAnchorUpdates.set(u.commentId, plain);
    agentPanelRef.value?.syncLocalAnchor(
      u.commentId,
      plain.anchor,
      u.anchorStatus,
    );
  }

  agentThreads.value = agentThreads.value.map((t) => {
    const hit = byId.get(t.id);
    return hit
      ? { ...t, anchor: hit.anchor, anchorStatus: hit.anchorStatus }
      : t;
  });

  if (byId.size > 0) {
    void nextTick().then(scheduleMeasureCommentAnchors);
  }

  if (anchorSyncTimer) clearTimeout(anchorSyncTimer);
  anchorSyncTimer = setTimeout(() => {
    flushPendingAgentAnchors();
  }, 250);
}

async function onApplyAgentProposal(payload: {
  commentId: string;
  proposal: AgentEditProposal;
  resolveAfter?: boolean;
}) {
  if (!hasActiveDoc.value) return;
  syncLiveEditor();
  const prevBody = draft.body;
  const res = applyMarkdownEditProposal(prevBody, payload.proposal);
  if (!res.ok) {
    await window.studio
      .updateAgentProposalStatus({
        docKey: agentDocKey.value,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
        commentId: payload.commentId,
        proposalId: payload.proposal.id,
        status: "outdated",
      })
      .catch(() => {});
    agentPanelRef.value?.refreshActiveDetail();
    void refreshAgentThreadsForActiveDoc();
    emit("toast", res.message, "error");
    return;
  }

  cancelPendingAgentAnchors();
  recordHistory(activeHistoryKey, "before-agent", currentContent());
  if (payload.proposal.bibtex && payload.proposal.bibtex.trim()) {
    await applyIncrementalBibMutation({
      action: "upsert",
      bibtex: payload.proposal.bibtex,
    });
  }
  const finalBody = applyBodyPatchInPlace(res.nextBody);
  cancelPendingAgentAnchors();
  syncCitedBibliography(finalBody);
  agentDocRevision.value += 1;
  markDirty();

  await window.studio
    .updateAgentProposalStatus({
      docKey: agentDocKey.value,
      localFilePath: draft.localFilePath,
      siteUrl: draft.siteUrl || null,
      commentId: payload.commentId,
      proposalId: payload.proposal.id,
      status: "accepted",
      appliedEdit: {
        prevBody,
        nextBody: finalBody,
        startOffset: res.startOffset,
        endOffset: res.endOffset,
        replacement: payload.proposal.replacement,
      },
    })
    .catch(() => {});

  if (payload.resolveAfter) {
    await window.studio
      .resolveAgentComment({
        docKey: agentDocKey.value,
        localFilePath: draft.localFilePath,
        siteUrl: draft.siteUrl || null,
        commentId: payload.commentId,
        resolved: true,
        document: {
          title: draft.title,
          summary: draft.summary,
          tags: [...draft.tags],
          body: draft.body,
          docRevision: agentDocRevision.value,
          bibliography: editorBibPool.value,
          postId: draft.id || null,
          localFilePath: draft.localFilePath,
          siteUrl: draft.siteUrl || null,
        },
      })
      .catch(() => {});
    if (activeAgentCommentId.value === payload.commentId) {
      activeAgentCommentId.value = null;
    }
    emit("toast", t("posts.proposalAppliedResolved"));
  } else {
    emit("toast", t("posts.proposalApplied"));
  }

  await refreshAgentThreadsForActiveDoc();
  agentPanelRef.value?.refreshActiveDetail();
  scheduleMeasureCommentAnchors();
}

function resolveEffectiveTargetSites(item: {
  targetSites?: string[];
  siteBindings?: PostSiteBinding[];
  siteUrl?: string | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string | null) => {
    if (!raw) return;
    if (!seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
  };
  for (const url of item.targetSites ?? []) add(url);
  for (const b of item.siteBindings ?? []) add(b.siteUrl);
  add(item.siteUrl ?? null);
  return out;
}

function loadDraftFromItem(
  item: StudioPostItem,
  options: { discardOutgoing?: boolean } = {},
) {
  flushPendingAgentAnchors();
  // Never let a document switch drop unsaved edits of the outgoing document,
  // whoever triggered the switch and however slow the save in flight is.
  if (hasActiveDoc.value && !options.discardOutgoing) {
    syncLiveEditor();
    if (draft.dirty) {
      void persistDetachedSnapshot(captureDocSnapshot());
    }
  }
  docSession += 1;
  historyPreviewEntry.value = null;
  clearTimers();
  sitePickerOpen.value = false;
  contextMenu.value = null;
  publishModalOpen.value = false;
  publishModalTarget.value = null;
  publishModalResults.value = null;
  wechatPreviewOpen.value = false;
  wechatPreviewFromPublish.value = false;
  savePendingAfterFlight = false;
  hasActiveDoc.value = true;
  activeKey.value = item.key;
  const status = item.status ?? "draft";
  const staged = isLiveStatus(status) ? item.draft : null;
  const effectiveTitle = staged ? staged.title : (item.title ?? "");
  const effectiveSummary =
    staged && typeof staged.summary === "string"
      ? staged.summary
      : (item.summary ?? "");
  const effectiveBody = staged ? staged.body : (item.body ?? "");
  const effectiveTags = staged ? staged.tags : (item.tags ?? []);
  const effectivePublishedAt = staged
    ? staged.publishedAt
    : (item.publishedAt ?? null);
  const effectiveBib =
    staged && typeof staged.bibliography === "string"
      ? staged.bibliography
      : (item.bibliography ?? "");
  const effectiveStyle = normalizeCitationStyle(
    staged?.citationStyle !== undefined
      ? staged.citationStyle
      : item.citationStyle,
  );
  const bindings = (item.siteBindings ?? []).map((b) => ({ ...b }));
  const targetSites = resolveEffectiveTargetSites(item);

  draft.id = item.id ?? bindings[0]?.postId ?? "";
  draft.docId = item.docId ?? "";
  draft.siteUrl = item.siteUrl ?? bindings[0]?.siteUrl ?? "";
  draft.siteBindings = bindings;
  draft.targetSites = targetSites;
  draft.slug = item.slug ?? bindings[0]?.slug ?? "";
  draft.title = effectiveTitle;
  draft.summary = effectiveSummary;
  draft.body = effectiveBody;
  draft.status = status;
  draft.excludeFromRss = Boolean(item.excludeFromRss);
  draft.tags = [...effectiveTags];
  tagInput.value = "";
  draft.publishedAt = effectivePublishedAt;
  draft.hasPublishedAt = false;
  draft.bibliography = effectiveBib;
  draft.citationStyle = effectiveStyle;
  draft.sourceLocale = item.sourceLocale ?? "";
  draft.translationStatus = item.translationStatus ?? "missing";
  draft.translations = item.translations;
  draft.updatedAt = item.updatedAt ?? "";
  draft.hasUnpublishedDraft = itemHasLiveUnpublishedDraft({
    status,
    draft: item.draft,
    hasDraft: item.hasDraft,
    syncState: item.syncState,
    siteBindings: bindings,
  });
  draft.draftUpdatedAt = item.draftUpdatedAt ?? staged?.updatedAt ?? null;
  draft.publicPath = item.publicPath ?? bindings[0]?.publicPath ?? "";
  draft.localFilePath = item.localFilePath ?? null;
  draft.wechatMeta = item.wechatMeta ?? null;
  draft.dirty = false;
  externalNotice.value = null;
  citationStats.value = {
    citedCounts: {},
    missingKeys: [],
    referenceHtmls: [],
    referenceLayout: "plain",
  };
  docVersion.value += 1;
  activeHistoryKey = historyKeyOf(draft.id, draft.localFilePath, item.key);
  agentDocKey.value = activeHistoryKey;
  agentDocRevision.value = 1;
  activeAgentCommentId.value = null;
  pendingSelectionAnchor.value = null;
  pendingSelectionTop.value = null;
  documentComposerOpen.value = false;
  historyEntries.value = [];
  recordHistory(activeHistoryKey, "open", currentContent());
  loadActiveHistory();
  void refreshAgentThreadsForActiveDoc();
  candidateBib.value = "";
  void loadBibPoolForActiveDoc();
  void loadZoteroBindingForActiveDoc();
}

function scheduleAutoSave() {
  if (!hasActiveDoc.value) return;
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    void flushAutoSave();
  }, 600);
}

function canAutoSyncStatus(
  status: PostStatus,
  id: string,
  hasBindings = draft.siteBindings.length > 0 || draft.targetSites.length > 0,
) {
  return hasBindings && canAutoSyncPostStatus(status, id);
}

function scheduleAutoSync() {
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  if (
    !hasActiveDoc.value ||
    !canAutoSyncStatus(
      draft.status,
      draft.id,
      draft.siteBindings.length > 0 || draft.targetSites.length > 0,
    )
  ) {
    syncPending.value = false;
    return;
  }
  syncPending.value = true;
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    void syncCurrentDraft();
  }, 1200);
}

function getEligibleWechatAutoSyncSiteUrls(): string[] {
  if (!hasActiveDoc.value || !draft.title.trim()) return [];
  const sitesByUrl = new Map(props.config.sites.map((s) => [s.url, s]));
  const out: string[] = [];
  for (const b of draft.siteBindings) {
    if (!isWechatSiteUrl(b.siteUrl)) continue;
    if (/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId ?? ""))) {
      continue;
    }
    const kind =
      b.remoteKind ?? (b.status === "published" ? "published" : "draft");
    if (kind !== "draft") continue;
    const site = sitesByUrl.get(b.siteUrl);
    if (!site || site.authType === "none") continue;
    if (site.wechat?.autoSyncDraft === false) continue;
    out.push(b.siteUrl);
  }
  return out;
}

function captureActiveWechatSyncSnapshot() {
  const siteUrls = getEligibleWechatAutoSyncSiteUrls();
  if (siteUrls.length === 0) return null;
  return {
    session: docSession,
    docId: draft.docId || null,
    localFilePath: draft.localFilePath,
    title: draft.title.trim(),
    summary: draft.summary,
    body: draft.body,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    wechatMeta: toPlainWechatMeta(draft.wechatMeta),
    existingBindings: draft.siteBindings.map((b) => ({ ...b })),
    originSiteUrl: activePrimarySiteUrl.value || draft.siteUrl || null,
    siteUrls,
  };
}

function scheduleWechatAutoSync() {
  if (wechatAutoSyncTimer) clearTimeout(wechatAutoSyncTimer);
  const eligibleUrls = getEligibleWechatAutoSyncSiteUrls();
  if (!hasActiveDoc.value || eligibleUrls.length === 0) {
    return;
  }
  wechatAutoSyncTimer = setTimeout(() => {
    wechatAutoSyncTimer = null;
    void syncWechatDraftsNow({ silent: true });
  }, WECHAT_AUTO_SYNC_DEBOUNCE_MS);
}

function flushPendingWechatAutoSyncOnSwitch() {
  if (!wechatAutoSyncTimer) return;
  clearTimeout(wechatAutoSyncTimer);
  wechatAutoSyncTimer = null;
  const snapshot = captureActiveWechatSyncSnapshot();
  if (snapshot) {
    void syncWechatDraftsNow({ silent: true, snapshot });
  }
}

function markDirty() {
  draft.dirty = true;
  const hasLiveBlogBinding = draft.siteBindings.some(
    (b) => !isWechatSiteUrl(b.siteUrl) && isLiveStatus(b.status),
  );
  if (
    hasLiveBlogBinding ||
    (draft.siteBindings.length === 0 &&
      isLiveStatus(draft.status) &&
      !isWechatSiteUrl(draft.siteUrl))
  ) {
    draft.hasUnpublishedDraft = true;
  }
  editSeq += 1;
  scheduleAutoSave();
}

function commitBodyEdit(markdown: string) {
  draft.body = markdown;
  syncCitedBibliography(markdown);
  agentDocRevision.value += 1;
  markDirty();
  if (
    hasActiveDoc.value &&
    agentDocKey.value &&
    agentThreads.value.some((t) => t.isStreaming)
  ) {
    void window.studio
      .syncAgentLiveDocument?.({
        docKey: agentDocKey.value,
        document: {
          title: draft.title,
          summary: draft.summary,
          tags: [...draft.tags],
          body: draft.body,
          docRevision: agentDocRevision.value,
          bibliography: editorBibPool.value,
          postId: draft.id || null,
          localFilePath: draft.localFilePath,
          siteUrl: draft.siteUrl || null,
        },
      })
      .catch(() => {});
  }
}

function onCrepeUpdate(markdown: string) {
  if (markdown === draft.body) return;
  // The editor re-serialises what it loads: CRLF from imported posts comes back
  // as LF, trailing blank lines go. That is not an edit, and marking it dirty
  // used to stage an empty draft on every published post merely opened.
  if (
    normalizeBodyForCompare(markdown) === normalizeBodyForCompare(draft.body)
  ) {
    draft.body = markdown;
    return;
  }
  commitBodyEdit(markdown);
}

function onSourceMarkdownUpdate(markdown: string) {
  if (markdown === draft.body) return;
  commitBodyEdit(markdown);
}

function toggleSourceMode() {
  if (!hasActiveDoc.value) return;
  if (!sourceMode.value) {
    syncLiveEditor();
    sourceMode.value = true;
    void nextTick().then(() => {
      sourceEditorRef.value?.focus();
      scheduleMeasureCommentAnchors();
    });
  } else {
    sourceMode.value = false;
    void nextTick().then(scheduleMeasureCommentAnchors);
  }
}

function syncFindMatches(scrollToActive: boolean) {
  if (!findOpen.value || !hasActiveDoc.value) {
    crepeRef.value?.clearFindState?.();
    sourceEditorRef.value?.clearFindState?.();
    findTotal.value = 0;
    findActiveIndex.value = -1;
    return;
  }
  const activeIdx = findActiveIndex.value < 0 ? 0 : findActiveIndex.value;
  const res = sourceMode.value
    ? sourceEditorRef.value?.setFindState?.({
        query: findQuery.value,
        caseSensitive: findCaseSensitive.value,
        activeIndex: activeIdx,
        scrollToActive,
      })
    : crepeRef.value?.setFindState?.({
        query: findQuery.value,
        caseSensitive: findCaseSensitive.value,
        activeIndex: activeIdx,
        scrollToActive,
      });
  findTotal.value = res?.total ?? 0;
  findActiveIndex.value = res?.activeIndex ?? -1;
}

function onCrepeReady() {
  if (findOpen.value) {
    syncFindMatches(false);
  }
}

function openFindBar() {
  if (
    !hasActiveDoc.value ||
    publishModalOpen.value ||
    wechatPreviewOpen.value ||
    historyPreviewEntry.value
  ) {
    return;
  }
  const selected = (
    sourceMode.value
      ? sourceEditorRef.value?.getSelectedText?.()
      : crepeRef.value?.getSelectedText?.()
  )?.trim();
  if (selected && !selected.includes("\n") && selected.length <= 120) {
    findQuery.value = selected;
    findActiveIndex.value = 0;
  }
  findOpen.value = true;
  void nextTick().then(() => {
    findBarRef.value?.focusAndSelect();
    syncFindMatches(true);
  });
}

function stepFindMatch(delta: number) {
  if (!findOpen.value) return;
  if (findTotal.value <= 0) {
    syncFindMatches(true);
    return;
  }
  findActiveIndex.value = wrapMatchIndex(
    findActiveIndex.value,
    findTotal.value,
    delta,
  );
  syncFindMatches(true);
}

function closeFindBar(restoreEditorFocus = true) {
  if (!findOpen.value) return;
  findOpen.value = false;
  findTotal.value = 0;
  findActiveIndex.value = -1;
  crepeRef.value?.clearFindState?.();
  sourceEditorRef.value?.clearFindState?.();
  if (restoreEditorFocus) {
    void nextTick().then(() => {
      if (sourceMode.value) {
        sourceEditorRef.value?.focus?.();
      } else {
        crepeRef.value?.focus?.();
      }
    });
  }
}

watch([findQuery, findCaseSensitive], () => {
  if (!findOpen.value) return;
  findActiveIndex.value = 0;
  syncFindMatches(true);
});

watch(
  () => draft.body,
  () => {
    if (!findOpen.value) return;
    void nextTick(() => syncFindMatches(false));
  },
);

watch(sourceMode, () => {
  if (!findOpen.value) return;
  void nextTick(() => syncFindMatches(false));
});

watch(activeKey, () => {
  if (findOpen.value) {
    closeFindBar(false);
  }
});

function commitTagInput() {
  const raw = tagInput.value;
  if (!raw.trim()) {
    tagInput.value = "";
    return;
  }
  const parts = raw
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
  let changed = false;
  for (const tag of parts) {
    if (!draft.tags.includes(tag)) {
      draft.tags.push(tag);
      changed = true;
    }
  }
  tagInput.value = "";
  if (changed) {
    markDirty();
  }
}

function onTagKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Enter" || event.key === "," || event.key === "，") {
    event.preventDefault();
    commitTagInput();
    return;
  }
  if (event.key === "Backspace" && !tagInput.value && draft.tags.length > 0) {
    draft.tags.pop();
    markDirty();
  }
}

function removeTag(tag: string) {
  const idx = draft.tags.indexOf(tag);
  if (idx >= 0) {
    draft.tags.splice(idx, 1);
    markDirty();
  }
}

function buildActivePublishTarget(): PublishTarget {
  commitTagInput();
  syncLiveEditor();
  syncCitedBibliography(draft.body);
  const currentBody = draft.body;
  return {
    isActive: true,
    docId: draft.docId || null,
    id: draft.id || undefined,
    siteUrl: draft.siteUrl || null,
    targetSites: [...draft.targetSites],
    siteBindings: draft.siteBindings.map((b) => ({ ...b })),
    title: draft.title,
    summary: draft.summary,
    body: currentBody,
    status: draft.status,
    excludeFromRss: draft.excludeFromRss,
    tags: [...draft.tags],
    publishedAt: draft.publishedAt,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    hasUnpublishedDraft: draft.hasUnpublishedDraft,
    localFilePath: draft.localFilePath,
    wechatMeta: toPlainWechatMeta(draft.wechatMeta),
  };
}

function validateTargetForPublish(target: {
  title: string;
  body: string;
}): boolean {
  if (!target.title.trim()) {
    emit("toast", t("posts.needTitle"), "error");
    return false;
  }
  if (!target.body.trim()) {
    emit("toast", t("posts.needBody"), "error");
    return false;
  }
  return true;
}

function bindingForSite(siteUrl: string): PostSiteBinding | undefined {
  return draft.siteBindings.find((b) => b.siteUrl === siteUrl);
}

function isBoundToSite(siteUrl: string): boolean {
  return draft.siteBindings.some((b) => b.siteUrl === siteUrl);
}

function isTargetOrBoundSite(siteUrl: string): boolean {
  return isBoundToSite(siteUrl) || draft.targetSites.includes(siteUrl);
}

async function bindSiteToDraft(siteUrl: string) {
  if (busySiteUrls[siteUrl] || pushingRemote.value) return;
  if (isBoundToSite(siteUrl)) return;
  const siteMeta = props.config.sites.find((s) => s.url === siteUrl);
  if (siteMeta?.authType === "none") {
    emit("toast", t("posts.pleaseSignIn", { site: siteDisplayForUrl(siteUrl) }), "error");
    return;
  }

  if (!draft.targetSites.includes(siteUrl)) {
    draft.targetSites = [...draft.targetSites, siteUrl];
  }
  busySiteUrls[siteUrl] = "binding";
  const docSessionSnap = docSession;
  const keySnap = activeKey.value;
  const sentSeq = editSeq;
  const sentBody = draft.body;

  const task = (async () => {
    try {
      await flushAutoSave();
      if (!hasActiveDoc.value || docSession !== docSessionSnap) return;

      let wechatPayload:
        | { html: string; plainText?: string; meta?: PostWechatMeta | null }
        | undefined;
      const originBlogUrl = resolveOriginBlogSiteUrl(
        draft.siteUrl,
        draft.siteBindings,
      );
      if (isWechatSiteUrl(siteUrl)) {
        const rendered = await renderStudioPostForWechat({
          title: draft.title.trim(),
          body: draft.body,
          bibliography: draft.bibliography,
          citationStyle: draft.citationStyle,
          baseUrl: originBlogUrl,
          theme: resolveWechatThemeForSites(draft.wechatMeta, [siteUrl]),
          footnoteLinks: draft.wechatMeta?.footnoteLinks ?? true,
          includeTitleHeading: false,
          inlineLocalImages: false,
        });
        wechatPayload = {
          html: rendered.html,
          plainText: rendered.plainText,
          meta: toPlainWechatMeta(draft.wechatMeta),
        };
      }

      const res = await window.studio.bindPostSite({
        docId: draft.docId || null,
        localFilePath: draft.localFilePath,
        siteUrl,
        title: draft.title.trim(),
        summary: draft.summary,
        body: draft.body,
        tags: [...draft.tags],
        publishedAt: draft.publishedAt,
        bibliography: draft.bibliography,
        citationStyle: draft.citationStyle,
        existingBindings: draft.siteBindings.map((b) => ({
          siteUrl: b.siteUrl,
          postId: b.postId,
          slug: b.slug,
          status: b.status,
          publishedAt: b.publishedAt,
          publicPath: b.publicPath,
          updatedAt: b.updatedAt,
        })),
        originSiteUrl: originBlogUrl,
        ...(wechatPayload ? { wechatPayload } : {}),
      });

      if (!hasActiveDoc.value || docSession !== docSessionSnap) return;
      draft.docId = res.docId ?? "";
      draft.localFilePath = res.localFilePath || draft.localFilePath;
      draft.targetSites = resolveEffectiveTargetSites({
        targetSites: res.targetSites,
        siteBindings: res.siteBindings,
        siteUrl: draft.siteUrl,
      });
      draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
      if (!draft.id && draft.siteBindings[0]?.postId) {
        draft.id = draft.siteBindings[0].postId;
      }
      if (!draft.siteUrl && draft.siteBindings[0]?.siteUrl) {
        draft.siteUrl = draft.siteBindings[0].siteUrl;
      }
      if (!draft.slug && draft.siteBindings[0]?.slug) {
        draft.slug = draft.siteBindings[0].slug;
      }
      const nextKey = draft.docId ? `doc:${draft.docId}` : keySnap;
      activeKey.value = nextKey;
      if (draft.localFilePath) {
        resolvedPathByKey.set(nextKey, draft.localFilePath);
      }

      if (res.rewrittenBody && editSeq === sentSeq && draft.body === sentBody) {
        recordHistory(activeHistoryKey, "before-remote", currentContent());
        draft.body = res.rewrittenBody;
        if (editSeq === sentSeq) {
          draft.dirty = false;
        }
      }

      if (draft.localFilePath) {
        upsertLocalPostInList(
          {
            ...captureDocSnapshot(),
            id: draft.id,
            docId: draft.docId || null,
            siteUrl: draft.siteUrl || null,
            targetSites: [...draft.targetSites],
            siteBindings: draft.siteBindings.map((b) => ({ ...b })),
            updatedAt: new Date().toISOString(),
            publicPath: draft.publicPath,
            translationStatus: draft.translationStatus,
            translations: draft.translations,
            sourceLocale: draft.sourceLocale,
            activeKeySnap: keySnap,
          },
          draft.localFilePath,
          res.ok ? (editSeq !== sentSeq ? "modified" : "synced") : "modified",
        );
      }

      if (!res.ok) {
        if (res.offline) {
          updateSiteReachability(siteUrl, false, res.error ?? "offline");
          emit(
            "toast",
            t("posts.bindOffline", { site: siteDisplayForUrl(siteUrl) }),
          );
        } else {
          emit("toast", res.error || t("posts.bindFailed"), "error");
        }
      } else {
        updateSiteReachability(siteUrl, true);
        if ((res.uploadedImageCount ?? 0) > 0) {
          emit(
            "toast",
            t("posts.bindSuccessImages", {
              count: res.uploadedImageCount ?? 0,
              site: siteDisplayForUrl(siteUrl),
            }),
          );
        } else if (!res.alreadyBound) {
          emit("toast", t("posts.bindSuccess", { site: siteDisplayForUrl(siteUrl) }));
        }
      }

      if (editSeq !== sentSeq) {
        draft.dirty = true;
        scheduleAutoSave();
      }
    } catch (err) {
      if (hasActiveDoc.value && docSession === docSessionSnap && !isBoundToSite(siteUrl)) {
        draft.targetSites = draft.targetSites.filter((u) => u !== siteUrl);
      }
      if (!isAuthError(err)) {
        emit("toast", err instanceof Error ? err.message : String(err), "error");
      }
    } finally {
      delete busySiteUrls[siteUrl];
    }
  })();

  await trackSiteOp(task);
  void refreshList(true, true);
}

async function requestUnbindSite(
  siteUrl: string,
  options?: { confirmAlways?: boolean; skipConfirm?: boolean },
) {
  if (busySiteUrls[siteUrl] || pushingRemote.value) return;
  const binding = bindingForSite(siteUrl);
  if (!options?.skipConfirm && binding) {
    if (isLiveStatus(binding.status)) {
      if (
        !window.confirm(
          t("posts.unbindConfirmPublished", { site: siteDisplayForUrl(siteUrl) }),
        )
      ) {
        return;
      }
    } else if (options?.confirmAlways) {
      if (
        !window.confirm(
          t("posts.unbindConfirmDraft", { site: siteDisplayForUrl(siteUrl) }),
        )
      ) {
        return;
      }
    }
  }

  busySiteUrls[siteUrl] = "unbinding";
  const docSessionSnap = docSession;
  const keySnap = activeKey.value;
  const sentSeq = editSeq;

  const task = (async () => {
    try {
      await flushAutoSave();
      if (!hasActiveDoc.value || docSession !== docSessionSnap) return;

      const res = await window.studio.unbindPostSite({
        docId: draft.docId || null,
        localFilePath: draft.localFilePath,
        siteUrl,
        postId: binding?.postId ?? null,
        existingBindings: draft.siteBindings.map((b) => ({
          siteUrl: b.siteUrl,
          postId: b.postId,
          slug: b.slug,
          status: b.status,
          publishedAt: b.publishedAt,
          publicPath: b.publicPath,
          updatedAt: b.updatedAt,
        })),
      });

      if (!hasActiveDoc.value || docSession !== docSessionSnap) return;
      if (!res.ok) {
        emit("toast", res.error || t("posts.unbindFailed"), "error");
        return;
      }

      const prevHistoryKey = activeHistoryKey;
      draft.docId = res.docId ?? "";
      draft.localFilePath = res.localFilePath;
      draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
      const primary = draft.siteBindings[0];
      draft.id = primary?.postId ?? "";
      draft.siteUrl = primary?.siteUrl ?? "";
      draft.slug = primary?.slug ?? "";
      draft.publicPath = primary?.publicPath ?? "";
      draft.status = res.status ?? primary?.status ?? "draft";
      draft.excludeFromRss = Boolean(primary?.excludeFromRss);
      draft.publishedAt = res.publishedAt ?? primary?.publishedAt ?? null;
      draft.targetSites = resolveEffectiveTargetSites({
        targetSites: res.targetSites,
        siteBindings: res.siteBindings,
        siteUrl: draft.siteUrl,
      });
      if (!isLiveStatus(draft.status)) {
        draft.hasUnpublishedDraft = false;
        draft.draftUpdatedAt = null;
      }

      const nextKey = draft.docId
        ? `doc:${draft.docId}`
        : draft.localFilePath
          ? `local:${draft.localFilePath}`
          : keySnap;
      activeKey.value = nextKey;
      if (draft.localFilePath) {
        resolvedPathByKey.set(nextKey, draft.localFilePath);
      }

      const nextHistoryKey = historyKeyOf(
        draft.id,
        draft.localFilePath,
        nextKey,
      );
      if (nextHistoryKey !== prevHistoryKey) {
        migrateHistory(
          prevHistoryKey,
          nextHistoryKey,
          draft.localFilePath,
          draft.siteUrl || null,
        );
      } else {
        ensureActiveHistoryKey();
      }

      if (
        res.previousLocalFilePath &&
        res.localFilePath &&
        res.previousLocalFilePath !== res.localFilePath
      ) {
        if (draft.id) {
          if (zoteroBinding.value) {
            void window.studio
              .migrateZoteroBinding({
                fromLocalFilePath: res.previousLocalFilePath,
                toPostId: draft.id,
                siteUrl: draft.siteUrl || null,
              })
              .catch(() => {});
          }
          void window.studio
            .migrateBibPool({
              fromLocalFilePath: res.previousLocalFilePath,
              toPostId: draft.id,
              siteUrl: draft.siteUrl || null,
            })
            .catch(() => {});
        } else {
          if (zoteroBinding.value) {
            void window.studio
              .setZoteroBinding({
                postId: null,
                localFilePath: res.localFilePath,
                siteUrl: null,
                binding: toPlainZoteroBinding(zoteroBinding.value),
              })
              .catch(() => {});
          }
          if (candidateBib.value.trim()) {
            persistBibPool(candidateBib.value);
          }
        }
      }

      if (draft.localFilePath) {
        upsertLocalPostInList(
          {
            ...captureDocSnapshot(),
            id: draft.id,
            docId: draft.docId || null,
            siteUrl: draft.siteUrl || null,
            targetSites: [...draft.targetSites],
            siteBindings: draft.siteBindings.map((b) => ({ ...b })),
            updatedAt: new Date().toISOString(),
            publicPath: draft.publicPath,
            translationStatus: draft.translationStatus,
            translations: draft.translations,
            sourceLocale: draft.sourceLocale,
            activeKeySnap: keySnap,
          },
          draft.localFilePath,
          draft.siteBindings.length > 0 ? "synced" : "local-only",
        );
      }

      if (editSeq !== sentSeq) {
        draft.dirty = true;
        scheduleAutoSave();
      }

      if (!binding) {
        emit("toast", t("posts.unboundCanceled", { site: siteDisplayForUrl(siteUrl) }));
      } else if (isLiveStatus(binding.status)) {
        emit(
          "toast",
          t("posts.unboundPublished", { site: siteDisplayForUrl(siteUrl) }),
        );
      } else {
        emit(
          "toast",
          t("posts.unboundDraft", { site: siteDisplayForUrl(siteUrl) }),
        );
      }
    } catch (err) {
      if (!isAuthError(err)) {
        emit("toast", err instanceof Error ? err.message : String(err), "error");
      }
    } finally {
      delete busySiteUrls[siteUrl];
    }
  })();

  await trackSiteOp(task);
  void refreshList(true, true);
}

function toggleSiteBinding(siteUrl: string) {
  if (isTargetOrBoundSite(siteUrl)) {
    void requestUnbindSite(siteUrl);
  } else {
    void bindSiteToDraft(siteUrl);
  }
}

function onAddSiteFromPicker() {
  addSiteSource = "picker";
  sitePickerOpen.value = false;
  emit("add-site");
}

function onAddSiteFromModal(initial?: {
  url?: string;
  username?: string;
}) {
  addSiteSource = "modal";
  emit("add-site", initial);
}

watch(
  () => props.recentlyAddedSiteSeq,
  (nextSeq, prevSeq) => {
    if (!nextSeq || nextSeq === prevSeq) return;
    const url = props.recentlyAddedSiteUrl;
    if (!url) return;
    if (addSiteSource === "picker" && hasActiveDoc.value && !publishModalOpen.value) {
      if (!isTargetOrBoundSite(url)) {
        void bindSiteToDraft(url);
      }
    }
    addSiteSource = null;
  },
);

function openPostContextMenu(event: MouseEvent, item: StudioPostItem) {
  sitePickerOpen.value = false;
  const menuW = 240;
  const menuH = 260;
  const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuW));
  const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuH));
  contextMenu.value = { x, y, item };
  void nextTick(() => {
    const el = contextMenuRef.value;
    if (!el || !contextMenu.value) return;
    const rect = el.getBoundingClientRect();
    const clampedX = Math.max(
      8,
      Math.min(contextMenu.value.x, window.innerWidth - rect.width - 8),
    );
    const clampedY = Math.max(
      8,
      Math.min(contextMenu.value.y, window.innerHeight - rect.height - 8),
    );
    if (clampedX !== contextMenu.value.x || clampedY !== contextMenu.value.y) {
      contextMenu.value = { ...contextMenu.value, x: clampedX, y: clampedY };
    }
  });
}

function closeContextMenu() {
  contextMenu.value = null;
}

async function resolvePublishTarget(
  item: StudioPostItem,
): Promise<PublishTarget> {
  if (isSelected(item)) {
    return buildActivePublishTarget();
  }
  if (
    item.localFilePath &&
    (item.syncState === "modified" || item.syncState === "local-only")
  ) {
    try {
      const local = await window.studio.readLocalFile(item.localFilePath);
      const localStatus = local.status ?? item.status;
      return {
        isActive: false,
        docId: item.docId ?? null,
        id: local.id ?? item.id,
        siteUrl: item.siteUrl,
        targetSites: resolveEffectiveTargetSites(item),
        siteBindings: (item.siteBindings ?? []).map((b) => ({ ...b })),
        title: local.title ?? item.title,
        summary: local.summary ?? item.summary ?? "",
        body: local.body,
        status: localStatus,
        excludeFromRss: Boolean(item.excludeFromRss),
        tags: [...(local.tags ?? item.tags)],
        publishedAt: local.publishedAt ?? item.publishedAt ?? null,
        bibliography: local.bibliography ?? item.bibliography ?? "",
        citationStyle: normalizeCitationStyle(
          local.citationStyle ?? item.citationStyle,
        ),
        hasUnpublishedDraft: isLiveStatus(localStatus),
        localFilePath: item.localFilePath,
        wechatMeta: toPlainWechatMeta(item.wechatMeta),
      };
    } catch {
      // Fallback to item snapshot
    }
  }
  if (
    item.id &&
    item.siteUrl &&
    item.siteBindings.length <= 1 &&
    remoteOkForSite(item.siteUrl)
  ) {
    try {
      const fresh = await window.studio.getPost({
        siteUrl: item.siteUrl,
        id: item.id,
      });
      if (fresh) {
        const staged = isLiveStatus(fresh.status) ? fresh.draft : null;
        return {
          isActive: false,
          docId: item.docId ?? fresh.docId ?? null,
          id: fresh.id ?? item.id,
          siteUrl: item.siteUrl,
          targetSites: resolveEffectiveTargetSites({
            targetSites: item.targetSites,
            siteBindings: fresh.siteBindings ?? item.siteBindings,
            siteUrl: item.siteUrl,
          }),
          siteBindings: (fresh.siteBindings ?? item.siteBindings ?? []).map((b) => ({
            ...b,
          })),
          title: staged ? staged.title : (fresh.title ?? ""),
          summary:
            staged && typeof staged.summary === "string"
              ? staged.summary
              : (fresh.summary ?? item.summary ?? ""),
          body: staged ? staged.body : (fresh.body ?? ""),
          status: fresh.status,
          excludeFromRss: Boolean(fresh.excludeFromRss),
          tags: [...(staged ? staged.tags : (fresh.tags ?? []))],
          publishedAt: staged ? staged.publishedAt : (fresh.publishedAt ?? null),
          bibliography:
            staged && typeof staged.bibliography === "string"
              ? staged.bibliography
              : (fresh.bibliography ?? ""),
          citationStyle: normalizeCitationStyle(
            staged?.citationStyle !== undefined
              ? staged.citationStyle
              : fresh.citationStyle,
          ),
          hasUnpublishedDraft: Boolean(
            isLiveStatus(fresh.status) && (staged || fresh.hasDraft),
          ),
          localFilePath: item.localFilePath,
          wechatMeta: toPlainWechatMeta(fresh.wechatMeta ?? item.wechatMeta),
        };
      }
    } catch {
      // Fallback to cached item
    }
  }
  const staged = isLiveStatus(item.status) ? item.draft : null;
  return {
    isActive: false,
    docId: item.docId ?? null,
    id: item.id,
    siteUrl: item.siteUrl,
    targetSites: resolveEffectiveTargetSites(item),
    siteBindings: (item.siteBindings ?? []).map((b) => ({ ...b })),
    title: staged ? staged.title : (item.title ?? ""),
    summary:
      staged && typeof staged.summary === "string"
        ? staged.summary
        : (item.summary ?? ""),
    body: staged ? staged.body : (item.body ?? ""),
    status: item.status,
    excludeFromRss: Boolean(item.excludeFromRss),
    tags: [...(staged ? staged.tags : (item.tags ?? []))],
    publishedAt: staged ? staged.publishedAt : (item.publishedAt ?? null),
    bibliography:
      staged && typeof staged.bibliography === "string"
        ? staged.bibliography
        : (item.bibliography ?? ""),
    citationStyle: normalizeCitationStyle(
      staged?.citationStyle !== undefined
        ? staged.citationStyle
        : item.citationStyle,
    ),
    hasUnpublishedDraft: itemHasLiveUnpublishedDraft({
      status: item.status,
      draft: item.draft,
      hasDraft: item.hasDraft,
      syncState: item.syncState,
      siteBindings: item.siteBindings,
    }),
    localFilePath: item.localFilePath,
    wechatMeta: toPlainWechatMeta(item.wechatMeta),
  };
}

async function openPublishModal(
  explicitItem?: StudioPostItem,
  options?: { siteUrl?: string },
) {
  closeContextMenu();
  sitePickerOpen.value = false;
  if (pushingRemote.value) return;
  try {
    const target = explicitItem
      ? await resolvePublishTarget(explicitItem)
      : hasActiveDoc.value
        ? buildActivePublishTarget()
        : null;
    if (!target) return;
    publishModalTarget.value = {
      ...target,
      focusSiteUrl: options?.siteUrl ?? null,
    };
    publishModalResults.value = null;
    publishModalOpen.value = true;
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

function closePublishModal() {
  if (pushingRemote.value) return;
  publishModalOpen.value = false;
  publishModalTarget.value = null;
  publishModalResults.value = null;
  wechatPreviewOpen.value = false;
  wechatPreviewFromPublish.value = false;
}

function openWechatPreviewModal() {
  if (!hasActiveDoc.value) return;
  syncLiveEditor();
  wechatPreviewFromPublish.value = false;
  wechatPreviewOpen.value = true;
}

const linkableLocalPosts = computed(() =>
  posts.value.filter((p) => Boolean(p.docId && p.localFilePath)),
);

function openWechatBundleModal(options?: {
  docId?: string | null;
  siteUrl?: string | null;
}) {
  if (hasActiveDoc.value) {
    syncLiveEditor();
  }
  wechatBundleSeedDocId.value = options?.docId ?? null;
  wechatBundleSeedSiteUrl.value = options?.siteUrl ?? null;
  wechatBundleOpen.value = true;
}

function addContextItemToWechatBundle(item: StudioPostItem) {
  contextMenu.value = null;
  openWechatBundleModal({ docId: item.docId || item.key });
}

function onOpenWechatBundleFromPublish() {
  const seedId = publishModalTarget.value?.docId || draft.docId || activeKey.value || null;
  publishModalOpen.value = false;
  openWechatBundleModal({ docId: seedId });
}

async function promptLinkRemoteWechatPost(remoteItem: StudioPostItem) {
  contextMenu.value = null;
  const siteUrl = remoteItem.siteUrl;
  const remotePostId = remoteItem.id;
  if (!siteUrl || !remotePostId || typeof window.studio?.linkWechatRemoteArticle !== "function") {
    return;
  }
  const candidates = linkableLocalPosts.value;
  if (candidates.length === 0) return;
  const listText = candidates
    .slice(0, 15)
    .map((p, i) => `${i + 1}. ${p.title || p.slug}`)
    .join("\n");
  const answer = window.prompt(`${t("posts.linkRemoteToLocal")}\n${listText}`, "1");
  if (!answer) return;
  const idx = Number.parseInt(answer.trim(), 10) - 1;
  const chosen = candidates[idx];
  if (!chosen?.docId) return;
  const res = await window.studio.linkWechatRemoteArticle({
    siteUrl,
    remotePostId,
    docId: chosen.docId,
  });
  if (!res.ok) {
    emit("toast", res.error || "Failed to link post", "error");
    return;
  }
  emit("toast", t("posts.linkRemoteSuccess", { title: chosen.title || chosen.slug }));
  await refreshList(true, true);
}

function closeWechatPreviewModal() {
  wechatPreviewOpen.value = false;
  if (wechatPreviewFromPublish.value && !publishModalOpen.value) {
    wechatPreviewFromPublish.value = false;
    publishModalTarget.value = null;
  }
}

function persistWechatMetaForDoc(
  docId: string | null,
  localFilePath: string | null,
  nextMeta: PostWechatMeta,
) {
  for (let i = 0; i < posts.value.length; i += 1) {
    const p = posts.value[i];
    if (!p) continue;
    if (
      (docId && p.docId === docId) ||
      (localFilePath && p.localFilePath === localFilePath)
    ) {
      posts.value[i] = { ...p, wechatMeta: nextMeta };
    }
  }
  if (docId || localFilePath) {
    void window.studio
      .saveWechatPostMeta({
        docId: docId || null,
        localFilePath,
        wechatMeta: toPlainWechatMeta(nextMeta) ?? {},
      })
      .catch(() => {});
  }
}

function onWechatPreviewMetaChange(nextMeta: PostWechatMeta) {
  const previewDoc = wechatPreviewDoc.value;
  if (previewDoc.isActive) {
    if (!hasActiveDoc.value) return;
    draft.wechatMeta = nextMeta;
    if (publishModalTarget.value?.isActive) {
      publishModalTarget.value = {
        ...publishModalTarget.value,
        wechatMeta: nextMeta,
      };
    }
    persistWechatMetaForDoc(
      draft.docId || null,
      draft.localFilePath,
      nextMeta,
    );
    scheduleWechatAutoSync();
    return;
  }
  if (publishModalTarget.value) {
    publishModalTarget.value = {
      ...publishModalTarget.value,
      wechatMeta: nextMeta,
    };
    persistWechatMetaForDoc(
      publishModalTarget.value.docId ?? null,
      publishModalTarget.value.localFilePath,
      nextMeta,
    );
  }
}

const exportModalBaseUrl = computed(() => {
  const target = exportModalTarget.value;
  if (target) {
    if (target.siteUrl && !isWechatSiteUrl(target.siteUrl)) {
      return target.siteUrl;
    }
    const blogBinding = target.siteBindings.find(
      (b) => !isWechatSiteUrl(b.siteUrl),
    );
    if (blogBinding?.siteUrl) return blogBinding.siteUrl;
  }
  return activePrimarySiteUrl.value || null;
});

async function openExportModal(explicitItem?: StudioPostItem) {
  closeContextMenu();
  sitePickerOpen.value = false;
  try {
    const target = explicitItem
      ? await resolvePublishTarget(explicitItem)
      : hasActiveDoc.value
        ? buildActivePublishTarget()
        : null;
    if (!target) return;
    exportModalTarget.value = target;
    exportModalOpen.value = true;
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

function closeExportModal() {
  exportModalOpen.value = false;
  exportModalTarget.value = null;
}

function onOpenWechatPreviewFromPublish() {
  wechatPreviewFromPublish.value = true;
  publishModalOpen.value = false;
  wechatPreviewOpen.value = true;
}

function onPublishFromWechatPreview(meta: PostWechatMeta) {
  onWechatPreviewMetaChange(meta);
  if (wechatPreviewFromPublish.value && publishModalTarget.value) {
    wechatPreviewOpen.value = false;
    wechatPreviewFromPublish.value = false;
    publishModalResults.value = null;
    publishModalOpen.value = true;
    return;
  }
  wechatPreviewOpen.value = false;
  wechatPreviewFromPublish.value = false;
  void openPublishModal();
}

async function onSyncWechatDraftFromPreview(payload: {
  siteUrl: string;
  wechatMeta: PostWechatMeta;
}) {
  if (syncingWechatPreviewDraft.value || pushingRemote.value) return;
  const previewDoc = wechatPreviewDoc.value;
  onWechatPreviewMetaChange(payload.wechatMeta);

  const isTargetingActive = previewDoc.isActive;
  const target = isTargetingActive
    ? hasActiveDoc.value
      ? buildActivePublishTarget()
      : null
    : publishModalTarget.value;
  if (!target || !validateTargetForPublish(target)) return;

  syncingWechatPreviewDraft.value = true;
  const sessionAtStart = docSession;
  try {
    if (isTargetingActive) {
      await waitForPendingSiteOps();
      await flushAutoSave();
      if (docSession !== sessionAtStart || !hasActiveDoc.value) return;
    }
    const liveTarget = isTargetingActive ? buildActivePublishTarget() : target;
    if (!validateTargetForPublish(liveTarget)) return;

    const originBlogUrl = resolveOriginBlogSiteUrl(
      liveTarget.siteUrl,
      liveTarget.siteBindings,
    );
    const rendered = await renderStudioPostForWechat({
      title: liveTarget.title.trim(),
      body: liveTarget.body,
      bibliography: liveTarget.bibliography,
      citationStyle: liveTarget.citationStyle,
      baseUrl: originBlogUrl,
      theme: resolveWechatThemeForSites(payload.wechatMeta, [payload.siteUrl]),
      footnoteLinks:
        typeof payload.wechatMeta.footnoteLinks === "boolean"
          ? payload.wechatMeta.footnoteLinks
          : true,
      includeTitleHeading: false,
      inlineLocalImages: false,
    });

    const existingTargetBinding = liveTarget.siteBindings.find(
      (b) => b.siteUrl === payload.siteUrl,
    );
    const isPublishedWechatTarget = Boolean(
      existingTargetBinding &&
        (existingTargetBinding.status === "published" ||
          existingTargetBinding.remoteKind === "published" ||
          isPublishedWechatPostId(existingTargetBinding.postId)),
    );

    const res = await window.studio.publishMulti({
      docId: liveTarget.docId || null,
      localFilePath: liveTarget.localFilePath,
      title: liveTarget.title.trim(),
      summary: liveTarget.summary,
      body: liveTarget.body,
      status: liveTarget.status === "hidden" ? "hidden" : "published",
      tags: [...liveTarget.tags],
      timeMode: "now",
      publishedAt: null,
      bibliography: liveTarget.bibliography,
      citationStyle: liveTarget.citationStyle,
      siteUrls: [payload.siteUrl],
      existingBindings: liveTarget.siteBindings.map((b) => ({
        siteUrl: b.siteUrl,
        postId: b.postId,
        publishedAt: b.publishedAt,
      })),
      originSiteUrl: originBlogUrl,
      wechatPayload: {
        html: rendered.html,
        plainText: rendered.plainText,
        meta: toPlainWechatMeta(payload.wechatMeta),
        publishMode: "draft",
        ...(isPublishedWechatTarget ? { createStandaloneDraftCopy: true } : {}),
      },
    });

    const r = res.results.find((item) => item.siteUrl === payload.siteUrl);
    if (r?.ok) {
      updateSiteReachability(payload.siteUrl, true);
    } else if (r && !r.authInvalid && isResultOfflineFailure(r)) {
      updateSiteReachability(payload.siteUrl, false, r.error ?? null);
    }

    if (isTargetingActive && hasActiveDoc.value && docSession === sessionAtStart) {
      draft.docId = res.docId || draft.docId;
      draft.localFilePath = res.localFilePath || draft.localFilePath;
      if (res.siteBindings.length > 0) {
        draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
      }
      draft.targetSites = resolveEffectiveTargetSites({
        targetSites: res.targetSites,
        siteBindings: draft.siteBindings,
        siteUrl: res.post?.siteUrl ?? draft.siteUrl,
      });
    }
    if (publishModalTarget.value) {
      publishModalTarget.value = {
        ...publishModalTarget.value,
        docId: res.docId || publishModalTarget.value.docId,
        localFilePath: res.localFilePath || publishModalTarget.value.localFilePath,
        targetSites: res.targetSites,
        siteBindings: res.siteBindings,
      };
    }

    await refreshList(true, true);

    if (r && !r.ok) {
      emit(
        "toast",
        r.permissionDenied
          ? t("posts.wechatNoDraftPerm")
          : r.error || t("posts.wechatSyncFailed"),
        "error",
      );
    } else {
      const site = props.config.sites.find((s) => s.url === payload.siteUrl);
      emit(
        "toast",
        isPublishedWechatTarget
          ? t("posts.wechatStandaloneDraftCreated")
          : site?.wechat?.autoSyncDraft !== false
            ? t("posts.wechatSyncAuto")
            : t("posts.wechatSyncDone"),
      );
    }
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    syncingWechatPreviewDraft.value = false;
  }
}

async function onPublishModalSubmit(payload: {
  siteUrls: string[];
  status: "published" | "hidden";
  excludeFromRss: boolean;
  timeMode: PublishTimeMode;
  publishedAt: string | null;
  wechatPublishMode?: WechatPublishMode;
  wechatSendIgnoreReprint?: boolean;
  wechatMassTarget?: WechatMassTarget | null;
}) {
  if (pushingRemote.value) return;
  const target = publishModalTarget.value?.isActive
    ? buildActivePublishTarget()
    : publishModalTarget.value ??
      (hasActiveDoc.value ? buildActivePublishTarget() : null);
  if (!target || !validateTargetForPublish(target)) return;

  const isTargetingActive =
    target.isActive ||
    (hasActiveDoc.value &&
      ((target.docId && draft.docId && target.docId === draft.docId) ||
        (target.localFilePath &&
          draft.localFilePath &&
          target.localFilePath === draft.localFilePath)));

  clearTimers();
  pushingRemote.value = true;
  publishModalResults.value = null;
  const sessionAtStart = docSession;
  const prevLocalPath = target.localFilePath;
  const prevPostId = target.id || "";

  try {
    if (isTargetingActive && target.isActive) {
      await flushAutoSave();
      await waitForPendingSiteOps();
      if (syncDraftPromise) {
        await syncDraftPromise;
      }
      if (docSession !== sessionAtStart || !hasActiveDoc.value) {
        return;
      }
    }
    const liveTarget =
      isTargetingActive && target.isActive
        ? buildActivePublishTarget()
        : target;
    if (!validateTargetForPublish(liveTarget)) return;

    const sentSeq = editSeq;
    const sentBody = liveTarget.body;
    const hasWechatSelected = payload.siteUrls.some((u) => isWechatSiteUrl(u));
    let wechatPayload:
      | {
          html: string;
          plainText?: string;
          meta?: PostWechatMeta | null;
          publishMode?: WechatPublishMode;
          sendIgnoreReprint?: boolean;
        }
      | undefined;
    const originBlogUrl = resolveOriginBlogSiteUrl(
      liveTarget.siteUrl,
      liveTarget.siteBindings,
    );
    if (hasWechatSelected) {
      const effectiveWechatMeta = toPlainWechatMeta(liveTarget.wechatMeta);
      const renderedWechat = await renderStudioPostForWechat({
        title: liveTarget.title.trim(),
        body: sentBody,
        bibliography: liveTarget.bibliography,
        citationStyle: liveTarget.citationStyle,
        baseUrl: originBlogUrl,
        theme: resolveWechatThemeForSites(effectiveWechatMeta, payload.siteUrls),
        footnoteLinks:
          typeof effectiveWechatMeta?.footnoteLinks === "boolean"
            ? effectiveWechatMeta.footnoteLinks
            : true,
        includeTitleHeading: false,
        inlineLocalImages: false,
      });
      wechatPayload = {
        html: renderedWechat.html,
        plainText: renderedWechat.plainText,
        meta: effectiveWechatMeta,
        ...(payload.wechatPublishMode
          ? { publishMode: payload.wechatPublishMode }
          : {}),
        ...(typeof payload.wechatSendIgnoreReprint === "boolean"
          ? { sendIgnoreReprint: payload.wechatSendIgnoreReprint }
          : {}),
        ...(payload.wechatMassTarget
          ? { massTarget: payload.wechatMassTarget }
          : {}),
      };
      if (isTargetingActive) {
        draft.wechatMeta = effectiveWechatMeta;
      }
    }

    const res = await window.studio.publishMulti({
      docId: liveTarget.docId || null,
      localFilePath: liveTarget.localFilePath,
      title: liveTarget.title.trim(),
      summary: liveTarget.summary,
      body: sentBody,
      status: payload.status,
      excludeFromRss: payload.excludeFromRss,
      tags: [...liveTarget.tags],
      timeMode: payload.timeMode,
      publishedAt: payload.publishedAt,
      bibliography: liveTarget.bibliography,
      citationStyle: liveTarget.citationStyle,
      siteUrls: [...payload.siteUrls],
      existingBindings: liveTarget.siteBindings.map((b) => ({
        siteUrl: b.siteUrl,
        postId: b.postId,
        publishedAt: b.publishedAt,
      })),
      originSiteUrl: originBlogUrl,
      ...(wechatPayload ? { wechatPayload } : {}),
    });

    if (!prevPostId && res.post?.id && (prevLocalPath || liveTarget.localFilePath)) {
      const fromLocalPath = prevLocalPath || liveTarget.localFilePath!;
      if (zoteroBinding.value) {
        void window.studio
          .migrateZoteroBinding({
            fromLocalFilePath: fromLocalPath,
            toPostId: res.post.id,
            siteUrl: res.post.siteUrl ?? null,
          })
          .catch(() => {});
      }
      void window.studio
        .migrateBibPool({
          fromLocalFilePath: fromLocalPath,
          toPostId: res.post.id,
          siteUrl: res.post.siteUrl ?? null,
        })
        .catch(() => {});
    }

    nowMs.value = Date.now();
    publishModalResults.value = res.results;
    for (const r of res.results) {
      if (r.ok) {
        updateSiteReachability(r.siteUrl, true);
      } else if (!r.authInvalid && isResultOfflineFailure(r)) {
        updateSiteReachability(r.siteUrl, false, r.error ?? null);
      }
    }
    const okCount = res.results.filter((r) => r.ok).length;
    const failResults = res.results.filter((r) => !r.ok);
    if (okCount > 0) {
      remoteOk.value = res.ok;
    } else if (
      res.results.length > 0 &&
      res.results.every(
        (r) => !r.ok && !r.authInvalid && isResultOfflineFailure(r),
      )
    ) {
      remoteOk.value = false;
    }

    const sameActiveDoc =
      isTargetingActive && hasActiveDoc.value && docSession === sessionAtStart;
    if (sameActiveDoc) syncLiveEditor();
    const editedMeanwhile =
      sameActiveDoc &&
      liveTarget.isActive &&
      (editSeq !== sentSeq ||
        draft.body !== sentBody ||
        Boolean(res.localWriteSkipped));

    if (sameActiveDoc && res.post && !editedMeanwhile) {
      if (
        normalizeBodyForCompare(res.post.body ?? "") !==
        normalizeBodyForCompare(draft.body)
      ) {
        recordHistory(activeHistoryKey, "before-remote", currentContent());
      }
      const nextHistoryKey = historyKeyOf(
        res.post.id ?? "",
        res.localFilePath,
        res.post.key,
      );
      migrateHistory(
        activeHistoryKey,
        nextHistoryKey,
        res.localFilePath,
        res.post.siteUrl ?? null,
      );
      loadDraftFromItem(
        {
          ...res.post,
          localFilename: shortFilename(res.localFilePath),
        },
        { discardOutgoing: true },
      );
    } else if (sameActiveDoc) {
      draft.docId = res.docId || draft.docId;
      draft.localFilePath = res.localFilePath || draft.localFilePath;
      draft.targetSites = resolveEffectiveTargetSites({
        targetSites: res.targetSites,
        siteBindings: res.siteBindings,
        siteUrl: res.post?.siteUrl ?? draft.siteUrl,
      });
      if (res.siteBindings.length > 0) {
        draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
      }
      if (res.post) {
        draft.id = res.post.id ?? draft.id;
        draft.slug = res.post.slug;
        draft.siteUrl = res.post.siteUrl ?? draft.siteUrl;
        draft.status = res.post.status;
        draft.excludeFromRss = Boolean(res.post.excludeFromRss);
        draft.publishedAt = res.post.publishedAt ?? null;
        draft.hasPublishedAt = false;
        draft.publicPath = res.post.publicPath;
        draft.updatedAt = res.post.updatedAt;
        draft.sourceLocale = res.post.sourceLocale ?? draft.sourceLocale;
        draft.translationStatus = res.post.translationStatus;
        draft.translations = res.post.translations;
        activeKey.value = res.post.key;
        ensureActiveHistoryKey();
      } else if (draft.docId) {
        activeKey.value = `doc:${draft.docId}`;
      }
      if (editedMeanwhile) {
        markDirty();
      }
    }

    if (publishModalTarget.value) {
      publishModalTarget.value = {
        ...publishModalTarget.value,
        docId: res.docId,
        id: res.post?.id ?? publishModalTarget.value.id,
        siteUrl: res.post?.siteUrl ?? publishModalTarget.value.siteUrl,
        targetSites: res.targetSites,
        siteBindings: res.siteBindings,
        status: res.post?.status ?? publishModalTarget.value.status,
        excludeFromRss:
          res.post?.excludeFromRss !== undefined
            ? Boolean(res.post.excludeFromRss)
            : Boolean(publishModalTarget.value.excludeFromRss),
        publishedAt: res.post?.publishedAt ?? publishModalTarget.value.publishedAt,
        localFilePath: res.localFilePath,
      };
    }

    if (failResults.length === 0) {
      publishModalOpen.value = false;
      publishModalTarget.value = null;
      publishModalResults.value = null;
      const suffix = editedMeanwhile ? t("posts.editedMeanwhileSuffix") : "";
      const allWechatOnly = payload.siteUrls.every((u) => isWechatSiteUrl(u));
      const anyWechatSelected = payload.siteUrls.some((u) => isWechatSiteUrl(u));
      if (allWechatOnly) {
        const wechatPublishes = res.results
          .filter((r) => r.ok && r.wechatPublish)
          .map((r) => r.wechatPublish!);
        if (wechatPublishes.some((wp) => wp.mode === "mass")) {
          emit("toast", t("posts.massSubmitted", { suffix }));
        } else if (wechatPublishes.some((wp) => wp.mode === "freepublish")) {
          const allReady = wechatPublishes.some(
            (wp) => wp.publishState === "published",
          );
          emit(
            "toast",
            allReady
              ? t("posts.freepublishLive", { suffix })
              : t("posts.freepublishPending", { suffix }),
          );
        } else {
          emit(
            "toast",
            okCount > 1
              ? t("posts.wechatSyncedMany", { count: okCount, suffix })
              : t("posts.wechatSyncedOne", { suffix }),
          );
        }
      } else if (okCount > 1) {
        emit(
          "toast",
          t("posts.publishedMulti", {
            action: anyWechatSelected
              ? t("posts.actionPubAndSync")
              : payload.status === "hidden"
                ? t("posts.actionHidden")
                : t("posts.actionPubUpdate"),
            count: okCount,
            suffix,
          }),
        );
      } else {
        const isScheduled =
          payload.timeMode === "custom" &&
          payload.publishedAt &&
          Date.parse(payload.publishedAt) > Date.now();
        emit(
          "toast",
          payload.status === "hidden"
            ? t("posts.postSetHidden", { suffix })
            : isScheduled
              ? t("posts.postScheduled", {
                  time: formatDateTimeDisplay(payload.publishedAt),
                  suffix,
                })
              : t("posts.postPublished", { suffix }),
        );
      }
    } else {
      const hasPermissionDenied = failResults.some((r) => r.permissionDenied);
      const msg =
        okCount > 0
          ? t("posts.partialFailed", { ok: okCount, fail: failResults.length })
          : hasPermissionDenied
            ? t("posts.wechatNoDraftPerm")
            : failResults[0]?.error || t("posts.publishFailed");
      emit("toast", msg, "error");
    }

    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      if (isNetworkError(err)) {
        remoteOk.value = false;
      }
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    pushingRemote.value = false;
  }
}

async function onPublishModalDiscardDraft(siteUrls?: string[]) {
  const target = publishModalTarget.value;
  if (!target) return;
  const scopedUrls =
    siteUrls && siteUrls.length > 0 ? siteUrls : undefined;
  const ok = await discardPublishedDraft(
    target.isActive
      ? undefined
      : {
          docId: target.docId,
          id: target.id,
          siteUrl: target.siteUrl ?? null,
          targetSites: target.targetSites,
          siteBindings: target.siteBindings,
          slug: "",
          title: target.title,
          summary: target.summary,
          body: target.body,
          status: target.status,
          tags: target.tags,
          publishedAt: target.publishedAt,
          updatedAt: "",
          translationStatus: "missing",
          publicPath: "",
          key: activeKey.value,
          localFilePath: target.localFilePath,
          localFilename: null,
          syncState: "modified",
        },
    scopedUrls,
  );
  if (ok) {
    publishModalOpen.value = false;
    publishModalTarget.value = null;
    publishModalResults.value = null;
  }
}

async function onPublishModalRevertToDraft(siteUrls?: string[]) {
  const target = publishModalTarget.value;
  if (!target) return;
  const scopedUrls =
    siteUrls && siteUrls.length > 0 ? siteUrls : undefined;
  const ok = await setPostStatusDraft(
    target.isActive
      ? null
      : {
          docId: target.docId,
          id: target.id,
          siteUrl: target.siteUrl ?? null,
          targetSites: target.targetSites,
          siteBindings: target.siteBindings,
          slug: "",
          title: target.title,
          summary: target.summary,
          body: target.body,
          status: target.status,
          tags: target.tags,
          publishedAt: target.publishedAt,
          updatedAt: "",
          translationStatus: "missing",
          publicPath: "",
          key: activeKey.value,
          localFilePath: target.localFilePath,
          localFilename: null,
          syncState: "modified",
        },
    scopedUrls,
  );
  if (ok) {
    publishModalOpen.value = false;
    publishModalTarget.value = null;
    publishModalResults.value = null;
  }
}

function onImageUploaded(payload: {
  url: string;
  offline: boolean;
  stagedLocal?: boolean;
}) {
  if (payload.offline) {
    remoteOk.value = false;
    emit("toast", t("posts.imageStagedOffline"));
    return;
  }
  if (payload.stagedLocal) {
    emit("toast", t("posts.imageStagedPublish"));
    return;
  }
  emit("toast", t("posts.imageUploaded", { url: payload.url }));
}

function onImageUploadError(err: unknown) {
  if (!isAuthError(err)) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

function upsertLocalPostInList(
  snap: {
    id: string;
    docId?: string | null;
    siteUrl?: string | null;
    targetSites?: string[];
    siteBindings?: PostSiteBinding[];
    slug: string;
    title: string;
    summary: string;
    body: string;
    status: PostStatus;
    tags: string[];
    publishedAt: string | null;
    bibliography?: string;
    citationStyle?: CitationStyle;
    updatedAt: string;
    publicPath: string;
    translationStatus: string;
    translations?: Partial<Record<"zh" | "en", PostTranslation>>;
    sourceLocale?: string;
    hasDraft?: boolean;
    draftUpdatedAt?: string | null;
    draft?: StudioPostItem["draft"];
    hasPendingLocalImages?: boolean;
    activeKeySnap: string;
  },
  filePath: string,
  syncState: SyncState,
) {
  const filename = shortFilename(filePath);
  const idx = posts.value.findIndex(
    (p) =>
      (snap.docId && p.docId === snap.docId) ||
      p.localFilePath === filePath ||
      (snap.id && p.id === snap.id) ||
      p.key === snap.activeKeySnap,
  );
  const existing = idx >= 0 ? posts.value[idx] : undefined;
  const nextSiteBindings = snap.siteBindings ?? existing?.siteBindings ?? [];
  const nextTargetSites = snap.targetSites ?? existing?.targetSites ?? [];
  const nextItem: StudioPostItem = {
    ...(existing ?? {}),
    id: snap.id || existing?.id,
    docId: snap.docId ?? existing?.docId ?? null,
    siteUrl: snap.siteUrl !== undefined ? snap.siteUrl : (existing?.siteUrl ?? null),
    targetSites: [...nextTargetSites],
    siteBindings: nextSiteBindings.map((b) => ({ ...b })),
    slug: snap.slug || existing?.slug || filename.replace(/\.md$/i, ""),
    title: snap.title,
    summary: snap.summary,
    body: snap.body,
    status: snap.status,
    tags: [...snap.tags],
    publishedAt: snap.publishedAt,
    ...(snap.bibliography !== undefined
      ? { bibliography: snap.bibliography }
      : {}),
    ...(snap.citationStyle !== undefined
      ? { citationStyle: snap.citationStyle }
      : {}),
    updatedAt:
      snap.updatedAt || existing?.updatedAt || new Date().toISOString(),
    sourceLocale: (snap.sourceLocale || existing?.sourceLocale) as
      | "zh"
      | "en"
      | undefined,
    translationStatus:
      snap.translationStatus || existing?.translationStatus || "missing",
    translations: snap.translations ?? existing?.translations,
    draft: snap.draft !== undefined ? snap.draft : existing?.draft,
    hasDraft: snap.hasDraft !== undefined ? snap.hasDraft : existing?.hasDraft,
    draftUpdatedAt:
      snap.draftUpdatedAt !== undefined
        ? snap.draftUpdatedAt
        : existing?.draftUpdatedAt,
    publicPath: snap.publicPath || existing?.publicPath || "",
    key:
      snap.docId
        ? `doc:${snap.docId}`
        : existing?.key || (snap.id ? snap.id : `local:${filePath}`),
    localFilePath: filePath,
    localFilename: filename,
    syncState,
    hasPendingLocalImages:
      snap.hasPendingLocalImages !== undefined
        ? snap.hasPendingLocalImages
        : syncState === "synced"
          ? false
          : (existing?.hasPendingLocalImages ??
            hasStagedLocalImagesInMarkdown(snap.body)),
  };
  if (idx >= 0) {
    posts.value[idx] = nextItem;
  } else {
    posts.value.unshift(nextItem);
  }
  return nextItem;
}

let listSeq = 0;

async function refreshList(
  preserveCurrent = true,
  silent = false,
  options?: { localOnly?: boolean },
) {
  const seq = ++listSeq;
  if (!silent && posts.value.length === 0) {
    loading.value = true;
  }
  const sessionAtStart = docSession;
  const seqAtStart = editSeq;
  const busyAtStart =
    draft.dirty ||
    autoSaving.value ||
    savePromise !== null ||
    syncingDraft.value ||
    pushingRemote.value;
  try {
    const res = await window.studio.listPosts(options);
    if (seq !== listSeq) {
      return;
    }
    if (!res.localOnly) {
      siteStatuses.value = res.siteStatuses ?? [];
      remoteOk.value = res.remoteOk;
    }
    nowMs.value = Date.now();
    posts.value = res.items;
    if (preserveCurrent && hasActiveDoc.value) {
      syncLiveEditor();
      // Whether the list can describe the open document's content: it was
      // scanned from disk while nothing about this document was pending.
      const listIsCurrent =
        docSession === sessionAtStart &&
        editSeq === seqAtStart &&
        !busyAtStart &&
        !draft.dirty &&
        !autoSaving.value &&
        savePromise === null &&
        !syncingDraft.value &&
        !pushingRemote.value;
      const match = res.items.find(
        (p) =>
          (draft.docId && p.docId === draft.docId) ||
          (draft.localFilePath && p.localFilePath === draft.localFilePath) ||
          (draft.siteUrl &&
            draft.id &&
            p.siteUrl === draft.siteUrl &&
            p.id === draft.id) ||
          (draft.id && p.id === draft.id) ||
          p.key === activeKey.value,
      );
      if (match) {
        activeKey.value = match.key;
        if (
          !draft.dirty &&
          !autoSaving.value &&
          !syncingDraft.value &&
          !pushingRemote.value &&
          Object.keys(busySiteUrls).length === 0
        ) {
          draft.docId = match.docId ?? draft.docId;
          draft.id = match.id ?? draft.id;
          draft.slug = match.slug;
          draft.siteUrl = match.siteUrl ?? draft.siteUrl;
          draft.siteBindings = (match.siteBindings ?? []).map((b) => ({ ...b }));
          draft.targetSites = resolveEffectiveTargetSites(match);
          draft.updatedAt = match.updatedAt;
          draft.hasUnpublishedDraft = itemHasLiveUnpublishedDraft({
            status: match.status,
            draft: match.draft,
            hasDraft: match.hasDraft,
            syncState: match.syncState,
            siteBindings: match.siteBindings,
          });
          const staged = isLiveStatus(match.status) ? match.draft : null;
          const effectivePublishedAt = staged
            ? staged.publishedAt
            : (match.publishedAt ?? null);
          if (!draft.hasUnpublishedDraft) {
            draft.publishedAt = effectivePublishedAt;
          }
          const incoming: HistoryContent = {
            title: staged ? staged.title : (match.title ?? ""),
            summary:
              staged && typeof staged.summary === "string"
                ? staged.summary
                : (match.summary ?? ""),
            body: staged ? staged.body : match.body,
            tags: [...(staged ? staged.tags : (match.tags ?? []))],
            bibliography:
              staged && typeof staged.bibliography === "string"
                ? staged.bibliography
                : (match.bibliography ?? ""),
            citationStyle: normalizeCitationStyle(
              staged?.citationStyle !== undefined
                ? staged.citationStyle
                : match.citationStyle,
            ),
          };
          const uploadedStagedImages =
            draft.siteBindings.length > 0 &&
            hasLocalImagesInMarkdown(draft.body) &&
            !hasLocalImagesInMarkdown(incoming.body) &&
            incoming.body !== draft.body;
          if (
            listIsCurrent &&
            savePromise === null &&
            canRefreshActiveDocFromRemote(match, isWechatSiteUrl)
          ) {
            const contentChanged = !sameContent(incoming, currentContent());
            const bodyChanged = incoming.body !== draft.body;
            const statusChanged = match.status !== draft.status;
            const publishedAtChanged =
              effectivePublishedAt !== draft.publishedAt;
            if (contentChanged || statusChanged || publishedAtChanged) {
              if (contentChanged) {
                recordHistory(activeHistoryKey, "before-remote", currentContent());
              }
              clearTimers();
              draft.title = incoming.title;
              draft.summary = incoming.summary ?? "";
              draft.body = incoming.body;
              draft.tags = [...incoming.tags];
              draft.bibliography = incoming.bibliography;
              draft.citationStyle = normalizeCitationStyle(
                incoming.citationStyle,
              );
              draft.status = match.status;
              draft.excludeFromRss = Boolean(match.excludeFromRss);
              draft.publishedAt = effectivePublishedAt;
              externalNotice.value = null;
              if (bodyChanged) {
                docVersion.value += 1;
              }
              if (contentChanged) {
                recordHistory(activeHistoryKey, "edit", incoming);
              }
              if (uploadedStagedImages) {
                emit("toast", t("posts.autoUploadedStaged"));
              }
            }
          } else if (listIsCurrent && uploadedStagedImages) {
            recordHistory(activeHistoryKey, "before-remote", currentContent());
            draft.body = incoming.body;
            docVersion.value += 1;
            emit("toast", t("posts.autoUploadedStaged"));
          }
          draft.draftUpdatedAt =
            match.draftUpdatedAt ?? match.draft?.updatedAt ?? null;
          draft.publicPath = match.publicPath;
          draft.localFilePath = match.localFilePath;
          draft.sourceLocale = match.sourceLocale ?? draft.sourceLocale;
          draft.translationStatus = match.translationStatus;
          draft.translations = match.translations;
          ensureActiveHistoryKey();
        }
      } else if (
        !res.localOnly &&
        !draft.dirty &&
        !draft.localFilePath &&
        draft.id &&
        res.remoteOk &&
        res.authenticated &&
        listIsCurrent
      ) {
        recordHistory(activeHistoryKey, "before-close", currentContent());
        resetEditorState();
      }
    }
  } catch (err) {
    if (!silent && !isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    if (seq === listSeq) {
      loading.value = false;
    }
  }
}

async function selectPost(item: StudioPostItem) {
  if (hasActiveDoc.value && item.key === activeKey.value) {
    // Clicking the current post cancels a slower pending switch.
    selectToken += 1;
    pendingSelectKey.value = null;
    return;
  }
  const token = ++selectToken;
  pendingSelectKey.value = item.key;
  try {
    await flushAutoSave();
    if (token !== selectToken) return;
    flushPendingWechatAutoSyncOnSwitch();
    if (hasUnsyncedLocalFile(item) || item.metadataOnly) {
      const next = await fetchItemForEditing(item);
      // A later click (or a reset) superseded this one while we were waiting.
      if (token !== selectToken) return;
      loadDraftFromItem(next);
      return;
    }
    // Open the list copy immediately; the network fetch only revalidates it.
    loadDraftFromItem(item);
    if (
      item.id &&
      item.siteUrl &&
      item.siteBindings.length <= 1 &&
      remoteOkForSite(item.siteUrl)
    ) {
      void revalidateOpenedPost(item, docSession, editSeq);
    }
  } finally {
    if (token === selectToken) pendingSelectKey.value = null;
  }
}

function hasUnsyncedLocalFile(item: StudioPostItem) {
  return Boolean(
    item.localFilePath &&
    (item.syncState === "modified" || item.syncState === "local-only"),
  );
}

function effectiveEditableContent(item: StudioPostItem) {
  const status = item.status ?? "draft";
  const staged = isLiveStatus(status) ? item.draft : null;
  return JSON.stringify([
    status,
    staged ? staged.title : (item.title ?? ""),
    staged ? staged.body : (item.body ?? ""),
    staged ? staged.tags : (item.tags ?? []),
    staged && typeof staged.bibliography === "string"
      ? staged.bibliography
      : (item.bibliography ?? ""),
    normalizeCitationStyle(
      staged?.citationStyle !== undefined
        ? staged.citationStyle
        : item.citationStyle,
    ),
    staged && typeof staged.summary === "string"
      ? staged.summary
      : (item.summary ?? ""),
  ]);
}

async function revalidateOpenedPost(
  item: StudioPostItem,
  session: number,
  seq: number,
) {
  if (!item.id || !item.siteUrl || item.docId || item.siteBindings.length > 1) {
    return;
  }
  let fresh: StudioPostItem;
  try {
    const fetched = await window.studio.getPost({
      siteUrl: item.siteUrl,
      id: item.id,
    });
    if (!fetched) return;
    fresh = {
      ...item,
      ...fetched,
      docId: item.docId ?? fetched.docId ?? null,
      targetSites: resolveEffectiveTargetSites({
        targetSites: [
          ...(item.targetSites ?? []),
          ...(fetched.targetSites ?? []),
        ],
        siteBindings: fetched.siteBindings ?? item.siteBindings,
        siteUrl: item.siteUrl,
      }),
    };
  } catch {
    return;
  }
  // Only replace the open copy while the user has not touched it.
  if (
    docSession !== session ||
    editSeq !== seq ||
    draft.dirty ||
    autoSaving.value ||
    savePromise !== null ||
    Object.keys(busySiteUrls).length > 0
  ) {
    return;
  }
  if (effectiveEditableContent(fresh) === effectiveEditableContent(item)) {
    return;
  }
  loadDraftFromItem(fresh, { discardOutgoing: true });
}

async function fetchItemForEditing(
  item: StudioPostItem,
): Promise<StudioPostItem> {
  // Prefer local file content if local has unsynced edits, otherwise fetch fresh remote post
  if (
    item.localFilePath &&
    (item.syncState === "modified" || item.syncState === "local-only")
  ) {
    try {
      const local = await window.studio.readLocalFile(item.localFilePath);
      const localStatus = local.status ?? item.status;
      return {
        ...item,
        id: local.id ?? item.id,
        draft: null,
        title: local.title ?? item.title,
        summary: local.summary ?? item.summary,
        body: local.body,
        status: localStatus,
        tags: local.tags ?? item.tags,
        publishedAt: local.publishedAt ?? item.publishedAt,
        bibliography: local.bibliography ?? item.bibliography ?? "",
        citationStyle: normalizeCitationStyle(
          local.citationStyle ?? item.citationStyle,
        ),
        hasDraft: Boolean(
          isLiveStatus(localStatus) &&
          (item.hasDraft || item.syncState === "modified"),
        ),
      };
    } catch {
      // Fallback to item snapshot
    }
  }

  if (
    item.id &&
    item.siteUrl &&
    item.siteBindings.length <= 1 &&
    remoteOkForSite(item.siteUrl)
  ) {
    try {
      const fresh = await window.studio.getPost({
        siteUrl: item.siteUrl,
        id: item.id,
      });
      if (fresh) {
        return {
          ...item,
          ...fresh,
          docId: item.docId ?? fresh.docId ?? null,
          targetSites: resolveEffectiveTargetSites({
            targetSites: [
              ...(item.targetSites ?? []),
              ...(fresh.targetSites ?? []),
            ],
            siteBindings: fresh.siteBindings ?? item.siteBindings,
            siteUrl: item.siteUrl,
          }),
        };
      }
    } catch {
      // Fallback to cached item
    }
  }
  return item;
}

async function createNewDraft() {
  const token = ++selectToken;
  pendingSelectKey.value = null;
  await flushAutoSave();
  if (token !== selectToken) return;
  flushPendingWechatAutoSyncOnSwitch();
  const stamp = Date.now();
  loadDraftFromItem({
    key: `new:${stamp}`,
    docId: null,
    siteUrl: null,
    targetSites: [],
    siteBindings: [],
    slug: "",
    title: "",
    summary: "",
    body: "",
    status: "draft",
    tags: [],
    publishedAt: null,
    updatedAt: new Date().toISOString(),
    translationStatus: "missing",
    publicPath: "",
    localFilePath: null,
    localFilename: null,
    syncState: "local-only",
  });
}

async function runSingleAutoSave() {
  if (!hasActiveDoc.value) return;
  syncLiveEditor();
  if (!draft.dirty) return;
  if (
    !draft.id &&
    !draft.docId &&
    !draft.localFilePath &&
    draft.targetSites.length === 0 &&
    isBlankDraft(draft)
  ) {
    draft.dirty = false;
    return;
  }
  autoSaving.value = true;
  try {
    const seqAtStart = editSeq;
    const sessionAtStart = docSession;
    const base = captureDocSnapshot();
    const snap = {
      ...base,
      updatedAt: base.updatedAt || new Date().toISOString(),
      publicPath: draft.publicPath,
      translations: draft.translations,
      activeKeySnap: base.key,
    };

    const res = await queueLocalSave(() =>
      buildLocalSavePayload(
        snap,
        snap.localFilePath ?? resolvedPathByKey.get(snap.key) ?? null,
      ),
    );
    resolvedPathByKey.set(snap.key, res.filePath);
    const savedId = snap.id || res.id || "";
    const savedDocId = snap.docId || res.docId || "";
    const savedHistoryKey = historyKeyOf(savedId, res.filePath, snap.key);

    if (hasActiveDoc.value && docSession === sessionAtStart) {
      const isFirstLocalPath = !draft.localFilePath && Boolean(res.filePath);
      draft.localFilePath = res.filePath;
      if (!draft.id && res.id) draft.id = res.id;
      if (!draft.docId && savedDocId) draft.docId = savedDocId;
      if (isFirstLocalPath && candidateBib.value.trim()) {
        persistBibPool(candidateBib.value);
      }
      ensureActiveHistoryKey();
      if (editSeq === seqAtStart) {
        draft.dirty = false;
      }
      const savedAt = new Date().toISOString();
      if (isLiveStatus(snap.status)) {
        draft.hasUnpublishedDraft = true;
        draft.draftUpdatedAt = savedAt;
      }
      const pendingBindings = snap.siteBindings.map((b) => ({
        ...b,
        syncState: "modified" as const,
        offline: Boolean(b.offline || !remoteOkForSite(b.siteUrl)),
        ...(isLiveStatus(b.status) ? { hasDraft: true } : {}),
      }));
      if (pendingBindings.length > 0) {
        draft.siteBindings = pendingBindings.map((b) => ({ ...b }));
      }
      upsertLocalPostInList(
        {
          ...snap,
          id: savedId,
          docId: savedDocId || null,
          siteBindings: pendingBindings,
          publishedAt: isLiveStatus(snap.status)
            ? (activeListPost.value?.publishedAt ?? snap.publishedAt)
            : snap.publishedAt,
          updatedAt: savedAt,
          hasPendingLocalImages:
            snap.siteBindings.length > 0 &&
            (hasStagedLocalImagesInMarkdown(snap.body) ||
              Boolean(activeListPost.value?.hasPendingLocalImages)),
          ...(isLiveStatus(snap.status)
            ? {
                hasDraft: true,
                draftUpdatedAt: savedAt,
              }
            : {}),
        },
        res.filePath,
        savedId || snap.siteBindings.length > 0 ? "modified" : "local-only",
      );
      if (
        editSeq === seqAtStart &&
        canAutoSyncStatus(
          snap.status,
          savedId,
          snap.siteBindings.length > 0 || snap.targetSites.length > 0,
        ) &&
        !(
          snap.status === "draft" &&
          !savedId &&
          snap.targetSites.length === 0 &&
          isBlankDraft(snap)
        )
      ) {
        scheduleAutoSync();
      }
      if (editSeq === seqAtStart) {
        scheduleWechatAutoSync();
      }
    } else if (savedHistoryKey !== snap.historyKey) {
      migrateHistory(
        snap.historyKey,
        savedHistoryKey,
        res.filePath,
        snap.siteUrl || null,
      );
    }
    recordHistory(
      savedHistoryKey,
      "edit",
      snap,
      res.filePath,
      snap.siteUrl || null,
    );
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    autoSaving.value = false;
  }
}

async function flushAutoSave() {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  if (hasActiveDoc.value && tagInput.value.trim()) {
    commitTagInput();
  }
  syncLiveEditor();
  if (!hasActiveDoc.value || !draft.dirty) return;
  if (savePromise) {
    savePendingAfterFlight = true;
    await savePromise;
    return;
  }
  savePromise = (async () => {
    do {
      savePendingAfterFlight = false;
      await runSingleAutoSave();
    } while (savePendingAfterFlight && draft.dirty && hasActiveDoc.value);
  })();
  try {
    await savePromise;
  } finally {
    savePromise = null;
  }
}

async function syncCurrentDraft(opts?: { silent?: boolean }) {
  const silent = opts?.silent !== false;
  if (syncDraftPromise) {
    return syncDraftPromise;
  }
  if (!hasActiveDoc.value || pushingRemote.value || syncingDraft.value) {
    return;
  }
  const hasRemoteIntent =
    draft.siteBindings.length > 0 || draft.targetSites.length > 0;
  if (!hasRemoteIntent) {
    syncPending.value = false;
    return;
  }
  const run = (async () => {
    await waitForPendingSiteOps();
    await flushAutoSave();
    const nowHasRemoteIntent =
      draft.siteBindings.length > 0 || draft.targetSites.length > 0;
    if (
      !hasActiveDoc.value ||
      !nowHasRemoteIntent ||
      draft.dirty ||
      !canAutoSyncStatus(draft.status, draft.id, nowHasRemoteIntent) ||
      (draft.status === "draft" &&
        !draft.id &&
        draft.targetSites.length === 0 &&
        isBlankDraft(draft))
    ) {
      syncPending.value = false;
      return;
    }

    syncingDraft.value = true;
    syncPending.value = false;
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    const seqAtStart = editSeq;
    const prevPostId = draft.id;
    const sessionAtStart = docSession;
    const snapLocalPath = draft.localFilePath;
    const sentSummary = draft.summary;
    const sentBody = draft.body;
    const bindingsSnapshot = draft.siteBindings.map((b) => ({
      siteUrl: b.siteUrl,
      postId: b.postId,
      status: b.status,
    }));
    const targetsSnapshot = [...draft.targetSites];

    try {
      const res = await window.studio.saveDraftMulti({
        docId: draft.docId || null,
        localFilePath: draft.localFilePath,
        title: draft.title.trim(),
        summary: draft.summary,
        body: draft.body,
        tags: [...draft.tags],
        publishedAt: draft.publishedAt,
        hasPublishedAt: draft.hasPublishedAt,
        bibliography: draft.bibliography,
        citationStyle: draft.citationStyle,
        targetSites: targetsSnapshot,
        bindings: bindingsSnapshot,
        existingBindings: draft.siteBindings.map((b) => ({
          siteUrl: b.siteUrl,
          postId: b.postId,
          slug: b.slug,
          status: b.status,
          publishedAt: b.publishedAt,
          publicPath: b.publicPath,
          updatedAt: b.updatedAt,
        })),
        originSiteUrl: resolveOriginBlogSiteUrl(
          draft.siteUrl,
          draft.siteBindings,
        ),
      });

      for (const r of res.results) {
        if (r.ok) {
          updateSiteReachability(r.siteUrl, true);
        } else if (!r.authInvalid && isResultOfflineFailure(r)) {
          updateSiteReachability(r.siteUrl, false, r.error ?? null);
        }
      }
      const anyOk = res.results.some((r) => r.ok);
      if (anyOk) {
        remoteOk.value = res.ok;
      } else if (
        res.results.length > 0 &&
        res.results.every(
          (r) => !r.ok && !r.authInvalid && isResultOfflineFailure(r),
        )
      ) {
        remoteOk.value = false;
      }
      if (hasActiveDoc.value && docSession === sessionAtStart && res.post) {
        syncLiveEditor();
        if (!prevPostId && res.post.id && snapLocalPath) {
          if (zoteroBinding.value) {
            void window.studio
              .migrateZoteroBinding({
                fromLocalFilePath: snapLocalPath,
                toPostId: res.post.id,
                siteUrl: res.post.siteUrl ?? null,
              })
              .catch(() => {});
          }
          void window.studio
            .migrateBibPool({
              fromLocalFilePath: snapLocalPath,
              toPostId: res.post.id,
              siteUrl: res.post.siteUrl ?? null,
            })
            .catch(() => {});
        }
        draft.docId = res.docId ?? draft.docId;
        draft.id = res.post.id ?? draft.id;
        draft.slug = res.post.slug;
        draft.siteUrl = res.post.siteUrl ?? draft.siteUrl;
        if (res.siteBindings.length > 0 || res.results.some((r) => r.ok)) {
          draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
          draft.targetSites = resolveEffectiveTargetSites({
            targetSites: res.targetSites ?? draft.targetSites,
            siteBindings: res.siteBindings,
            siteUrl: draft.siteUrl,
          });
        }
        draft.updatedAt = res.post.updatedAt;
        draft.publicPath = res.post.publicPath;
        draft.sourceLocale = res.post.sourceLocale ?? draft.sourceLocale;
        draft.translationStatus = res.post.translationStatus;
        draft.translations = res.post.translations;
        activeKey.value = res.post.key;
        draft.localFilePath = res.localFilePath;

        const hasStagedDraft = Boolean(
          isLiveStatus(res.post.status) &&
          (res.post.draft ||
            res.post.hasDraft ||
            draft.siteBindings.some((b) => b.hasDraft)),
        );
        const nextDraftUpdatedAt =
          res.post.draft?.updatedAt ?? res.post.draftUpdatedAt ?? null;
        draft.hasUnpublishedDraft = hasStagedDraft;
        draft.draftUpdatedAt = nextDraftUpdatedAt;

        ensureActiveHistoryKey();
        if (
          editSeq === seqAtStart &&
          draft.summary === sentSummary &&
          draft.body === sentBody &&
          !res.localWriteSkipped
        ) {
          const uploadedCount = res.uploadedImageCount ?? 0;
          const singleOk =
            res.results.length === 1 && res.results[0]?.ok
              ? res.results[0]
              : null;
          const rewritten = singleOk?.rewrittenBody;
          if (
            uploadedCount > 0 &&
            typeof rewritten === "string" &&
            rewritten !== draft.body
          ) {
            recordHistory(activeHistoryKey, "before-remote", currentContent());
            draft.body = rewritten;
            emit("toast", t("posts.autoUploadedCount", { count: uploadedCount }));
          } else if (uploadedCount > 0 && res.results.length > 1) {
            emit("toast", t("posts.autoUploadedSites", { count: uploadedCount }));
          }
          if (res.ok) {
            draft.dirty = false;
            draft.hasPublishedAt = false;
          }
          upsertLocalPostInList(
            {
              id: res.post.id ?? "",
              docId: draft.docId || null,
              siteUrl: draft.siteUrl || null,
              targetSites: [...draft.targetSites],
              siteBindings: draft.siteBindings.map((b) => ({ ...b })),
              slug: res.post.slug,
              title: res.post.title,
              summary: res.post.summary ?? draft.summary,
              body: draft.body,
              status: res.post.status,
              tags: res.post.tags,
              publishedAt: res.post.publishedAt,
              bibliography: res.post.bibliography ?? "",
              citationStyle: normalizeCitationStyle(res.post.citationStyle),
              updatedAt: res.post.updatedAt,
              draft: res.post.draft ?? null,
              hasDraft: hasStagedDraft,
              draftUpdatedAt: nextDraftUpdatedAt,
              publicPath: res.post.publicPath,
              translationStatus: res.post.translationStatus,
              translations: res.post.translations,
              sourceLocale: res.post.sourceLocale,
              activeKeySnap: activeKey.value,
            },
            res.localFilePath,
            res.post.syncState ?? (res.ok ? "synced" : "modified"),
          );
        } else {
          draft.dirty = true;
          scheduleAutoSave();
        }
      } else if (hasActiveDoc.value && docSession === sessionAtStart) {
        draft.docId = res.docId ?? draft.docId;
        draft.localFilePath = res.localFilePath || draft.localFilePath;
        const failedBySite = new Map(
          res.results.filter((r) => !r.ok).map((r) => [r.siteUrl, r]),
        );
        if (res.siteBindings.length > 0) {
          draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
        } else if (failedBySite.size > 0 && draft.siteBindings.length > 0) {
          draft.siteBindings = draft.siteBindings.map((b) => {
            const fail = failedBySite.get(b.siteUrl);
            if (!fail) return b;
            return isResultOfflineFailure(fail)
              ? { ...b, syncState: "modified" as const, offline: true }
              : { ...b, syncState: "modified" as const };
          });
        }
        draft.targetSites = resolveEffectiveTargetSites({
          targetSites: res.targetSites?.length ? res.targetSites : draft.targetSites,
          siteBindings: draft.siteBindings,
          siteUrl: draft.siteUrl,
        });
        const listPath = draft.localFilePath || snapLocalPath;
        if (listPath) {
          upsertLocalPostInList(
            {
              ...captureDocSnapshot(),
              id: draft.id,
              docId: draft.docId || null,
              siteUrl: draft.siteUrl || null,
              targetSites: [...draft.targetSites],
              siteBindings: draft.siteBindings.map((b) => ({ ...b })),
              updatedAt: draft.updatedAt || new Date().toISOString(),
              publicPath: draft.publicPath,
              translationStatus: draft.translationStatus,
              translations: draft.translations,
              sourceLocale: draft.sourceLocale,
              activeKeySnap: activeKey.value,
            },
            listPath,
            "modified",
          );
        }
      }
      if (!silent) {
        const firstFail = res.results.find((r) => !r.ok && !r.authInvalid);
        if (firstFail) {
          const label = siteDisplayForUrl(firstFail.siteUrl);
          emit(
            "toast",
            firstFail.error ? `${label}: ${firstFail.error}` : label,
            "error",
          );
        }
      }
    } catch (err) {
      if (!silent && !isAuthError(err)) {
        emit(
          "toast",
          err instanceof Error ? err.message : String(err),
          "error",
        );
      }
      if (!isAuthError(err) && isNetworkError(err)) {
        remoteOk.value = false;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (hasActiveDoc.value && docSession === sessionAtStart) {
          for (const b of draft.siteBindings) {
            updateSiteReachability(b.siteUrl, false, errMsg);
          }
          if (draft.siteBindings.length > 0) {
            draft.siteBindings = draft.siteBindings.map((b) => ({
              ...b,
              syncState: "modified" as const,
              offline: true,
            }));
          }
          const listPath = draft.localFilePath || snapLocalPath;
          if (listPath) {
            upsertLocalPostInList(
              {
                ...captureDocSnapshot(),
                id: draft.id,
                docId: draft.docId || null,
                siteUrl: draft.siteUrl || null,
                targetSites: [...draft.targetSites],
                siteBindings: draft.siteBindings.map((b) => ({ ...b })),
                updatedAt: draft.updatedAt || new Date().toISOString(),
                publicPath: draft.publicPath,
                translationStatus: draft.translationStatus,
                translations: draft.translations,
                sourceLocale: draft.sourceLocale,
                activeKeySnap: activeKey.value,
              },
              listPath,
              "modified",
            );
          }
        }
      }
    } finally {
      syncingDraft.value = false;
      syncPending.value = false;
    }
  })();

  syncDraftPromise = run.finally(() => {
    if (syncDraftPromise === run) {
      syncDraftPromise = null;
    }
  });
  return syncDraftPromise;
}

async function syncWechatDraftsNow(opts?: {
  silent?: boolean;
  force?: boolean;
  snapshot?: ReturnType<typeof captureActiveWechatSyncSnapshot>;
}) {
  if (typeof window.studio?.syncWechatDrafts !== "function") return;
  if (pushingRemote.value) return;
  if (wechatSyncPromise) {
    return wechatSyncPromise;
  }
  if (!opts?.snapshot) {
    await waitForPendingSiteOps();
    await flushAutoSave();
  }
  const snap = opts?.snapshot ?? captureActiveWechatSyncSnapshot();
  if (
    !snap ||
    !snap.title ||
    (!snap.docId && !snap.localFilePath && snap.existingBindings.length === 0)
  ) {
    return;
  }
  if (wechatAutoSyncTimer) {
    clearTimeout(wechatAutoSyncTimer);
    wechatAutoSyncTimer = null;
  }

  const run = (async () => {
    try {
      const rendered = await renderStudioPostForWechat({
        title: snap.title,
        body: snap.body,
        bibliography: snap.bibliography,
        citationStyle: snap.citationStyle,
        baseUrl: snap.originSiteUrl,
        theme: resolveWechatThemeForSites(snap.wechatMeta, snap.siteUrls),
        footnoteLinks:
          typeof snap.wechatMeta?.footnoteLinks === "boolean"
            ? snap.wechatMeta.footnoteLinks
            : true,
        includeTitleHeading: false,
        inlineLocalImages: false,
      });
      const res = await window.studio.syncWechatDrafts({
        docId: snap.docId,
        localFilePath: snap.localFilePath,
        title: snap.title,
        summary: snap.summary,
        body: snap.body,
        bibliography: snap.bibliography,
        citationStyle: snap.citationStyle,
        siteUrls: [...snap.siteUrls],
        existingBindings: snap.existingBindings.map((b) => ({
          siteUrl: b.siteUrl,
          postId: b.postId,
          slug: b.slug,
          status: b.status,
          publishedAt: b.publishedAt,
          publicPath: b.publicPath,
          updatedAt: b.updatedAt,
        })),
        originSiteUrl: snap.originSiteUrl,
        wechatPayload: {
          html: rendered.html,
          plainText: rendered.plainText,
          meta: toPlainWechatMeta(snap.wechatMeta),
          publishMode: "draft",
        },
        force: Boolean(opts?.force),
      });

      for (const r of res.results) {
        if (r.skipped) continue;
        if (r.ok) {
          updateSiteReachability(r.siteUrl, true);
        } else if (!r.authInvalid && isResultOfflineFailure(r)) {
          updateSiteReachability(r.siteUrl, false, r.error ?? null);
        }
      }

      const syncedCount = res.results.filter((r) => r.ok && !r.skipped).length;
      if (syncedCount > 0) {
        if (
          hasActiveDoc.value &&
          docSession === snap.session &&
          res.siteBindings.length > 0
        ) {
          draft.siteBindings = res.siteBindings.map((b) => ({ ...b }));
        }
        void refreshList(true, true);
      }

      if (!opts?.silent) {
        const failed = res.results.filter((r) => !r.ok);
        if (failed.length > 0) {
          const errMsg = failed[0]?.permissionDenied
            ? t("posts.wechatNoDraftPerm")
            : failed[0]?.error || t("posts.wechatDraftSyncFailed");
          emit("toast", errMsg, "error");
        }
      }
    } catch (err) {
      if (!opts?.silent && !isAuthError(err)) {
        emit(
          "toast",
          err instanceof Error ? err.message : String(err),
          "error",
        );
      }
    } finally {
      wechatSyncPromise = null;
    }
  })();
  wechatSyncPromise = run;
  return run;
}

async function flushAndSyncNow() {
  await waitForPendingSiteOps();
  await flushAutoSave();
  if (
    shouldSyncActiveDocOnFlush({
      hasActiveDoc: hasActiveDoc.value,
      status: draft.status,
      id: draft.id,
      body: draft.body,
      localFilePath: draft.localFilePath,
      hasRemoteBinding:
        draft.siteBindings.length > 0 || draft.targetSites.length > 0,
      syncPending: syncPending.value,
      isBlankNewDraft:
        draft.status === "draft" &&
        !draft.id &&
        draft.targetSites.length === 0 &&
        isBlankDraft(draft),
      activeItemSyncState: activeListPost.value?.syncState ?? null,
      activeItemHasPendingLocalImages:
        activeListPost.value?.hasPendingLocalImages,
    })
  ) {
    await syncCurrentDraft({ silent: false });
  }
  if (getEligibleWechatAutoSyncSiteUrls().length > 0) {
    await syncWechatDraftsNow({ silent: false });
  }
  await refreshList(true, true);
}

async function discardPublishedDraft(
  explicitItem?: StudioPostItem,
  siteUrls?: string[],
): Promise<boolean> {
  closeContextMenu();
  if (pushingRemote.value) return false;

  const targetingActive =
    !explicitItem ||
    isSelected(explicitItem) ||
    Boolean(draft.docId && explicitItem.docId === draft.docId) ||
    Boolean(
      draft.localFilePath &&
        explicitItem.localFilePath === draft.localFilePath,
    ) ||
    Boolean(draft.id && draft.id === explicitItem.id);

  const sourceBindings = targetingActive
    ? draft.siteBindings.length > 0
      ? draft.siteBindings
      : draft.id && draft.siteUrl
        ? [{ siteUrl: draft.siteUrl, postId: draft.id, status: draft.status }]
        : []
    : (explicitItem?.siteBindings?.length
        ? explicitItem.siteBindings
        : explicitItem?.id && explicitItem?.siteUrl
          ? [
              {
                siteUrl: explicitItem.siteUrl,
                postId: explicitItem.id,
                status: explicitItem.status,
              },
            ]
          : []);
  const siteFilter =
    siteUrls && siteUrls.length > 0 ? new Set(siteUrls) : null;
  const liveBindings = sourceBindings.filter(
    (b) =>
      !isWechatSiteUrl(b.siteUrl) &&
      isLiveStatus(b.status) &&
      (!siteFilter || siteFilter.has(b.siteUrl)),
  );
  if (liveBindings.length === 0) return false;

  const singleScopedSiteName =
    siteUrls && siteUrls.length === 1 && liveBindings.length === 1
      ? siteDisplayForUrl(liveBindings[0]!.siteUrl)
      : null;
  const confirmMessage = singleScopedSiteName
    ? t("posts.discardConfirmSite", { site: singleScopedSiteName })
    : targetingActive
      ? t("posts.discardConfirmCurrent")
      : t("posts.discardConfirmOther", { title: explicitItem?.title || t("common.untitled") });
  if (!window.confirm(confirmMessage)) {
    return false;
  }

  const sessionAtStart = docSession;
  if (targetingActive) {
    clearTimers();
    syncLiveEditor();
    recordHistory(activeHistoryKey, "before-discard", currentContent());
  }
  pushingRemote.value = true;
  try {
    const res = await window.studio.discardDraftMulti({
      docId: targetingActive ? draft.docId || null : (explicitItem?.docId ?? null),
      localFilePath: targetingActive
        ? draft.localFilePath
        : explicitItem?.localFilePath,
      bindings: liveBindings.map((b) => ({
        siteUrl: b.siteUrl,
        postId: b.postId,
      })),
    });
    if (res.ok) remoteOk.value = true;
    if (
      targetingActive &&
      docSession === sessionAtStart &&
      hasActiveDoc.value &&
      res.post
    ) {
      syncLiveEditor();
      recordHistory(activeHistoryKey, "before-discard", currentContent());
      clearTimers();
      draft.dirty = false;
      loadDraftFromItem(
        {
          ...res.post,
          localFilename: res.localFilePath
            ? shortFilename(res.localFilePath)
            : res.post.localFilename,
        },
        { discardOutgoing: true },
      );
    }
    if (res.errors && res.errors.length > 0) {
      emit("toast", res.errors[0]?.error || t("posts.discardPartialFailed"), "error");
    } else if (singleScopedSiteName) {
      emit("toast", t("posts.discardedSite", { site: singleScopedSiteName }));
    } else {
      emit("toast", t("posts.discardedLive"));
    }
    await refreshList(true, true);
    return Boolean(res.ok);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
    return false;
  } finally {
    pushingRemote.value = false;
  }
}

async function setPostStatusDraft(
  explicitItem: StudioPostItem | null,
  siteUrls?: string[],
): Promise<boolean> {
  closeContextMenu();
  if (pushingRemote.value) return false;

  const targetingActive =
    !explicitItem ||
    isSelected(explicitItem) ||
    Boolean(draft.docId && explicitItem.docId === draft.docId) ||
    Boolean(
      draft.localFilePath &&
        explicitItem.localFilePath === draft.localFilePath,
    ) ||
    Boolean(draft.id && draft.id === explicitItem.id);

  const sourceBindings = targetingActive
    ? draft.siteBindings.length > 0
      ? draft.siteBindings
      : draft.id && draft.siteUrl
        ? [
            {
              siteUrl: draft.siteUrl,
              postId: draft.id,
              status: draft.status,
              publishedAt: draft.publishedAt,
            },
          ]
        : []
    : (explicitItem?.siteBindings?.length
        ? explicitItem.siteBindings
        : explicitItem?.id && explicitItem?.siteUrl
          ? [
              {
                siteUrl: explicitItem.siteUrl,
                postId: explicitItem.id,
                status: explicitItem.status,
                publishedAt: explicitItem.publishedAt,
              },
            ]
          : []);
  const siteFilter =
    siteUrls && siteUrls.length > 0 ? new Set(siteUrls) : null;
  const targetLiveBindings = sourceBindings.filter(
    (b) =>
      !isWechatSiteUrl(b.siteUrl) &&
      isLiveStatus(b.status) &&
      (!siteFilter || siteFilter.has(b.siteUrl)),
  );
  if (targetLiveBindings.length === 0) return false;

  const singleScopedSiteName =
    siteUrls && siteUrls.length === 1 && targetLiveBindings.length === 1
      ? siteDisplayForUrl(targetLiveBindings[0]!.siteUrl)
      : null;
  const titleLabel = targetingActive
    ? draft.title || t("common.untitled")
    : explicitItem?.title || t("common.untitled");
  const confirmMessage = singleScopedSiteName
    ? t("posts.revertConfirmSite", { site: singleScopedSiteName, title: titleLabel })
    : t("posts.revertConfirmAll", { title: titleLabel });
  if (!window.confirm(confirmMessage)) {
    return false;
  }

  const sessionAtStart = docSession;
  pushingRemote.value = true;
  try {
    let target: PublishTarget;
    if (targetingActive) {
      await flushAutoSave();
      if (docSession !== sessionAtStart || !hasActiveDoc.value) return false;
      target = buildActivePublishTarget();
    } else {
      target = await resolvePublishTarget(explicitItem!);
    }
    const res = await window.studio.publishMulti({
      docId: target.docId || null,
      localFilePath: target.localFilePath,
      title: target.title.trim() || t("common.untitled"),
      summary: target.summary,
      body: target.body,
      status: "draft",
      tags: [...target.tags],
      timeMode: "now",
      publishedAt: null,
      bibliography: target.bibliography,
      citationStyle: target.citationStyle,
      siteUrls: targetLiveBindings.map((b) => b.siteUrl),
      existingBindings: sourceBindings.map((b) => ({
        siteUrl: b.siteUrl,
        postId: b.postId,
        slug: "slug" in b ? b.slug : undefined,
        status: b.status,
        publishedAt: b.publishedAt ?? null,
        publicPath: "publicPath" in b ? b.publicPath : undefined,
        updatedAt: "updatedAt" in b ? b.updatedAt : undefined,
      })),
      originSiteUrl: target.siteUrl || null,
    });
    if (
      targetingActive &&
      hasActiveDoc.value &&
      docSession === sessionAtStart &&
      res.post
    ) {
      loadDraftFromItem(res.post, { discardOutgoing: true });
    }
    const fail = res.results.find((r) => !r.ok);
    if (fail) {
      emit("toast", fail.error || t("posts.revertPartialFailed"), "error");
    } else if (singleScopedSiteName) {
      emit("toast", t("posts.revertedSite", { site: singleScopedSiteName }));
    } else {
      emit("toast", t("posts.reverted"));
    }
    await refreshList(true, true);
    return res.ok;
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
    return false;
  } finally {
    pushingRemote.value = false;
  }
}

async function unbindSiteFromContextMenu(
  item: StudioPostItem,
  siteUrl: string,
) {
  closeContextMenu();
  if (pushingRemote.value || busySiteUrls[siteUrl]) return;

  const targetingActive =
    isSelected(item) ||
    Boolean(draft.docId && item.docId === draft.docId) ||
    Boolean(draft.localFilePath && item.localFilePath === draft.localFilePath) ||
    Boolean(draft.id && item.id === draft.id);

  if (targetingActive) {
    await requestUnbindSite(siteUrl, { confirmAlways: true });
    return;
  }

  const binding =
    item.siteBindings.find((b) => b.siteUrl === siteUrl) ??
    (item.id && item.siteUrl === siteUrl
      ? {
          siteUrl: item.siteUrl,
          postId: item.id,
          status: item.status,
        }
      : undefined);
  const siteName = siteDisplayForUrl(siteUrl);
  if (binding) {
    const confirmMsg = isLiveStatus(binding.status)
      ? t("posts.deleteSiteConfirmPublished", { site: siteName })
      : t("posts.deleteSiteConfirmDraft", { site: siteName });
    if (!window.confirm(confirmMsg)) return;
  }

  busySiteUrls[siteUrl] = "unbinding";
  try {
    const existingBindings =
      item.siteBindings.length > 0
        ? item.siteBindings.map((b) => ({
            siteUrl: b.siteUrl,
            postId: b.postId,
            slug: b.slug,
            status: b.status,
            publishedAt: b.publishedAt,
            publicPath: b.publicPath,
            updatedAt: b.updatedAt,
          }))
        : item.id && item.siteUrl
          ? [
              {
                siteUrl: item.siteUrl,
                postId: item.id,
                slug: item.slug,
                status: item.status,
                publishedAt: item.publishedAt,
                publicPath: item.publicPath,
                updatedAt: item.updatedAt,
              },
            ]
          : [];
    const res = await window.studio.unbindPostSite({
      docId: item.docId ?? null,
      localFilePath: item.localFilePath,
      siteUrl,
      postId: binding?.postId ?? null,
      existingBindings,
    });
    if (!res.ok) {
      emit("toast", res.error || t("posts.unbindFailed"), "error");
      return;
    }
    if (!binding) {
      emit("toast", t("posts.unboundCanceled", { site: siteName }));
    } else if (isLiveStatus(binding.status)) {
      emit("toast", t("posts.deletedFromSite", { site: siteName }));
    } else {
      emit("toast", t("posts.deletedDraftFromSite", { site: siteName }));
    }
    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    delete busySiteUrls[siteUrl];
  }
}

async function reloadFromExternal(
  targetPath = externalNotice.value?.filePath,
  auto = false,
) {
  if (!targetPath) return;
  const sessionAtStart = docSession;
  const seqAtStart = editSeq;
  try {
    const local = await window.studio.readLocalFile(targetPath);
    // The read is async. If the user switched posts meanwhile, this file's
    // content belongs to the previous post and must never be applied to the
    // one now open (that wrote post A's text into post B and lost B).
    if (
      !hasActiveDoc.value ||
      docSession !== sessionAtStart ||
      draft.localFilePath !== targetPath
    ) {
      return;
    }
    syncLiveEditor();
    if (
      auto &&
      (draft.dirty ||
        editSeq !== seqAtStart ||
        autoSaving.value ||
        savePromise !== null ||
        syncingDraft.value ||
        pushingRemote.value)
    ) {
      // Edited in the meantime: never auto-overwrite, ask instead.
      externalNotice.value = {
        filePath: targetPath,
        message: t("posts.externalChanged", { filename: shortFilename(targetPath) }),
      };
      return;
    }
    const incoming: HistoryContent = {
      title: local.title ?? draft.title,
      summary: local.summary ?? draft.summary,
      body: local.body,
      tags: local.tags ?? draft.tags,
      bibliography:
        local.bibliography !== undefined
          ? local.bibliography
          : draft.bibliography,
      citationStyle:
        local.citationStyle !== undefined
          ? normalizeCitationStyle(local.citationStyle)
          : draft.citationStyle,
    };
    const contentChanged = !sameContent(incoming, currentContent());
    if (contentChanged) {
      recordHistory(activeHistoryKey, "before-external", currentContent());
    }
    const bodyChanged = local.body !== draft.body;
    clearTimers();
    draft.title = incoming.title;
    draft.summary = local.summary ?? draft.summary;
    draft.body = incoming.body;
    draft.status = local.status ?? draft.status;
    draft.excludeFromRss = Boolean(draft.excludeFromRss);
    draft.tags = [...incoming.tags];
    draft.publishedAt = local.publishedAt ?? draft.publishedAt;
    draft.bibliography = incoming.bibliography;
    draft.citationStyle = normalizeCitationStyle(incoming.citationStyle);
    draft.updatedAt = local.updatedAt ?? draft.updatedAt;
    draft.dirty = false;
    externalNotice.value = null;
    if (bodyChanged) {
      docVersion.value += 1;
    }
    if (contentChanged) {
      recordHistory(activeHistoryKey, "edit", incoming);
    }
    if (!auto) emit("toast", t("posts.externalLoaded"));
  } catch (err) {
    if (!auto) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function deleteFromContextMenu(item: StudioPostItem) {
  closeContextMenu();
  const hasAnyBinding = (item.siteBindings?.length ?? 0) > 0;
  if ((!item.id && !item.localFilePath && !hasAnyBinding) || pushingRemote.value) {
    return;
  }
  if (
    !window.confirm(
      t("posts.deletePostConfirm", { title: item.title || t("common.untitled") }),
    )
  ) {
    return;
  }
  const targetingActive =
    isSelected(item) ||
    (draft.docId && item.docId && draft.docId === item.docId) ||
    (draft.localFilePath &&
      item.localFilePath &&
      draft.localFilePath === item.localFilePath) ||
    (draft.id && item.id && draft.id === item.id);
  if (targetingActive) {
    clearTimers();
  }
  pushingRemote.value = true;
  try {
    if (hasAnyBinding) {
      const res = await window.studio.archiveMulti({
        docId: item.docId ?? null,
        localFilePath: item.localFilePath,
        bindings: item.siteBindings.map((b) => ({
          siteUrl: b.siteUrl,
          postId: b.postId,
        })),
      });
      if (res.errors && res.errors.length > 0) {
        emit("toast", res.errors[0]?.error || t("posts.deletePartialFailed"), "error");
      } else {
        emit("toast", t("posts.deletedPost"));
      }
    } else if (item.id) {
      await window.studio.archivePost({
        siteUrl: item.siteUrl,
        id: item.id,
        localFilePath: item.localFilePath,
      });
      emit("toast", t("posts.deletedPost"));
    } else if (item.localFilePath) {
      await window.studio.deleteLocalFile(item.localFilePath);
      emit("toast", t("posts.deletedDraft"));
    }
    if (targetingActive) {
      resetEditorState();
    }
    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    pushingRemote.value = false;
  }
}

function openSitePostUrl(
  siteUrl?: string | null,
  publicPath?: string | null,
) {
  closeContextMenu();
  if (publicPath && /^https?:\/\//i.test(publicPath.trim())) {
    void window.studio.openExternal(publicPath.trim());
    return;
  }
  if (!siteUrl) return;
  if (isWechatSiteUrl(siteUrl)) {
    void window.studio.openExternal("https://mp.weixin.qq.com/");
    return;
  }
  if (!publicPath) return;
  void window.studio.openExternal(
    `${siteUrl.replace(/\/+$/, "")}${publicPath}`,
  );
}

async function copySitePostUrl(
  siteUrl?: string | null,
  publicPath?: string | null,
) {
  closeContextMenu();
  if (!publicPath && !siteUrl) return;
  let fullUrl = "";
  if (publicPath && /^https?:\/\//i.test(publicPath.trim())) {
    fullUrl = publicPath.trim();
  } else if (siteUrl && publicPath && !isWechatSiteUrl(siteUrl)) {
    fullUrl = `${siteUrl.replace(/\/+$/, "")}${publicPath}`;
  } else {
    return;
  }
  try {
    await navigator.clipboard.writeText(fullUrl);
    emit("toast", t("posts.linkCopied"));
  } catch {
    emit("toast", t("posts.linkCopyFailed"), "error");
  }
}

const sitesWatchSignature = computed(() =>
  props.config.sites
    .map(
      (s) =>
        `${s.url}\0${s.authType}\0${s.alias ?? ""}\0${s.username ?? ""}\0${s.features.posts}`,
    )
    .join("|"),
);

watch(sitesWatchSignature, () => {
  void refreshList(true, true);
});

function buildActiveDraftMirrorSnapshot(): ActiveDraftMirror {
  return {
    id: draft.id || undefined,
    docId: draft.docId || null,
    siteUrl: draft.siteUrl || null,
    targetSites: [...draft.targetSites],
    siteBindings: draft.siteBindings.map((b) => ({ ...b })),
    slug: draft.slug || undefined,
    title: draft.title,
    summary: draft.summary,
    body: draft.body,
    status: draft.status,
    excludeFromRss: draft.excludeFromRss,
    tags: [...draft.tags],
    publishedAt: draft.publishedAt,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    hasUnpublishedDraft: draft.hasUnpublishedDraft,
    draftUpdatedAt: draft.draftUpdatedAt,
    sourceLocale: draft.sourceLocale || null,
    publicPath: draft.publicPath,
    localFilePath: draft.localFilePath,
    dirty: draft.dirty,
  };
}

async function applyRendererBridgeDraftPatch(patch: Record<string, unknown>) {
  const hasTargeted =
    Array.isArray(patch?.edits) || typeof patch?.targetText === "string";
  if (hasTargeted && typeof patch?.body === "string") {
    return {
      ok: false as const,
      code: "VALIDATION_ERROR",
      status: 400,
      error: t("proposal.mutuallyExclusive"),
    };
  }
  if (!hasActiveDoc.value) {
    if (hasTargeted) {
      return {
        ok: false as const,
        code: "CONFLICT",
        status: 409,
        error: t("posts.bridgeNoOpenDoc"),
      };
    }
    const stamp = Date.now();
    loadDraftFromItem({
      key: `new:${stamp}`,
      docId: null,
      siteUrl: null,
      targetSites: [],
      siteBindings: [],
      slug: "",
      title: "",
      summary: "",
      body: "",
      status: "draft",
      tags: [],
      publishedAt: null,
      updatedAt: new Date().toISOString(),
      translationStatus: "missing",
      publicPath: "",
      localFilePath: null,
      localFilename: null,
      syncState: "local-only",
    });
  }
  syncLiveEditor();
  const prevBody = draft.body;
  const bodyRes = applyBridgeBodyPatch(prevBody, patch);
  if (!bodyRes.ok) {
    return {
      ok: false as const,
      code: bodyRes.code,
      status: bodyRes.status,
      error: bodyRes.error,
    };
  }

  cancelPendingAgentAnchors();
  recordHistory(activeHistoryKey, "before-bridge", currentContent());
  if (typeof patch.title === "string") draft.title = patch.title;
  if (typeof patch.summary === "string") draft.summary = patch.summary;
  if (
    !draft.id &&
    (patch.status === "draft" ||
      patch.status === "published" ||
      patch.status === "hidden")
  ) {
    draft.status = patch.status;
  }
  if (typeof patch.excludeFromRss === "boolean") {
    draft.excludeFromRss = patch.excludeFromRss;
  }
  if (Array.isArray(patch.tags)) {
    draft.tags = patch.tags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (patch.publishedAt === null) {
    draft.publishedAt = null;
    draft.hasPublishedAt = true;
  } else if (typeof patch.publishedAt === "string") {
    draft.publishedAt = patch.publishedAt;
    draft.hasPublishedAt = true;
  }
  if (typeof patch.citationStyle === "string") {
    draft.citationStyle = normalizeCitationStyle(patch.citationStyle);
  }
  if (typeof patch.bibliography === "string") {
    if (patch.bibliographyMode === "upsert") {
      await applyIncrementalBibMutation({
        action: "upsert",
        bibtex: patch.bibliography,
      });
    } else {
      candidateBib.value = patch.bibliography;
      await persistBibPoolAsync(patch.bibliography);
      syncCitedBibliography(draft.body);
    }
  }
  if (
    Array.isArray(patch.removeBibliographyKeys) &&
    patch.removeBibliographyKeys.length > 0
  ) {
    await applyIncrementalBibMutation({
      action: "remove",
      keys: patch.removeBibliographyKeys.map((k) => String(k)),
    });
  }
  if (bodyRes.changed || typeof patch.body === "string") {
    const finalBody = applyBodyPatchInPlace(bodyRes.nextBody);
    cancelPendingAgentAnchors();
    syncCitedBibliography(finalBody);
    agentDocRevision.value += 1;
    if (
      agentDocKey.value &&
      finalBody !== prevBody &&
      typeof window.studio?.rebaseAgentCommentAnchors === "function"
    ) {
      await window.studio
        .rebaseAgentCommentAnchors({
          docKey: agentDocKey.value,
          localFilePath: draft.localFilePath,
          siteUrl: draft.siteUrl || null,
          prevBody,
          nextBody: finalBody,
        })
        .catch(() => {});
      await refreshAgentThreadsForActiveDoc();
    }
    void nextTick().then(scheduleMeasureCommentAnchors);
  }
  markDirty();
  emit("toast", t("posts.bridgeUpdated"));
  return {
    ok: true as const,
    activeDraft: buildActiveDraftMirrorSnapshot(),
  };
}

let bridgeMirrorTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => ({
    hasActiveDoc: hasActiveDoc.value,
    id: draft.id,
    docId: draft.docId,
    siteUrl: draft.siteUrl,
    targetSites: draft.targetSites,
    siteBindings: draft.siteBindings,
    slug: draft.slug,
    title: draft.title,
    summary: draft.summary,
    body: draft.body,
    status: draft.status,
    tags: draft.tags,
    publishedAt: draft.publishedAt,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    hasUnpublishedDraft: draft.hasUnpublishedDraft,
    draftUpdatedAt: draft.draftUpdatedAt,
    sourceLocale: draft.sourceLocale,
    publicPath: draft.publicPath,
    localFilePath: draft.localFilePath,
    dirty: draft.dirty,
  }),
  (val) => {
    if (bridgeMirrorTimer) clearTimeout(bridgeMirrorTimer);
    bridgeMirrorTimer = setTimeout(() => {
      void window.studio.setActiveDraft(
        val.hasActiveDoc
          ? {
              id: val.id || undefined,
              docId: val.docId || null,
              siteUrl: val.siteUrl || null,
              targetSites: [...val.targetSites],
              siteBindings: val.siteBindings.map((b) => ({ ...b })),
              slug: val.slug || undefined,
              title: val.title,
              summary: val.summary,
              body: val.body,
              status: val.status,
              tags: [...val.tags],
              publishedAt: val.publishedAt,
              bibliography: val.bibliography,
              citationStyle: val.citationStyle,
              hasUnpublishedDraft: val.hasUnpublishedDraft,
              draftUpdatedAt: val.draftUpdatedAt,
              sourceLocale: val.sourceLocale || null,
              publicPath: val.publicPath,
              localFilePath: val.localFilePath,
              dirty: val.dirty,
            }
          : null,
      );
    }, 250);
  },
  { deep: true },
);

const unsubscribers: (() => void)[] = [];

function onWindowFocus() {
  void flushAndSyncNow();
  if (hasActiveDoc.value && zoteroBinding.value) {
    void syncActiveZotero({ manual: false });
  }
}

function onOnline() {
  browserOnline.value = true;
  void flushAndSyncNow();
}

function onOffline() {
  browserOnline.value = false;
}

function onGlobalPointerDown(event: PointerEvent) {
  const target = event.target;
  if (
    sitePickerOpen.value &&
    target instanceof Node &&
    !sitePickerRef.value?.contains(target)
  ) {
    sitePickerOpen.value = false;
  }
  if (
    contextMenu.value &&
    target instanceof Node &&
    !contextMenuRef.value?.contains(target)
  ) {
    closeContextMenu();
  }
}

function onGlobalKeyDown(event: KeyboardEvent) {
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "f"
  ) {
    if (
      !hasActiveDoc.value ||
      publishModalOpen.value ||
      wechatPreviewOpen.value ||
      historyPreviewEntry.value
    ) {
      return;
    }
    event.preventDefault();
    openFindBar();
    return;
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    event.key.toLowerCase() === "g" &&
    findOpen.value
  ) {
    event.preventDefault();
    stepFindMatch(event.shiftKey ? -1 : 1);
    return;
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === "/"
  ) {
    if (
      !hasActiveDoc.value ||
      publishModalOpen.value ||
      wechatPreviewOpen.value ||
      historyPreviewEntry.value
    ) {
      return;
    }
    const target = event.target;
    if (target instanceof Element && target.closest(".cm-editor")) {
      return;
    }
    event.preventDefault();
    toggleSourceMode();
    return;
  }
  if (event.key !== "Escape") return;
  if (historyPreviewEntry.value) {
    historyPreviewEntry.value = null;
    return;
  }
  if (findOpen.value) {
    closeFindBar();
    return;
  }
  if (referencesOpen.value) {
    referencesOpen.value = false;
    return;
  }
  if (historyOpen.value) {
    historyOpen.value = false;
    return;
  }
  if (resolvedHistoryOpen.value) {
    resolvedHistoryOpen.value = false;
    return;
  }
  if (contextMenu.value) {
    closeContextMenu();
    return;
  }
  if (sitePickerOpen.value) {
    sitePickerOpen.value = false;
  }
}

onMounted(() => {
  void refreshList(false, false, { localOnly: true }).then(() =>
    refreshList(true, true),
  );
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("pointerdown", onGlobalPointerDown);
  window.addEventListener("keydown", onGlobalKeyDown);
  window.addEventListener("scroll", closeContextMenu, true);
  window.addEventListener("resize", closeContextMenu);
  window.addEventListener("blur", closeContextMenu);
  nowTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 30000);
  reconnectTimer = setInterval(() => {
    if (hasPendingDrafts.value) {
      void flushAndSyncNow();
    }
  }, 15000);

  unsubscribers.push(
    () => window.removeEventListener("focus", onWindowFocus),
    () => window.removeEventListener("online", onOnline),
    () => window.removeEventListener("offline", onOffline),
    () => window.removeEventListener("pointerdown", onGlobalPointerDown),
    () => window.removeEventListener("keydown", onGlobalKeyDown),
    () => window.removeEventListener("scroll", closeContextMenu, true),
    () => window.removeEventListener("resize", closeContextMenu),
    () => window.removeEventListener("blur", closeContextMenu),
    window.studio.onWorkspaceChanged((payload) => {
      void refreshList(true, true);
      if (
        hasActiveDoc.value &&
        draft.localFilePath &&
        payload.filePath === draft.localFilePath &&
        payload.type === "updated"
      ) {
        if (
          autoSaving.value ||
          syncingDraft.value ||
          pushingRemote.value ||
          syncPending.value
        ) {
          return;
        }
        syncLiveEditor();
        if (!draft.dirty) {
          void reloadFromExternal(payload.filePath, true);
        } else {
          externalNotice.value = {
            filePath: payload.filePath,
            message: t("posts.externalChanged", { filename: payload.filename }),
          };
        }
      }
    }),
    window.studio.onBridgeDraftPatch((patch) => {
      void applyRendererBridgeDraftPatch(patch);
    }),
    typeof window.studio?.onBridgeApplyDraftPatch === "function"
      ? window.studio.onBridgeApplyDraftPatch((patch) =>
          applyRendererBridgeDraftPatch(patch),
        )
      : () => {},
    typeof window.studio?.onAgentGetLiveDoc === "function"
      ? window.studio.onAgentGetLiveDoc((payload) => {
          if (!hasActiveDoc.value || payload?.docKey !== agentDocKey.value) {
            return { activeDocMatched: false };
          }
          syncLiveEditor();
          return {
            activeDocMatched: true,
            title: draft.title,
            summary: draft.summary,
            tags: [...draft.tags],
            body: draft.body,
            docRevision: agentDocRevision.value,
            bibliography: editorBibPool.value,
            siteUrl: draft.siteUrl || null,
          };
        })
      : () => {},
    typeof window.studio?.onAgentApplyLiveEdit === "function"
      ? window.studio.onAgentApplyLiveEdit((payload) => {
          if (!hasActiveDoc.value || payload?.docKey !== agentDocKey.value) {
            return {
              ok: false,
              activeDocMatched: false,
              reason: "inactive_doc",
              message: t("posts.editorSwitchedDoc"),
            };
          }
          syncLiveEditor();
          const prevBody = draft.body;
          const res = applyMarkdownEditProposal(prevBody, {
            targetText: String(payload.targetText ?? ""),
            replacement: String(payload.replacement ?? ""),
            contextBefore: payload.contextBefore ?? null,
            contextAfter: payload.contextAfter ?? null,
          });
          if (!res.ok) {
            return {
              ok: false,
              activeDocMatched: true,
              reason: res.reason,
              message: res.message,
              latestBody: prevBody,
              latestDocRevision: agentDocRevision.value,
              latestBibliography: editorBibPool.value,
            };
          }
          cancelPendingAgentAnchors();
          recordHistory(activeHistoryKey, "before-agent", currentContent());
          const finalBody = applyBodyPatchInPlace(res.nextBody);
          cancelPendingAgentAnchors();
          syncCitedBibliography(finalBody);
          agentDocRevision.value += 1;
          markDirty();
          void nextTick().then(scheduleMeasureCommentAnchors);
          return {
            ok: true,
            activeDocMatched: true,
            prevBody,
            nextBody: finalBody,
            startOffset: res.startOffset,
            endOffset: res.endOffset,
            docRevision: agentDocRevision.value,
            appliedInRenderer: true,
          };
        })
      : () => {},
    typeof window.studio?.onAgentApplyLiveBib === "function"
      ? window.studio.onAgentApplyLiveBib(async (payload) => {
          if (!hasActiveDoc.value || payload?.docKey !== agentDocKey.value) {
            return { activeDocMatched: false };
          }
          const result = await applyIncrementalBibMutation({
            action: payload.action === "remove" ? "remove" : "upsert",
            bibtex: payload.bibtex,
            keys: payload.keys,
          });
          return {
            ...result,
            activeDocMatched: true,
            appliedInRenderer: true,
          };
        })
      : () => {},
    window.studio.onFlushBeforeClose(async () => {
      await flushAutoSave();
      await localSaveChain;
      await historyChain;
    }),
    typeof window.studio?.onBridgeRefreshRequest === "function"
      ? window.studio.onBridgeRefreshRequest(async () => {
          await refreshList(true, true);
          return { ok: true };
        })
      : window.studio.onBridgeRefresh(() => {
          void refreshList(true, true);
        }),
    typeof window.studio?.onAgentEvent === "function"
      ? window.studio.onAgentEvent((event) => {
          if (
            event.type === "comments_changed" &&
            hasActiveDoc.value &&
            event.docKey === agentDocKey.value
          ) {
            void refreshAgentThreadsForActiveDoc();
            return;
          }
          if (
            event.type === "bibliography_updated" &&
            hasActiveDoc.value &&
            event.docKey === agentDocKey.value
          ) {
            if (!event.appliedInRenderer && typeof event.nextPool === "string") {
              candidateBib.value = event.nextPool;
              persistBibPool(event.nextPool);
              if (syncCitedBibliography(draft.body)) {
                markDirty();
              }
            }
            return;
          }
          if (
            event.type === "document_edited" &&
            hasActiveDoc.value &&
            event.docKey === agentDocKey.value
          ) {
            if (event.appliedInRenderer) {
              void refreshAgentThreadsForActiveDoc();
              void nextTick().then(scheduleMeasureCommentAnchors);
              return;
            }
            syncLiveEditor();
            cancelPendingAgentAnchors();
            recordHistory(activeHistoryKey, "before-agent", currentContent());
            const finalBody = applyBodyPatchInPlace(event.nextBody);
            cancelPendingAgentAnchors();
            syncCitedBibliography(finalBody);
            agentDocRevision.value += 1;
            markDirty();
            void refreshAgentThreadsForActiveDoc();
            void nextTick().then(scheduleMeasureCommentAnchors);
          }
        })
      : () => {},
    window.studio.onMenuCommand((cmd) => {
      if (cmd === "new-post") void createNewDraft();
      else if (cmd === "save-local") void flushAndSyncNow();
      else if (cmd === "push-remote" && hasActiveDoc.value) {
        void openPublishModal();
      } else if (cmd === "export" && hasActiveDoc.value) {
        void openExportModal();
      } else if (cmd === "find" && hasActiveDoc.value) {
        openFindBar();
      }
    }),
    typeof window.studio?.onEnrichmentUpdated === "function"
      ? window.studio.onEnrichmentUpdated((event) => {
          if (event.type !== "synced") return;
          const canReplaceSummaryWithAi = (
            existing: string | undefined,
          ): boolean => {
            const trimmed = (existing ?? "").trim();
            if (!trimmed) return true;
            const prev = (event.previousSummary ?? "").trim();
            return Boolean(prev) && trimmed === prev;
          };
          const matchesDoc = (item: {
            docId?: string | null;
            localFilePath?: string | null;
          }) =>
            Boolean(
              (event.docId && item.docId === event.docId) ||
                (event.localFilePath &&
                  item.localFilePath === event.localFilePath),
            );
          const idx = posts.value.findIndex((p) => matchesDoc(p));
          const current = idx >= 0 ? posts.value[idx] : undefined;
          if (current) {
            const nextBindings = (current.siteBindings ?? []).map((b) => {
              const updatedBinding = event.bindings?.[b.siteUrl];
              if (!updatedBinding) return b;
              return {
                ...b,
                slug: updatedBinding.slug ?? b.slug,
                publicPath: updatedBinding.publicPath ?? b.publicPath,
                updatedAt: updatedBinding.updatedAt ?? b.updatedAt,
              };
            });
            const primaryUpdated = nextBindings.find((b) => b.publicPath);
            posts.value[idx] = {
              ...current,
              siteUrl: current.siteUrl ?? null,
              ...(event.sourceLocale ? { sourceLocale: event.sourceLocale } : {}),
              ...(event.translations ? { translations: event.translations } : {}),
              translationStatus: "ready",
              siteBindings: nextBindings,
              ...(primaryUpdated?.publicPath
                ? { publicPath: primaryUpdated.publicPath }
                : {}),
              ...(event.summarySource === "ai" &&
              event.summary &&
              canReplaceSummaryWithAi(current.summary)
                ? { summary: event.summary }
                : {}),
            };
          }
          if (hasActiveDoc.value && matchesDoc(draft)) {
            if (event.sourceLocale) {
              draft.sourceLocale = event.sourceLocale;
            }
            if (event.translations) {
              draft.translations = event.translations;
            }
            draft.translationStatus = "ready";
            if (event.bindings) {
              draft.siteBindings = draft.siteBindings.map((b) => {
                const updatedBinding = event.bindings?.[b.siteUrl];
                if (!updatedBinding) return b;
                return {
                  ...b,
                  slug: updatedBinding.slug ?? b.slug,
                  publicPath: updatedBinding.publicPath ?? b.publicPath,
                  updatedAt: updatedBinding.updatedAt ?? b.updatedAt,
                };
              });
              const primaryUpdated = draft.siteBindings.find((b) => b.publicPath);
              if (primaryUpdated?.publicPath) {
                draft.publicPath = primaryUpdated.publicPath;
              }
            }
            if (
              event.summarySource === "ai" &&
              event.summary &&
              canReplaceSummaryWithAi(draft.summary)
            ) {
              draft.summary = event.summary;
            }
          }
        })
      : () => {},
  );
});

onBeforeUnmount(() => {
  flushPendingAgentAnchors();
  sheetResizeObserver?.disconnect();
  sheetResizeObserver = null;
  if (anchorMeasureRaf !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(anchorMeasureRaf);
    anchorMeasureRaf = null;
  }
  clearTimers();
  stopZoteroPolling();
  if (reconnectTimer) {
    clearInterval(reconnectTimer);
    reconnectTimer = null;
  }
  if (nowTimer) {
    clearInterval(nowTimer);
    nowTimer = null;
  }
  if (bridgeMirrorTimer) clearTimeout(bridgeMirrorTimer);
  for (const unsub of unsubscribers) unsub();
});
</script>
