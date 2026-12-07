<template>
  <WorkspaceShell>
    <template #sidebar-header>
      <div class="sidebar-mode-switch" role="tablist" aria-label="侧栏内容">
        <button
          class="sidebar-mode-btn"
          :class="{ active: sidebarMode === 'posts' }"
          role="tab"
          :aria-selected="sidebarMode === 'posts'"
          type="button"
          @click="sidebarMode = 'posts'"
        >
          文章
        </button>
        <button
          class="sidebar-mode-btn"
          :class="{ active: sidebarMode === 'outline' }"
          role="tab"
          :aria-selected="sidebarMode === 'outline'"
          :disabled="!hasActiveDoc"
          :title="hasActiveDoc ? '文档大纲' : '打开文章后可查看大纲'"
          type="button"
          @click="sidebarMode = 'outline'"
        >
          大纲
        </button>
      </div>
      <button
        v-if="sidebarMode === 'posts'"
        class="btn btn-primary btn-sm"
        type="button"
        @click="createNewDraft"
      >
        + 新建
      </button>
    </template>

    <template v-if="sidebarMode === 'posts'" #sidebar-top>
      <input
        v-model="search"
        class="search-input"
        placeholder="搜索标题或标签..."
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
        aria-label="文档大纲"
      >
        <div v-if="headings.length === 0" class="muted outline-empty">
          添加 # / ## 标题后自动生成大纲
        </div>
        <button
          v-for="(h, idx) in headings"
          :key="idx"
          class="outline-item"
          :style="{ paddingLeft: `${8 + (h.level - 1) * 12}px` }"
          :title="h.text"
          type="button"
          @click="crepeRef?.scrollToHeading(idx)"
        >
          {{ h.text || "（空标题）" }}
        </button>
      </nav>
      <template v-else>
        <div v-if="loading" class="muted" style="padding: 16px">
          加载文章列表...
        </div>
        <div
          v-else-if="filteredPosts.length === 0"
          class="muted"
          style="padding: 16px"
        >
          暂无匹配文章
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
          <div class="post-item-title">{{ item.title || "无标题" }}</div>
          <div class="post-item-meta">
            <span
              class="badge"
              :class="statusBadgeClass(item.status, item.publishedAt)"
            >
              {{ statusLabel(item.status, item.publishedAt) }}
            </span>
            <span v-if="item.hasDraft" class="badge badge-modified">
              有草稿
            </span>
            <span
              v-if="
                isOffline &&
                (item.syncState === 'modified' ||
                  item.syncState === 'local-only')
              "
              class="badge badge-modified"
            >
              待同步
            </span>
            <span>{{ formatShortDate(postDisplayDate(item)) }}</span>
          </div>
        </button>
      </template>
    </template>

    <template #topbar-left>
      <button
        v-if="hasActiveDoc"
        class="btn btn-quiet btn-sm"
        :class="{ active: referencesOpen }"
        type="button"
        @click="toggleReferencesPanel"
      >
        参考文献<template v-if="bibEntryCount > 0">
          ({{ bibEntryCount }})
        </template>
        <span
          v-if="zoteroBinding"
          class="zotero-dot"
          :class="{
            synced: zoteroStatus === 'synced',
            syncing: zoteroStatus === 'syncing',
            offline: zoteroStatus === 'offline' || zoteroStatus === 'error',
          }"
        />
      </button>
      <button
        v-if="hasActiveDoc"
        class="btn btn-quiet btn-sm"
        :class="{ active: historyOpen }"
        type="button"
        title="本地编辑历史（不会同步）"
        @click="toggleHistoryPanel"
      >
        历史
      </button>
    </template>

    <template #topbar-right>
      <template v-if="hasActiveDoc">
        <span v-if="saveStateLabel" class="muted" style="font-size: 12px">
          {{ saveStateLabel }}
        </span>
        <button
          v-if="
            isLiveStatus(draft.status) && !isDraftScheduled && draft.publicPath
          "
          class="btn btn-quiet btn-sm"
          type="button"
          title="在浏览器打开文章"
          @click="openPublicPostUrl(draft.publicPath)"
        >
          查看 ↗
        </button>
        <div
          v-if="showPublishAction"
          ref="publishMenuRef"
          class="split-btn-wrap"
        >
          <div class="split-btn">
            <button
              class="btn btn-primary btn-sm split-btn-main"
              type="button"
              :disabled="pushingRemote"
              title="发布 (Cmd+Shift+S)"
              @click="handlePrimaryPublish"
            >
              {{ publishActionLabel }}
            </button>
            <button
              class="btn btn-primary btn-sm split-btn-caret"
              type="button"
              :disabled="pushingRemote"
              aria-label="更多发布选项"
              aria-haspopup="menu"
              :aria-expanded="publishMenuOpen"
              @click="publishMenuOpen = !publishMenuOpen"
            >
              ▾
            </button>
          </div>
          <div v-if="publishMenuOpen" class="dropdown-menu" role="menu">
            <template v-if="draft.status === 'draft'">
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="publishImmediatelyFromMenu"
              >
                <span class="dropdown-item-title">立即发布</span>
                <span class="dropdown-item-desc">
                  立即公开文章，发布时间设为当前时间
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="hidePostAction(null)"
              >
                <span class="dropdown-item-title">隐藏发布</span>
                <span class="dropdown-item-desc">
                  生成可访问链接，但不在博客列表、RSS 与 Sitemap 中展示
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="openScheduleModal()"
              >
                <span class="dropdown-item-title">定时发布…</span>
                <span class="dropdown-item-desc">
                  指定发布时间，未来时间将自动定时公开
                </span>
              </button>
            </template>
            <template v-else-if="draft.status === 'hidden'">
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="updateHiddenFromMenu"
              >
                <span class="dropdown-item-title">
                  {{ isDraftScheduled ? "立即生效" : "更新隐藏内容" }}
                </span>
                <span class="dropdown-item-desc">
                  {{
                    isDraftScheduled
                      ? "立即使当前隐藏文章链接生效，仍不进入公开列表"
                      : "保留隐藏状态并将当前草稿更新到链接页面"
                  }}
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="makePublicFromHidden(null)"
              >
                <span class="dropdown-item-title">公开文章</span>
                <span class="dropdown-item-desc">
                  转为已发布状态并展示在公开博客列表中
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="openScheduleModal()"
              >
                <span class="dropdown-item-title">
                  {{ isDraftScheduled ? "修改定时发布…" : "定时发布…" }}
                </span>
                <span class="dropdown-item-desc">
                  指定发布时间，未来时间将自动定时公开
                </span>
              </button>
            </template>
            <template v-else>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="publishImmediatelyFromMenu"
              >
                <span class="dropdown-item-title">
                  {{ isDraftScheduled ? "立即发布" : "立即发布更新" }}
                </span>
                <span class="dropdown-item-desc">
                  {{
                    isDraftScheduled
                      ? "立即公开文章，发布时间设为当前时间"
                      : "将当前草稿修改发布到线上"
                  }}
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="openScheduleModal()"
              >
                <span class="dropdown-item-title">
                  {{ isDraftScheduled ? "修改定时发布…" : "定时发布…" }}
                </span>
                <span class="dropdown-item-desc">
                  指定发布时间，未来时间将自动定时公开
                </span>
              </button>
            </template>
            <template v-if="isLiveStatus(draft.status) && draft.id">
              <div class="dropdown-divider" role="separator" />
              <button
                v-if="draft.hasUnpublishedDraft"
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="discardPublishedDraft()"
              >
                <span class="dropdown-item-title">放弃草稿</span>
                <span class="dropdown-item-desc">
                  丢弃未发布的修改，恢复为当前线上版本
                </span>
              </button>
              <button
                v-if="draft.status === 'published'"
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="hidePostAction(null)"
              >
                <span class="dropdown-item-title">设为隐藏</span>
                <span class="dropdown-item-desc">
                  从列表与订阅隐藏，仍可通过原链接访问
                </span>
              </button>
              <button
                class="dropdown-item"
                type="button"
                role="menuitem"
                @click="setPostStatusDraft(null)"
              >
                <span class="dropdown-item-title">转为草稿</span>
                <span class="dropdown-item-desc">
                  从公开页面下线并退回草稿箱
                </span>
              </button>
            </template>
          </div>
        </div>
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
            载入外部修改
          </button>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="externalNotice = null"
          >
            忽略
          </button>
        </div>
      </div>
    </template>

    <div v-if="!hasActiveDoc" class="empty-state">
      <p style="font-size: 16px; color: var(--text); margin: 0">
        选择左侧文章开始写作，或新建一篇草稿
      </p>
      <button class="btn btn-primary" type="button" @click="createNewDraft">
        + 新建文章
      </button>
    </div>

    <template v-else>
      <div class="document-scroll">
        <div
          class="document-sheet"
          :class="{ 'has-doc-references': hasDocReferences }"
        >
          <input
            v-model="draft.title"
            class="doc-title-input"
            placeholder="输入文章标题..."
            @input="markDirty()"
          />
          <div class="doc-meta">
            <div class="doc-tags-row" aria-label="文章标签">
              <span class="doc-word-count">{{ wordCount }} 字</span>
              <span v-for="tag in draft.tags" :key="tag" class="doc-tag-chip">
                <span># {{ tag }}</span>
                <button
                  class="doc-tag-remove"
                  type="button"
                  :aria-label="`移除标签 ${tag}`"
                  @click="removeTag(tag)"
                >
                  ×
                </button>
              </span>
              <input
                v-model="tagInput"
                class="doc-tag-input"
                placeholder="+ 添加标签"
                @keydown="onTagKeydown"
                @blur="commitTagInput"
              />
            </div>
            <div
              v-if="
                isLiveStatus(draft.status) &&
                (draft.publishedAt || draft.hasUnpublishedDraft)
              "
              class="doc-subline"
            >
              <span v-if="draft.publishedAt">
                {{ isDraftScheduled ? "计划于 " : "发布于 "
                }}{{ formatDateTimeDisplay(draft.publishedAt) }}
              </span>
              <span v-if="draft.publishedAt && draft.hasUnpublishedDraft"
                >·</span
              >
              <span v-if="draft.hasUnpublishedDraft">有未发布草稿</span>
            </div>
          </div>

          <CrepeEditor
            ref="crepeRef"
            :model-value="draft.body"
            :doc-key="docVersion"
            :base-url="baseUrl"
            :bibliography="editorBibPool"
            :citation-style="draft.citationStyle"
            @update:model-value="onCrepeUpdate"
            @headings="headings = $event"
            @citation-stats="onCitationStats"
            @image-uploaded="onImageUploaded"
            @image-upload-error="onImageUploadError"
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
              <span>未找到：</span>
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
      </div>

      <aside v-if="historyOpen" class="history-panel" aria-label="编辑历史">
        <div class="history-panel-head">
          <p class="outline-title">编辑历史</p>
          <button
            class="btn btn-quiet btn-xs"
            type="button"
            aria-label="关闭"
            @click="historyOpen = false"
          >
            ✕
          </button>
        </div>
        <p class="muted history-panel-hint">
          仅保存在本机，不会同步。打开、编辑（约每 30 秒一条）以及外部 / AI 修改、恢复、放弃草稿之前都会自动记录。
        </p>
        <div
          v-if="historyListDesc.length === 0"
          class="muted"
          style="font-size: 12px"
        >
          暂无记录
        </div>
        <div v-for="entry in historyListDesc" :key="entry.id" class="history-item">
          <div class="history-item-top">
            <span class="history-item-time">{{ formatHistoryTime(entry.at) }}</span>
            <span class="badge">{{ historyReasonLabels[entry.reason] ?? entry.reason }}</span>
            <span class="muted">{{ entry.body.replace(/\s+/g, "").length }} 字</span>
          </div>
          <div class="history-item-actions">
            <button
              class="btn btn-quiet btn-sm"
              type="button"
              @click="historyPreviewEntry = entry"
            >
              预览
            </button>
            <button
              class="btn btn-sm"
              type="button"
              @click="restoreHistoryEntry(entry)"
            >
              恢复此版本
            </button>
          </div>
        </div>
      </aside>

      <ReferencesPanel
        v-if="referencesOpen"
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
          v-if="
            isLiveStatus(contextMenu.item.status) && contextMenu.item.hasDraft
          "
          class="context-menu-item"
          type="button"
          role="menuitem"
          :disabled="pushingRemote"
          @click="publishFromContextMenu(contextMenu.item, { mode: 'update' })"
        >
          {{
            contextMenu.item.status === "hidden" ? "更新隐藏内容" : "发布更新"
          }}
        </button>
        <template v-if="contextMenu.item.status === 'draft'">
          <button
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="
              publishFromContextMenu(contextMenu.item, { mode: 'immediate' })
            "
          >
            发布
          </button>
          <button
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="hidePostAction(contextMenu.item)"
          >
            隐藏发布
          </button>
        </template>
        <button
          v-else-if="
            contextMenu.item.status === 'published' &&
            isScheduledTimestamp(
              contextMenu.item.status,
              contextMenu.item.publishedAt,
            )
          "
          class="context-menu-item"
          type="button"
          role="menuitem"
          :disabled="pushingRemote"
          @click="
            publishFromContextMenu(contextMenu.item, { mode: 'immediate' })
          "
        >
          立即发布
        </button>
        <button
          v-else-if="contextMenu.item.status === 'hidden'"
          class="context-menu-item"
          type="button"
          role="menuitem"
          :disabled="pushingRemote"
          @click="makePublicFromHidden(contextMenu.item)"
        >
          公开文章
        </button>
        <button
          class="context-menu-item"
          type="button"
          role="menuitem"
          :disabled="pushingRemote"
          @click="scheduleFromContextMenu(contextMenu.item)"
        >
          {{
            isScheduledTimestamp(
              contextMenu.item.status,
              contextMenu.item.publishedAt,
            )
              ? "修改定时发布…"
              : "定时发布…"
          }}
        </button>
        <template
          v-if="
            isLiveStatus(contextMenu.item.status) &&
            contextMenu.item.publicPath &&
            !isScheduledTimestamp(
              contextMenu.item.status,
              contextMenu.item.publishedAt,
            )
          "
        >
          <button
            class="context-menu-item"
            type="button"
            role="menuitem"
            @click="openPublicPostUrl(contextMenu.item.publicPath)"
          >
            在浏览器打开
          </button>
          <button
            class="context-menu-item"
            type="button"
            role="menuitem"
            @click="copyPublicPostUrl(contextMenu.item.publicPath)"
          >
            复制链接
          </button>
        </template>
        <template v-if="contextMenu.item.id || contextMenu.item.localFilePath">
          <div class="context-menu-divider" role="separator" />
          <button
            v-if="
              contextMenu.item.id &&
              isLiveStatus(contextMenu.item.status) &&
              contextMenu.item.hasDraft
            "
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="discardPublishedDraft(contextMenu.item)"
          >
            放弃草稿
          </button>
          <button
            v-if="
              contextMenu.item.id && contextMenu.item.status === 'published'
            "
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="hidePostAction(contextMenu.item)"
          >
            设为隐藏
          </button>
          <button
            v-if="contextMenu.item.id && isLiveStatus(contextMenu.item.status)"
            class="context-menu-item"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="setPostStatusDraft(contextMenu.item)"
          >
            转为草稿
          </button>
          <button
            class="context-menu-item danger"
            type="button"
            role="menuitem"
            :disabled="pushingRemote"
            @click="deleteFromContextMenu(contextMenu.item)"
          >
            删除
          </button>
        </template>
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
              历史版本预览 · {{ formatHistoryTime(historyPreviewEntry.at) }}
              <span class="badge">{{
                historyReasonLabels[historyPreviewEntry.reason] ??
                historyPreviewEntry.reason
              }}</span>
            </h3>
            <button
              class="btn btn-quiet btn-sm modal-close"
              type="button"
              aria-label="关闭"
              @click="historyPreviewEntry = null"
            >
              ✕
            </button>
          </div>
          <div class="history-preview-body">
            <h1 class="history-preview-title">
              {{ historyPreviewEntry.title || "无标题" }}
            </h1>
            <div class="history-preview-meta">
              <span>{{ historyPreviewEntry.body.replace(/\s+/g, "").length }} 字</span>
              <span
                v-for="tag in historyPreviewEntry.tags"
                :key="tag"
                class="doc-tag-chip"
                ># {{ tag }}</span
              >
            </div>
            <CrepeEditor
              readonly
              :model-value="historyPreviewEntry.body"
              :doc-key="`history:${historyPreviewEntry.id}`"
              :base-url="baseUrl"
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
              关闭
            </button>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              @click="restoreFromPreview"
            >
              恢复此版本
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="scheduleModalOpen"
        class="modal-backdrop"
        @click.self="closeScheduleModal"
      >
        <div
          class="modal-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-modal-title"
        >
          <div class="modal-header">
            <h3 id="schedule-modal-title" class="modal-title">
              {{ scheduleModalScheduled ? "修改定时发布时间" : "定时发布" }}
            </h3>
            <button
              class="btn btn-quiet btn-sm modal-close"
              type="button"
              :disabled="pushingRemote"
              aria-label="关闭"
              @click="closeScheduleModal"
            >
              ✕
            </button>
          </div>
          <form class="modal-body" @submit.prevent="confirmSchedulePublish">
            <div
              v-if="scheduleTarget && !scheduleTarget.isActive"
              class="modal-target-name"
            >
              文章：{{ scheduleTarget.title || "无标题" }}
            </div>
            <div class="modal-presets">
              <button
                class="pill-btn"
                type="button"
                @click="setPresetSchedule('hour')"
              >
                1 小时后
              </button>
              <button
                class="pill-btn"
                type="button"
                @click="setPresetSchedule('tomorrow-morning')"
              >
                明早 09:00
              </button>
              <button
                class="pill-btn"
                type="button"
                @click="setPresetSchedule('tomorrow-evening')"
              >
                明晚 20:00
              </button>
            </div>
            <div class="field-group">
              <label class="field-label" for="schedule-datetime-input">
                发布时间
              </label>
              <input
                id="schedule-datetime-input"
                ref="scheduleInputRef"
                v-model="scheduleInput"
                class="field-input"
                type="datetime-local"
                required
                @input="scheduleError = ''"
              />
              <span v-if="scheduleError" class="modal-error">
                {{ scheduleError }}
              </span>
            </div>
            <div class="modal-footer">
              <button
                class="btn btn-sm"
                type="button"
                :disabled="pushingRemote"
                @click="closeScheduleModal"
              >
                取消
              </button>
              <button
                class="btn btn-primary btn-sm"
                type="submit"
                :disabled="pushingRemote"
              >
                {{ pushingRemote ? "保存中..." : "确认定时发布" }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Teleport>
  </WorkspaceShell>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import type {
  CitationStyle,
  EditHistoryEntry,
  EditHistoryReason,
  PostStatus,
  PostTranslation,
  StudioConfigView,
  StudioPostItem,
  SyncState,
  ZoteroCollectionBinding,
  ZoteroCollectionItem,
} from "../types/studio";
import CrepeEditor, {
  type CitationStatsPayload,
  type HeadingItem,
} from "./CrepeEditor.vue";
import ReferencesPanel from "./ReferencesPanel.vue";
import WorkspaceShell from "./WorkspaceShell.vue";
import {
  isBlankDraft,
  normalizeBodyForCompare,
} from "@mxr612/blog-cli/draft-compare";
import {
  mergeBibtexPools,
  pruneBibtexForMarkdown,
} from "@mxr612/blog-cli/bibtex";
import {
  normalizeCitationStyle,
  parseBibtexEntries,
} from "../utils/citations";
import {
  canAutoSyncPostStatus,
  hasLocalImagesInMarkdown,
  hasPendingDraftItems,
  hasStagedLocalImagesInMarkdown,
  resolveZoteroSyncDecision,
  shouldSyncActiveDocOnFlush,
} from "../utils/post-sync";

const props = defineProps<{
  config: StudioConfigView;
}>();

const emit = defineEmits<{
  toast: [message: string, kind?: "info" | "error"];
}>();

const statusTabs: { value: PostStatus; label: string }[] = [
  { value: "draft", label: "草稿" },
  { value: "published", label: "已发布" },
  { value: "hidden", label: "已隐藏" },
];

function isLiveStatus(status: PostStatus | string): boolean {
  return status === "published" || status === "hidden";
}

const posts = ref<StudioPostItem[]>([]);
const loading = ref(true);
const remoteOk = ref(true);
const browserOnline = ref(
  typeof navigator === "undefined" ? true : navigator.onLine,
);
const isOffline = computed(() => !remoteOk.value || !browserOnline.value);
const baseUrl = ref(props.config.baseUrl);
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

const sidebarMode = ref<"posts" | "outline">("posts");
const referencesOpen = ref(false);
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
const tagInput = ref("");

interface PublishTarget {
  isActive: boolean;
  id?: string;
  title: string;
  body: string;
  status: PostStatus;
  tags: string[];
  publishedAt: string | null;
  bibliography: string;
  citationStyle: CitationStyle;
  hasUnpublishedDraft: boolean;
  localFilePath: string | null;
}

const publishMenuRef = ref<HTMLElement | null>(null);
const publishMenuOpen = ref(false);
const contextMenuRef = ref<HTMLElement | null>(null);
const contextMenu = ref<{
  x: number;
  y: number;
  item: StudioPostItem;
} | null>(null);
const scheduleTarget = ref<PublishTarget | null>(null);
const scheduleModalOpen = ref(false);
const scheduleInputRef = ref<HTMLInputElement | null>(null);
const scheduleInput = ref("");
const scheduleError = ref("");
const nowMs = ref(Date.now());

const autoSaving = ref(false);
const syncPending = ref(false);
const syncingDraft = ref(false);
const pushingRemote = ref(false);

const hasActiveDoc = ref(false);
watch(hasActiveDoc, (open) => {
  if (!open) sidebarMode.value = "posts";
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
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setInterval> | null = null;
let nowTimer: ReturnType<typeof setInterval> | null = null;
let savePromise: Promise<void> | null = null;
let savePendingAfterFlight = false;
let lastAccountKey = `${props.config.baseUrl}\0${props.config.username ?? ""}`;

const draft = reactive({
  id: "" as string,
  slug: "" as string,
  title: "",
  summary: "",
  body: "",
  status: "draft" as PostStatus,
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
  dirty: false,
});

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

const scheduleModalScheduled = computed(() =>
  Boolean(
    scheduleTarget.value &&
    isScheduledTimestamp(
      scheduleTarget.value.status,
      scheduleTarget.value.publishedAt,
    ),
  ),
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
      if (statusFilter.value !== null) {
        const matchesStatus = item.status === statusFilter.value;
        const matchesPublishedDraft =
          statusFilter.value === "draft" && Boolean(item.hasDraft);
        if (!matchesStatus && !matchesPublishedDraft) {
          return false;
        }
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
    posts: posts.value,
  }),
);

const activeListPost = computed(() => {
  if (!hasActiveDoc.value) return null;
  return (
    posts.value.find(
      (item) =>
        (draft.id && item.id === draft.id) ||
        (draft.localFilePath && item.localFilePath === draft.localFilePath) ||
        item.key === activeKey.value,
    ) ?? null
  );
});

const showPublishAction = computed(
  () =>
    draft.status === "draft" ||
    draft.hasUnpublishedDraft ||
    isDraftScheduled.value,
);

const publishActionLabel = computed(() => {
  if (pushingRemote.value) return "处理中...";
  if (draft.status === "draft") return "发布";
  if (draft.status === "hidden") {
    return isDraftScheduled.value && !draft.hasUnpublishedDraft
      ? "立即生效"
      : "更新隐藏";
  }
  if (isDraftScheduled.value && !draft.hasUnpublishedDraft) return "立即发布";
  return "发布更新";
});

const saveStateLabel = computed(() => {
  if (!hasActiveDoc.value) return "";
  if (isLiveStatus(draft.status)) {
    if (draft.hasUnpublishedDraft) return "有未发布修改";
    if (draft.status === "hidden") {
      return isDraftScheduled.value ? "定时隐藏" : "已隐藏";
    }
    return isDraftScheduled.value ? "已定时发布" : "已发布";
  }
  return "";
});

function statusLabel(status: PostStatus | string, publishedAt?: string | null) {
  if (status === "published") {
    return isScheduledTimestamp(status, publishedAt) ? "定时发布" : "已发布";
  }
  if (status === "hidden") return "已隐藏";
  return "草稿";
}

function statusBadgeClass(
  status: PostStatus | string,
  publishedAt?: string | null,
) {
  if (status === "hidden") return "badge-hidden";
  if (status !== "published") return "";
  return isScheduledTimestamp(status, publishedAt)
    ? "badge-scheduled"
    : "badge-published";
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
        emit("toast", "已连接 Zotero，但该文件夹下暂无文献条目");
      } else if (bibChanged) {
        emit(
          "toast",
          `已从 Zotero 同步 ${poolCount} 条候选文献（正文已引用 ${citedCount} 条）`,
        );
      } else {
        emit(
          "toast",
          `Zotero 文献已是最新（候选 ${poolCount} 条，正文已引用 ${citedCount} 条）`,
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

function persistBibPool(bibtex: string) {
  if (!draft.id && !draft.localFilePath) return;
  void window.studio
    .setBibPool({
      postId: draft.id || null,
      localFilePath: draft.localFilePath,
      bibtex,
    })
    .catch(() => {});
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
      });
    }
    emit(
      "toast",
      `已导入候选 .bib（${count} 条，正文已引用 ${citedCount} 条），并解除 Zotero 文件夹绑定`,
    );
  } else {
    emit("toast", `已导入候选 .bib（${count} 条，正文已引用 ${citedCount} 条）`);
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
      });
    }
  }
  candidateBib.value = "";
  if (draft.id || draft.localFilePath) {
    void window.studio
      .clearBibPool({
        postId: draft.id || null,
        localFilePath: draft.localFilePath,
      })
      .catch(() => {});
  }
  if (draft.bibliography) {
    draft.bibliography = "";
    markDirty();
  }
  emit("toast", "已清空当前文章的 .bib 数据");
}

function onInsertCitation(key: string) {
  crepeRef.value?.insertCitation(key);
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
      })
      .catch(() => {});
  }
  emit("toast", "已解除 Zotero 文件夹绑定，已保留当前 .bib");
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
  publishMenuOpen.value = false;
  contextMenu.value = null;
  scheduleModalOpen.value = false;
  scheduleTarget.value = null;
  savePendingAfterFlight = false;
  docSession += 1;
  selectToken += 1;
  pendingSelectKey.value = null;
  activeHistoryKey = "";
  historyPreviewEntry.value = null;
  historyEntries.value = [];
  hasActiveDoc.value = false;
  activeKey.value = "";
  externalNotice.value = null;
  draft.id = "";
  draft.slug = "";
  draft.title = "";
  draft.summary = "";
  draft.body = "";
  draft.status = "draft";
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
  draft.dirty = false;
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

function toLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInputValue(val: string): string | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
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
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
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
    slug: draft.slug,
    title: draft.title,
    summary: draft.summary,
    body: draft.body,
    status: draft.status,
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
    post: {
      id: snap.id || undefined,
      slug: snap.slug || undefined,
      title: snap.title,
      summary: snap.summary,
      body: snap.body,
      status: snap.status,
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
): Promise<{ filePath: string; id?: string | null }> {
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
  recordHistory(snap.historyKey, "edit", snap);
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
      migrateHistory(snap.historyKey, finalKey);
    }
    void refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit(
        "toast",
        `「${snap.title || "无标题"}」的修改未能写入本地文件，已保留在编辑历史中：${
          err instanceof Error ? err.message : String(err)
        }`,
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
  body: string;
  tags: string[];
  bibliography: string;
  citationStyle: string;
}

const historyOpen = ref(false);
const historyEntries = ref<EditHistoryEntry[]>([]);
let activeHistoryKey = "";
let historyChain: Promise<unknown> = Promise.resolve();

function queueHistory<T>(task: () => Promise<T>): Promise<T | undefined> {
  const run = historyChain.then(task).catch(() => undefined);
  historyChain = run;
  return run;
}

function currentContent(): HistoryContent {
  return {
    title: draft.title,
    body: draft.body,
    tags: [...draft.tags],
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
  };
}

function sameContent(a: HistoryContent, b: HistoryContent) {
  return (
    a.title === b.title &&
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
) {
  if (!docKey) return;
  const entry = {
    reason,
    title: content.title,
    body: content.body,
    tags: [...content.tags],
    bibliography: content.bibliography,
    citationStyle: content.citationStyle,
  };
  void queueHistory(async () => {
    const entries = await window.studio.recordEditHistory({ docKey, entry });
    if (docKey === activeHistoryKey) historyEntries.value = entries;
  });
}

function migrateHistory(fromKey: string, toKey: string) {
  if (!fromKey || !toKey || fromKey === toKey) return;
  void queueHistory(async () => {
    const entries = await window.studio.migrateEditHistory({ fromKey, toKey });
    if (toKey === activeHistoryKey) historyEntries.value = entries;
  });
}

function loadActiveHistory() {
  const key = activeHistoryKey;
  if (!key) return;
  void queueHistory(async () => {
    const entries = await window.studio.listEditHistory({ docKey: key });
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
  migrateHistory(prevKey, nextKey);
}

function applyHistoryContent(entry: HistoryContent) {
  const bodyChanged = entry.body !== draft.body;
  draft.title = entry.title;
  draft.body = entry.body;
  draft.tags = [...entry.tags];
  draft.bibliography = entry.bibliography;
  draft.citationStyle = normalizeCitationStyle(
    entry.citationStyle || draft.citationStyle,
  );
  if (bodyChanged) docVersion.value += 1;
  markDirty();
}

function formatHistoryTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const historyReasonLabels: Record<EditHistoryReason, string> = {
  open: "打开",
  edit: "编辑",
  "before-external": "外部修改前",
  "before-bridge": "AI / CLI 修改前",
  "before-restore": "恢复前",
  "before-discard": "放弃草稿前",
  "before-remote": "远端替换前",
  "before-close": "关闭前",
};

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
    emit("toast", "当前内容与该版本相同");
    return;
  }
  recordHistory(activeHistoryKey, "before-restore", cur);
  applyHistoryContent(entry);
  emit(
    "toast",
    `已恢复 ${formatHistoryTime(entry.at)} 的版本（恢复前的内容已存入历史）`,
  );
}

function toggleHistoryPanel() {
  historyOpen.value = !historyOpen.value;
  if (historyOpen.value) {
    referencesOpen.value = false;
    loadActiveHistory();
  }
}

function toggleReferencesPanel() {
  referencesOpen.value = !referencesOpen.value;
  if (referencesOpen.value) {
    historyOpen.value = false;
  }
}

function loadDraftFromItem(
  item: StudioPostItem,
  options: { discardOutgoing?: boolean } = {},
) {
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
  publishMenuOpen.value = false;
  contextMenu.value = null;
  scheduleModalOpen.value = false;
  scheduleTarget.value = null;
  savePendingAfterFlight = false;
  hasActiveDoc.value = true;
  activeKey.value = item.key;
  const status = item.status ?? "draft";
  const staged = isLiveStatus(status) ? item.draft : null;
  const effectiveTitle = staged ? staged.title : (item.title ?? "");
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

  draft.id = item.id ?? "";
  draft.slug = item.slug ?? "";
  draft.title = effectiveTitle;
  draft.summary = item.summary ?? "";
  draft.body = effectiveBody;
  draft.status = status;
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
  draft.hasUnpublishedDraft = Boolean(
    isLiveStatus(status) &&
    (staged || item.hasDraft || item.syncState === "modified"),
  );
  draft.draftUpdatedAt = item.draftUpdatedAt ?? staged?.updatedAt ?? null;
  draft.publicPath = item.publicPath ?? "";
  draft.localFilePath = item.localFilePath ?? null;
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
  historyEntries.value = [];
  recordHistory(activeHistoryKey, "open", currentContent());
  loadActiveHistory();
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

function canAutoSyncStatus(status: PostStatus, id: string) {
  return canAutoSyncPostStatus(status, id);
}

function scheduleAutoSync() {
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  if (!hasActiveDoc.value || !canAutoSyncStatus(draft.status, draft.id)) {
    syncPending.value = false;
    return;
  }
  syncPending.value = true;
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    void syncCurrentDraft();
  }, 1200);
}

function markDirty() {
  draft.dirty = true;
  if (isLiveStatus(draft.status)) {
    draft.hasUnpublishedDraft = true;
  }
  editSeq += 1;
  scheduleAutoSave();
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
  draft.body = markdown;
  syncCitedBibliography(markdown);
  markDirty();
}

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
    id: draft.id || undefined,
    title: draft.title,
    body: currentBody,
    status: draft.status,
    tags: [...draft.tags],
    publishedAt: draft.publishedAt,
    bibliography: draft.bibliography,
    citationStyle: draft.citationStyle,
    hasUnpublishedDraft: draft.hasUnpublishedDraft,
    localFilePath: draft.localFilePath,
  };
}

function validateTargetForPublish(target: {
  title: string;
  body: string;
}): boolean {
  if (!target.title.trim()) {
    emit("toast", "请先填写文章标题", "error");
    return false;
  }
  if (!target.body.trim()) {
    emit("toast", "文章正文不能为空", "error");
    return false;
  }
  return true;
}

function validateBeforePublish(): boolean {
  return validateTargetForPublish(buildActivePublishTarget());
}

function defaultScheduleInput(): string {
  const target = new Date(Date.now() + 60 * 60 * 1000);
  target.setMinutes(0, 0, 0);
  return toLocalInputValue(target.toISOString());
}

function setPresetSchedule(
  kind: "hour" | "tomorrow-morning" | "tomorrow-evening",
) {
  const target = new Date();
  if (kind === "hour") {
    target.setTime(target.getTime() + 60 * 60 * 1000);
    target.setSeconds(0, 0);
  } else {
    target.setDate(target.getDate() + 1);
    target.setHours(kind === "tomorrow-morning" ? 9 : 20, 0, 0, 0);
  }
  scheduleInput.value = toLocalInputValue(target.toISOString());
  scheduleError.value = "";
}

async function handlePrimaryPublish() {
  publishMenuOpen.value = false;
  if (!hasActiveDoc.value || pushingRemote.value) return;
  if (draft.status === "draft") {
    await pushToSite("published", {
      clearPublishedAt: true,
      toastMessage: "文章已发布",
    });
    return;
  }
  if (draft.status === "hidden") {
    await updateHiddenFromMenu();
    return;
  }
  if (isDraftScheduled.value && !draft.hasUnpublishedDraft) {
    await pushToSite("published", {
      clearPublishedAt: true,
      toastMessage: "文章已立即发布",
    });
    return;
  }
  await pushToSite("published", {
    toastMessage: isDraftScheduled.value ? "已更新定时发布" : "已发布更新",
  });
}

async function publishImmediatelyFromMenu() {
  publishMenuOpen.value = false;
  if (!hasActiveDoc.value || pushingRemote.value) return;
  if (draft.status === "draft" || isDraftScheduled.value) {
    await pushToSite("published", {
      clearPublishedAt: true,
      toastMessage: draft.status === "draft" ? "文章已发布" : "文章已立即发布",
    });
    return;
  }
  await pushToSite("published", { toastMessage: "已发布更新" });
}

async function updateHiddenFromMenu() {
  publishMenuOpen.value = false;
  if (!hasActiveDoc.value || pushingRemote.value) return;
  if (isDraftScheduled.value && !draft.hasUnpublishedDraft) {
    await pushToSite("hidden", {
      clearPublishedAt: true,
      toastMessage: "隐藏文章已生效",
    });
    return;
  }
  await pushToSite("hidden", { toastMessage: "已更新隐藏文章" });
}

function openPostContextMenu(event: MouseEvent, item: StudioPostItem) {
  publishMenuOpen.value = false;
  const menuW = 196;
  const menuH = 260;
  const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuW));
  const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuH));
  contextMenu.value = { x, y, item };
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
        id: item.id,
        title: local.title ?? item.title,
        body: local.body,
        status: localStatus,
        tags: [...(local.tags ?? item.tags)],
        publishedAt: local.publishedAt ?? item.publishedAt ?? null,
        bibliography: local.bibliography ?? item.bibliography ?? "",
        citationStyle: normalizeCitationStyle(
          local.citationStyle ?? item.citationStyle,
        ),
        hasUnpublishedDraft: isLiveStatus(localStatus),
        localFilePath: item.localFilePath,
      };
    } catch {
      // Fallback to item snapshot
    }
  }
  if (item.id && remoteOk.value) {
    try {
      const fresh = await window.studio.getPost(item.id);
      const staged = isLiveStatus(fresh.status) ? fresh.draft : null;
      return {
        isActive: false,
        id: fresh.id ?? item.id,
        title: staged ? staged.title : (fresh.title ?? ""),
        body: staged ? staged.body : (fresh.body ?? ""),
        status: fresh.status,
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
      };
    } catch {
      // Fallback to cached item
    }
  }
  const staged = isLiveStatus(item.status) ? item.draft : null;
  return {
    isActive: false,
    id: item.id,
    title: staged ? staged.title : (item.title ?? ""),
    body: staged ? staged.body : (item.body ?? ""),
    status: item.status,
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
    hasUnpublishedDraft: Boolean(
      isLiveStatus(item.status) &&
      (staged || item.hasDraft || item.syncState === "modified"),
    ),
    localFilePath: item.localFilePath,
  };
}

async function saveTargetStatusToSite(
  target: PublishTarget,
  targetStatus: PostStatus,
  options: {
    toastMessage?: string;
    publishedAt?: string | null;
    hasPublishedAt?: boolean;
    clearPublishedAt?: boolean;
  } = {},
): Promise<boolean> {
  if (target.isActive) {
    return pushToSite(targetStatus, options);
  }
  if (isLiveStatus(targetStatus) && !validateTargetForPublish(target)) {
    return false;
  }

  pushingRemote.value = true;
  try {
    await window.studio.saveRemotePost({
      id: target.id || undefined,
      title: target.title.trim(),
      body: target.body,
      status: targetStatus,
      tags: [...target.tags],
      publishedAt:
        options.publishedAt !== undefined
          ? options.publishedAt
          : target.publishedAt,
      hasPublishedAt: Boolean(options.hasPublishedAt),
      clearPublishedAt: options.clearPublishedAt,
      bibliography: target.bibliography,
      citationStyle: target.citationStyle,
      localFilePath: target.localFilePath,
      writeLocal: true,
    });
    nowMs.value = Date.now();
    remoteOk.value = true;
    emit(
      "toast",
      options.toastMessage ??
        (targetStatus === "hidden"
          ? target.status === "hidden"
            ? "已更新隐藏文章"
            : "文章已设为隐藏"
          : target.status === "published"
            ? "已发布更新"
            : "文章已发布"),
    );
    await refreshList(true, true);
    return true;
  } catch (err) {
    if (!isAuthError(err)) {
      if (isNetworkError(err)) {
        remoteOk.value = false;
      }
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
    return false;
  } finally {
    pushingRemote.value = false;
  }
}

async function publishTargetToSite(
  target: PublishTarget,
  options: {
    toastMessage?: string;
    publishedAt?: string | null;
    hasPublishedAt?: boolean;
    clearPublishedAt?: boolean;
  } = {},
): Promise<boolean> {
  return saveTargetStatusToSite(target, "published", options);
}

async function publishFromContextMenu(
  item: StudioPostItem,
  options: { mode: "immediate" | "update" },
) {
  closeContextMenu();
  if (pushingRemote.value) return;
  try {
    const target = await resolvePublishTarget(item);
    if (options.mode === "immediate") {
      await publishTargetToSite(target, {
        clearPublishedAt: true,
        toastMessage:
          target.status === "published" ? "文章已立即发布" : "文章已发布",
      });
      return;
    }
    const nextStatus: PostStatus =
      target.status === "hidden" ? "hidden" : "published";
    await saveTargetStatusToSite(target, nextStatus, {
      toastMessage:
        nextStatus === "hidden"
          ? "已更新隐藏文章"
          : isScheduledTimestamp(target.status, target.publishedAt)
            ? "已更新定时发布"
            : "已发布更新",
    });
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function hidePostAction(explicitItem: StudioPostItem | null) {
  publishMenuOpen.value = false;
  closeContextMenu();
  if (pushingRemote.value) return;

  if (!explicitItem) {
    if (!hasActiveDoc.value) return;
    await pushToSite("hidden", {
      clearPublishedAt: draft.status === "draft" || isDraftScheduled.value,
      toastMessage: "文章已设为隐藏（仅可通过链接访问）",
    });
    return;
  }

  try {
    const target = await resolvePublishTarget(explicitItem);
    await saveTargetStatusToSite(target, "hidden", {
      clearPublishedAt:
        target.status === "draft" ||
        isScheduledTimestamp(target.status, target.publishedAt),
      toastMessage: "文章已设为隐藏（仅可通过链接访问）",
    });
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function makePublicFromHidden(explicitItem: StudioPostItem | null) {
  publishMenuOpen.value = false;
  closeContextMenu();
  if (pushingRemote.value) return;

  if (!explicitItem) {
    if (!hasActiveDoc.value) return;
    await pushToSite("published", {
      clearPublishedAt: isDraftScheduled.value,
      toastMessage: "文章已公开",
    });
    return;
  }

  try {
    const target = await resolvePublishTarget(explicitItem);
    await saveTargetStatusToSite(target, "published", {
      clearPublishedAt: isScheduledTimestamp(target.status, target.publishedAt),
      toastMessage: "文章已公开",
    });
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function scheduleFromContextMenu(item: StudioPostItem) {
  closeContextMenu();
  if (pushingRemote.value) return;
  try {
    const target = await resolvePublishTarget(item);
    await openScheduleModal(target);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function openScheduleModal(explicitTarget?: PublishTarget) {
  publishMenuOpen.value = false;
  closeContextMenu();
  if (pushingRemote.value) return;
  const target =
    explicitTarget ?? (hasActiveDoc.value ? buildActivePublishTarget() : null);
  if (!target || !validateTargetForPublish(target)) return;

  nowMs.value = Date.now();
  scheduleTarget.value = target;
  scheduleInput.value =
    isScheduledTimestamp(target.status, target.publishedAt) &&
    target.publishedAt
      ? toLocalInputValue(target.publishedAt)
      : defaultScheduleInput();
  scheduleError.value = "";
  scheduleModalOpen.value = true;
  await nextTick();
  scheduleInputRef.value?.focus();
}

function closeScheduleModal() {
  if (pushingRemote.value) return;
  scheduleModalOpen.value = false;
  scheduleTarget.value = null;
  scheduleError.value = "";
}

async function confirmSchedulePublish() {
  if (pushingRemote.value) return;
  const target =
    scheduleTarget.value ??
    (hasActiveDoc.value ? buildActivePublishTarget() : null);
  if (!target) return;
  const iso = fromLocalInputValue(scheduleInput.value);
  if (!iso) {
    scheduleError.value = "请选择有效的发布时间";
    return;
  }
  const isFuture = Date.parse(iso) > Date.now();
  const ok = await publishTargetToSite(target, {
    publishedAt: iso,
    hasPublishedAt: true,
    toastMessage: isFuture
      ? `已设置定时发布（${formatDateTimeDisplay(iso)}）`
      : `已发布（${formatDateTimeDisplay(iso)}）`,
  });
  if (ok) {
    scheduleModalOpen.value = false;
    scheduleTarget.value = null;
    scheduleError.value = "";
  }
}

function onImageUploaded(payload: { url: string; offline: boolean }) {
  if (payload.offline) {
    remoteOk.value = false;
    emit("toast", "当前离线，图片已暂存本地，联网后将自动上传至图床");
    return;
  }
  emit("toast", `图片已上传：${payload.url}`);
}

function onImageUploadError(err: unknown) {
  if (!isAuthError(err)) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

function upsertLocalPostInList(
  snap: {
    id: string;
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
      (snap.id && p.id === snap.id) ||
      p.localFilePath === filePath ||
      p.key === snap.activeKeySnap,
  );
  const existing = idx >= 0 ? posts.value[idx] : undefined;
  const nextItem: StudioPostItem = {
    ...(existing ?? {}),
    id: snap.id || existing?.id,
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
      "zh" | "en" | undefined,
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
    key: snap.id || existing?.key || `local:${filePath}`,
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

async function refreshList(preserveCurrent = true, silent = false) {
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
    const res = await window.studio.listPosts();
    if (seq !== listSeq || res.baseUrl !== props.config.baseUrl) {
      return;
    }
    baseUrl.value = res.baseUrl;
    if (!res.authenticated) {
      remoteOk.value = false;
      posts.value = [];
      resetEditorState();
      return;
    }
    nowMs.value = Date.now();
    posts.value = res.items;
    remoteOk.value = res.remoteOk;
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
          (draft.id && p.id === draft.id) ||
          (draft.localFilePath && p.localFilePath === draft.localFilePath),
      );
      if (match) {
        activeKey.value = match.key;
        if (!draft.dirty && !autoSaving.value && !syncingDraft.value) {
          draft.id = match.id ?? draft.id;
          draft.slug = match.slug;
          draft.updatedAt = match.updatedAt;
          draft.hasUnpublishedDraft = Boolean(
            isLiveStatus(match.status) &&
            (match.draft || match.hasDraft || match.syncState === "modified"),
          );
          if (!draft.hasUnpublishedDraft) {
            draft.publishedAt = match.publishedAt ?? null;
          }
          const effectiveMatchBody =
            isLiveStatus(match.status) && match.draft
              ? match.draft.body
              : match.body;
          if (
            listIsCurrent &&
            hasLocalImagesInMarkdown(draft.body) &&
            !hasLocalImagesInMarkdown(effectiveMatchBody) &&
            effectiveMatchBody !== draft.body
          ) {
            recordHistory(activeHistoryKey, "before-remote", currentContent());
            draft.body = effectiveMatchBody;
            emit("toast", "已自动将本地暂存图片上传至图床");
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
      } else if (draft.id && res.remoteOk && listIsCurrent) {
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
    if (hasUnsyncedLocalFile(item)) {
      const next = await fetchItemForEditing(item);
      // A later click (or a reset) superseded this one while we were waiting.
      if (token !== selectToken) return;
      loadDraftFromItem(next);
      return;
    }
    // Open the list copy immediately; the network fetch only revalidates it.
    loadDraftFromItem(item);
    if (item.id && remoteOk.value) {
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
    item.summary ?? "",
  ]);
}

async function revalidateOpenedPost(
  item: StudioPostItem,
  session: number,
  seq: number,
) {
  let fresh: StudioPostItem;
  try {
    fresh = { ...item, ...(await window.studio.getPost(item.id!)) };
  } catch {
    return;
  }
  // Only replace the open copy while the user has not touched it.
  if (
    docSession !== session ||
    editSeq !== seq ||
    draft.dirty ||
    autoSaving.value ||
    savePromise !== null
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
        hasDraft: isLiveStatus(localStatus),
      };
    } catch {
      // Fallback to item snapshot
    }
  }

  if (item.id && remoteOk.value) {
    try {
      const fresh = await window.studio.getPost(item.id);
      return { ...item, ...fresh };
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
  const stamp = Date.now();
  loadDraftFromItem({
    key: `new:${stamp}`,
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
  if (!draft.id && !draft.localFilePath && isBlankDraft(draft)) {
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
    const savedHistoryKey = historyKeyOf(savedId, res.filePath, snap.key);

    if (hasActiveDoc.value && docSession === sessionAtStart) {
      const isFirstLocalPath = !draft.localFilePath && Boolean(res.filePath);
      draft.localFilePath = res.filePath;
      if (!draft.id && res.id) draft.id = res.id;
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
      upsertLocalPostInList(
        {
          ...snap,
          id: savedId,
          publishedAt: isLiveStatus(snap.status)
            ? (activeListPost.value?.publishedAt ?? snap.publishedAt)
            : snap.publishedAt,
          updatedAt: savedAt,
          hasPendingLocalImages:
            hasStagedLocalImagesInMarkdown(snap.body) ||
            Boolean(activeListPost.value?.hasPendingLocalImages),
          ...(isLiveStatus(snap.status)
            ? {
                hasDraft: true,
                draftUpdatedAt: savedAt,
              }
            : {}),
        },
        res.filePath,
        savedId ? "modified" : "local-only",
      );
      if (
        editSeq === seqAtStart &&
        canAutoSyncStatus(snap.status, savedId) &&
        !(snap.status === "draft" && !savedId && isBlankDraft(snap))
      ) {
        scheduleAutoSync();
      }
    } else if (savedHistoryKey !== snap.historyKey) {
      migrateHistory(snap.historyKey, savedHistoryKey);
    }
    recordHistory(savedHistoryKey, "edit", snap);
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

async function syncCurrentDraft() {
  if (!hasActiveDoc.value || pushingRemote.value || syncingDraft.value) {
    return;
  }
  await flushAutoSave();
  if (
    !hasActiveDoc.value ||
    draft.dirty ||
    !canAutoSyncStatus(draft.status, draft.id) ||
    (draft.status === "draft" && !draft.id && isBlankDraft(draft))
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
  const sentBody = draft.body;

  try {
    const res =
      isLiveStatus(draft.status) && draft.id
        ? await window.studio.savePostDraft({
            id: draft.id,
            title: draft.title.trim(),
            body: draft.body,
            tags: [...draft.tags],
            publishedAt: draft.publishedAt,
            hasPublishedAt: draft.hasPublishedAt,
            bibliography: draft.bibliography,
            citationStyle: draft.citationStyle,
            localFilePath: draft.localFilePath,
            writeLocal: true,
          })
        : await window.studio.saveRemotePost({
            id: draft.id || undefined,
            title: draft.title.trim(),
            body: draft.body,
            status: "draft",
            tags: [...draft.tags],
            publishedAt: draft.publishedAt,
            hasPublishedAt: draft.hasPublishedAt,
            bibliography: draft.bibliography,
            citationStyle: draft.citationStyle,
            localFilePath: draft.localFilePath,
            writeLocal: true,
          });

    remoteOk.value = true;
    if (hasActiveDoc.value && docSession === sessionAtStart) {
      syncLiveEditor();
      if (!prevPostId && res.post.id && snapLocalPath) {
        // Not awaited: everything below must run in the same tick as the
        // session check above.
        if (zoteroBinding.value) {
          void window.studio
            .migrateZoteroBinding({
              fromLocalFilePath: snapLocalPath,
              toPostId: res.post.id,
            })
            .catch(() => {});
        }
        void window.studio
          .migrateBibPool({
            fromLocalFilePath: snapLocalPath,
            toPostId: res.post.id,
          })
          .catch(() => {});
      }
      draft.id = res.post.id ?? draft.id;
      draft.slug = res.post.slug;
      draft.updatedAt = res.post.updatedAt;
      draft.publicPath = res.post.publicPath;
      draft.sourceLocale = res.post.sourceLocale ?? draft.sourceLocale;
      draft.translationStatus = res.post.translationStatus;
      draft.translations = res.post.translations;
      draft.localFilePath = res.localFilePath;
      activeKey.value = res.post.id ?? res.post.slug;

      const hasStagedDraft = Boolean(
        isLiveStatus(res.post.status) && (res.post.draft || res.post.hasDraft),
      );
      const nextDraftUpdatedAt =
        res.post.draft?.updatedAt ?? res.post.draftUpdatedAt ?? null;
      draft.hasUnpublishedDraft = hasStagedDraft;
      draft.draftUpdatedAt = nextDraftUpdatedAt;

      ensureActiveHistoryKey();
      if (
        editSeq === seqAtStart &&
        draft.body === sentBody &&
        !res.localWriteSkipped
      ) {
        const uploadedCount = res.uploadedImageCount ?? 0;
        if (
          uploadedCount > 0 &&
          typeof res.post.body === "string" &&
          res.post.body !== draft.body
        ) {
          recordHistory(activeHistoryKey, "before-remote", currentContent());
          draft.body = res.post.body;
          emit("toast", `已自动上传 ${uploadedCount} 张本地暂存图片至图床`);
        }
        draft.dirty = false;
        draft.hasPublishedAt = false;
        upsertLocalPostInList(
          {
            id: res.post.id ?? "",
            slug: res.post.slug,
            title: res.post.title,
            summary: res.post.summary,
            body: res.post.body,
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
          "synced",
        );
      } else {
        // The user kept editing while this request was in flight. The newer
        // content must be saved (and synced) again: leaving `dirty` false here
        // used to let a post switch skip that save and lose the edits.
        draft.dirty = true;
        scheduleAutoSave();
      }
    }
  } catch (err) {
    if (!isAuthError(err) && isNetworkError(err)) {
      remoteOk.value = false;
    }
  } finally {
    syncingDraft.value = false;
    syncPending.value = false;
  }
}

async function flushAndSyncNow() {
  await flushAutoSave();
  if (
    shouldSyncActiveDocOnFlush({
      hasActiveDoc: hasActiveDoc.value,
      status: draft.status,
      id: draft.id,
      body: draft.body,
      localFilePath: draft.localFilePath,
      syncPending: syncPending.value,
      isBlankNewDraft:
        draft.status === "draft" && !draft.id && isBlankDraft(draft),
      activeItemSyncState: activeListPost.value?.syncState ?? null,
      activeItemHasPendingLocalImages:
        activeListPost.value?.hasPendingLocalImages,
    })
  ) {
    await syncCurrentDraft();
  }
  await refreshList(true, true);
}

async function pushToSite(
  targetStatus?: PostStatus,
  options: {
    toastMessage?: string;
    publishedAt?: string | null;
    hasPublishedAt?: boolean;
    clearPublishedAt?: boolean;
  } = {},
): Promise<boolean> {
  if (!hasActiveDoc.value) return false;
  const prevStatus = draft.status;
  const nextStatus = targetStatus ?? draft.status;
  if (isLiveStatus(nextStatus)) {
    if (!validateBeforePublish()) return false;
  } else {
    syncLiveEditor();
  }

  clearTimers();
  pushingRemote.value = true;
  const prevPostId = draft.id;
  const prevLocalPath = draft.localFilePath;
  const sessionAtStart = docSession;
  try {
    await flushAutoSave();
    if (docSession !== sessionAtStart || !hasActiveDoc.value) {
      // The user switched posts while the pre-publish save ran; publishing
      // whatever is open now would target the wrong post.
      return false;
    }
    const sentSeq = editSeq;
    const sentBody = draft.body;
    const res = await window.studio.saveRemotePost({
      id: draft.id || undefined,
      title: draft.title.trim(),
      body: draft.body,
      status: nextStatus,
      tags: [...draft.tags],
      publishedAt:
        options.publishedAt !== undefined
          ? options.publishedAt
          : draft.publishedAt,
      hasPublishedAt:
        options.hasPublishedAt !== undefined
          ? options.hasPublishedAt
          : draft.hasPublishedAt,
      clearPublishedAt: options.clearPublishedAt,
      bibliography: draft.bibliography,
      citationStyle: draft.citationStyle,
      localFilePath: draft.localFilePath,
      writeLocal: true,
    });
    if (!prevPostId && res.post.id && prevLocalPath) {
      if (zoteroBinding.value) {
        void window.studio
          .migrateZoteroBinding({
            fromLocalFilePath: prevLocalPath,
            toPostId: res.post.id,
          })
          .catch(() => {});
      }
      void window.studio
        .migrateBibPool({
          fromLocalFilePath: prevLocalPath,
          toPostId: res.post.id,
        })
        .catch(() => {});
    }
    nowMs.value = Date.now();
    remoteOk.value = true;
    const sameDoc = hasActiveDoc.value && docSession === sessionAtStart;
    if (sameDoc) syncLiveEditor();
    const editedMeanwhile =
      sameDoc &&
      (editSeq !== sentSeq ||
        draft.body !== sentBody ||
        Boolean(res.localWriteSkipped));
    if (sameDoc && !editedMeanwhile) {
      if (
        normalizeBodyForCompare(res.post.body ?? "") !==
        normalizeBodyForCompare(draft.body)
      ) {
        recordHistory(activeHistoryKey, "before-remote", currentContent());
      }
      const nextHistoryKey = historyKeyOf(
        res.post.id ?? "",
        res.localFilePath,
        res.post.id ?? res.post.slug,
      );
      migrateHistory(activeHistoryKey, nextHistoryKey);
      loadDraftFromItem({
        ...res.post,
        draft: null,
        hasDraft: false,
        draftUpdatedAt: null,
        key: res.post.id ?? res.post.slug,
        localFilePath: res.localFilePath,
        localFilename: shortFilename(res.localFilePath),
        syncState: "synced",
      });
    } else if (sameDoc) {
      // Edits made while publishing must survive: adopt the server identity
      // and status but keep the newer content, staged as a new draft.
      draft.id = res.post.id ?? draft.id;
      draft.slug = res.post.slug;
      draft.status = res.post.status;
      draft.publishedAt = res.post.publishedAt ?? null;
      draft.hasPublishedAt = false;
      draft.publicPath = res.post.publicPath;
      draft.updatedAt = res.post.updatedAt;
      draft.sourceLocale = res.post.sourceLocale ?? draft.sourceLocale;
      draft.translationStatus = res.post.translationStatus;
      draft.translations = res.post.translations;
      draft.localFilePath = res.localFilePath;
      activeKey.value = res.post.id ?? res.post.slug;
      ensureActiveHistoryKey();
      markDirty();
    }
    emit(
      "toast",
      (options.toastMessage ??
        (nextStatus === "published"
          ? prevStatus === "published"
            ? "已发布更新"
            : "文章已发布"
          : nextStatus === "hidden"
            ? prevStatus === "hidden"
              ? "已更新隐藏文章"
              : "文章已设为隐藏"
            : "已保存为草稿")) +
        (editedMeanwhile ? "（处理期间的新修改已保留为草稿）" : ""),
    );
    await refreshList(true, true);
    return true;
  } catch (err) {
    if (!isAuthError(err)) {
      if (isNetworkError(err)) {
        remoteOk.value = false;
      }
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
    return false;
  } finally {
    pushingRemote.value = false;
  }
}

async function discardPublishedDraft(explicitItem?: StudioPostItem) {
  publishMenuOpen.value = false;
  closeContextMenu();
  if (pushingRemote.value) return;

  const targetingActive =
    !explicitItem ||
    isSelected(explicitItem) ||
    (draft.id && draft.id === explicitItem.id);
  const targetId = targetingActive ? draft.id : explicitItem?.id;
  const targetLocalPath = targetingActive
    ? draft.localFilePath
    : explicitItem?.localFilePath;

  if (!targetId) return;
  const confirmMessage = targetingActive
    ? "确定放弃当前未发布的修改吗？将恢复为已发布版本。"
    : `确定放弃「${explicitItem?.title || "无标题"}」未发布的修改吗？将恢复为已发布版本。`;
  if (!window.confirm(confirmMessage)) {
    return;
  }

  const sessionAtStart = docSession;
  if (targetingActive) {
    clearTimers();
    syncLiveEditor();
    recordHistory(activeHistoryKey, "before-discard", currentContent());
  }
  pushingRemote.value = true;
  try {
    const res = await window.studio.discardPostDraft({
      id: targetId,
      localFilePath: targetLocalPath,
    });
    remoteOk.value = true;
    if (targetingActive && docSession === sessionAtStart && hasActiveDoc.value) {
      // Keep anything typed during the request in history, then drop it on
      // purpose: that is what "discard" means. It must not be persisted as
      // the outgoing document either.
      syncLiveEditor();
      recordHistory(activeHistoryKey, "before-discard", currentContent());
      clearTimers();
      draft.dirty = false;
      loadDraftFromItem({
        ...res.post,
        draft: null,
        hasDraft: false,
        draftUpdatedAt: null,
        key: res.post.id ?? res.post.slug,
        localFilePath: res.localFilePath,
        localFilename: shortFilename(res.localFilePath),
        syncState: "synced",
      }, { discardOutgoing: true });
    }
    emit("toast", "已恢复为已发布版本");
    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    pushingRemote.value = false;
  }
}

async function setPostStatusDraft(explicitItem: StudioPostItem | null) {
  publishMenuOpen.value = false;
  closeContextMenu();
  if (pushingRemote.value) return;

  const targetingActive =
    !explicitItem ||
    isSelected(explicitItem) ||
    (draft.id && draft.id === explicitItem.id);
  const targetId = targetingActive ? draft.id : explicitItem?.id;
  if (!targetId) return;

  const titleLabel = targetingActive
    ? draft.title || "无标题"
    : explicitItem?.title || "无标题";
  if (
    !window.confirm(`确定撤回「${titleLabel}」为草稿吗？文章将不再对外可访问。`)
  ) {
    return;
  }

  const toastMessage = "已转为草稿";
  if (targetingActive) {
    await pushToSite("draft", { clearPublishedAt: true, toastMessage });
    return;
  }

  pushingRemote.value = true;
  try {
    const target = await resolvePublishTarget(explicitItem!);
    await window.studio.saveRemotePost({
      id: target.id,
      title: target.title.trim(),
      body: target.body,
      status: "draft",
      tags: [...target.tags],
      publishedAt: null,
      hasPublishedAt: false,
      clearPublishedAt: true,
      bibliography: target.bibliography,
      citationStyle: target.citationStyle,
      localFilePath: target.localFilePath,
      writeLocal: true,
    });
    remoteOk.value = true;
    emit("toast", toastMessage);
    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    pushingRemote.value = false;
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
        message: `检测到 ${shortFilename(targetPath)} 被外部 CLI 或 AI 工具修改。`,
      };
      return;
    }
    const incoming: HistoryContent = {
      title: local.title ?? draft.title,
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
    if (!auto) emit("toast", "已载入外部修改（可 Cmd+Z 撤回）");
  } catch (err) {
    if (!auto) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

async function deleteFromContextMenu(item: StudioPostItem) {
  closeContextMenu();
  if ((!item.id && !item.localFilePath) || pushingRemote.value) {
    return;
  }
  if (
    !window.confirm(
      `确定删除「${item.title || "无标题"}」吗？删除后将不再在客户端和公开页面显示。`,
    )
  ) {
    return;
  }
  const targetingActive =
    isSelected(item) ||
    (draft.id && item.id && draft.id === item.id) ||
    (draft.localFilePath &&
      item.localFilePath &&
      draft.localFilePath === item.localFilePath);
  if (targetingActive) {
    clearTimers();
  }
  pushingRemote.value = true;
  try {
    if (item.id) {
      await window.studio.archivePost({
        id: item.id,
        localFilePath: item.localFilePath,
      });
    } else if (item.localFilePath) {
      await window.studio.deleteLocalFile(item.localFilePath);
    }
    if (targetingActive) {
      resetEditorState();
    }
    emit("toast", "文章已删除");
    await refreshList(true, true);
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    pushingRemote.value = false;
  }
}

function openPublicPostUrl(publicPath?: string | null) {
  closeContextMenu();
  if (!publicPath || !baseUrl.value) return;
  void window.studio.openExternal(
    `${baseUrl.value.replace(/\/+$/, "")}${publicPath}`,
  );
}

async function copyPublicPostUrl(publicPath?: string | null) {
  closeContextMenu();
  if (!publicPath || !baseUrl.value) return;
  const fullUrl = `${baseUrl.value.replace(/\/+$/, "")}${publicPath}`;
  try {
    await navigator.clipboard.writeText(fullUrl);
    emit("toast", "链接已复制");
  } catch {
    emit("toast", "复制链接失败", "error");
  }
}

watch(
  () => [props.config.baseUrl, props.config.username],
  () => {
    baseUrl.value = props.config.baseUrl;
    const nextAccountKey = `${props.config.baseUrl}\0${props.config.username ?? ""}`;
    const sameAccount = nextAccountKey === lastAccountKey;
    if (!sameAccount) {
      lastAccountKey = nextAccountKey;
      posts.value = [];
      resolvedPathByKey.clear();
      search.value = "";
      loading.value = true;
      resetEditorState();
    }
    void refreshList(sameAccount);
  },
);

let bridgeMirrorTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => ({
    hasActiveDoc: hasActiveDoc.value,
    id: draft.id,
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
    publishMenuOpen.value &&
    target instanceof Node &&
    !publishMenuRef.value?.contains(target)
  ) {
    publishMenuOpen.value = false;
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
  if (event.key !== "Escape") return;
  if (scheduleModalOpen.value) {
    closeScheduleModal();
    return;
  }
  if (contextMenu.value) {
    closeContextMenu();
    return;
  }
  if (publishMenuOpen.value) {
    publishMenuOpen.value = false;
  }
}

onMounted(() => {
  void refreshList(false);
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
    if (!remoteOk.value || hasPendingDrafts.value) {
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
            message: `检测到 ${payload.filename} 被外部 CLI 或 AI 工具修改。`,
          };
        }
      }
    }),
    window.studio.onBridgeDraftPatch((patch) => {
      if (!hasActiveDoc.value) {
        const stamp = Date.now();
        loadDraftFromItem({
          key: `new:${stamp}`,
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
      if (typeof patch.body === "string") {
        draft.body =
          patch.mode === "append" && draft.body
            ? `${draft.body.replace(/\n+$/, "")}\n\n${patch.body}`
            : patch.body;
      }
      if (typeof patch.bibliography === "string") {
        candidateBib.value = patch.bibliography;
        persistBibPool(patch.bibliography);
        syncCitedBibliography(draft.body);
      } else if (typeof patch.body === "string") {
        syncCitedBibliography(draft.body);
      }
      if (typeof patch.citationStyle === "string") {
        draft.citationStyle = normalizeCitationStyle(patch.citationStyle);
      }
      markDirty();
      docVersion.value += 1;
      emit("toast", "AI / CLI Bridge 已更新当前草稿");
    }),
    window.studio.onFlushBeforeClose(async () => {
      await flushAutoSave();
      await localSaveChain;
      await historyChain;
    }),
    window.studio.onBridgeRefresh(() => {
      void refreshList(true, true);
    }),
    window.studio.onMenuCommand((cmd) => {
      if (cmd === "new-post") void createNewDraft();
      else if (cmd === "save-local") void flushAndSyncNow();
      else if (
        cmd === "push-remote" &&
        hasActiveDoc.value &&
        showPublishAction.value
      ) {
        void handlePrimaryPublish();
      }
    }),
  );
});

onBeforeUnmount(() => {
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
