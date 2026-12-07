<template>
  <div class="workspace-grid">
    <aside class="sidebar">
      <header v-if="$slots['sidebar-header']" class="sidebar-header">
        <slot name="sidebar-header" />
      </header>

      <div v-if="$slots['sidebar-top']" class="sidebar-controls">
        <slot name="sidebar-top" />
      </div>

      <div class="post-list">
        <slot name="sidebar-list" />
      </div>

      <slot name="sidebar-footer" />
    </aside>

    <section class="editor-column">
      <header class="editor-topbar">
        <div class="topbar-group topbar-left">
          <slot name="topbar-left" />
        </div>
        <div class="topbar-group topbar-right">
          <slot name="topbar-right" />
        </div>
      </header>

      <slot name="banner" />

      <div class="editor-body-wrap">
        <slot />
      </div>
    </section>
  </div>
</template>
