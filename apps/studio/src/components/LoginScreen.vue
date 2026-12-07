<template>
  <div class="login-screen">
    <header class="login-topbar" aria-hidden="true" />

    <div class="login-body">
      <div class="login-card">
        <SiteAuthForm
          :initial-url="prefillUrl"
          :initial-alias="prefillAlias"
          :initial-username="prefillUsername"
          :start-at-credentials="prefillAtCredentials"
          :session-expired="config.sessionExpired"
          @authenticated="onAuthenticated"
        >
          <template v-if="config.sites.length > 0" #step1-footer>
            <div class="login-saved-sites">
              <div class="field-label">已保存站点</div>
              <div
                v-for="site in config.sites"
                :key="site.url"
                class="rail-saved-row"
              >
                <button
                  class="btn btn-quiet btn-sm rail-site-switch"
                  type="button"
                  :title="site.url"
                  @click="selectSavedSite(site)"
                >
                  <span class="rail-site-item">
                    <span class="rail-site-name">
                      {{ siteDisplayName(site.url, site.alias) }}
                      <span
                        v-if="site.authType === 'none'"
                        class="badge badge-modified"
                      >
                        需登录
                      </span>
                    </span>
                    <span
                      v-if="site.alias || site.username"
                      class="rail-site-sub"
                    >
                      {{
                        [site.alias ? siteHostLabel(site.url) : "", site.username]
                          .filter(Boolean)
                          .join(" · ")
                      }}
                    </span>
                  </span>
                </button>
                <button
                  class="btn btn-quiet btn-sm"
                  type="button"
                  @click="removeSite(site.url)"
                >
                  移除
                </button>
              </div>
            </div>
          </template>
        </SiteAuthForm>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { siteDisplayName, siteHostLabel } from "@mxr612/blog-cli/site-utils";
import type { StudioConfigView, StudioSiteEntry } from "../types/studio";
import SiteAuthForm from "./SiteAuthForm.vue";

const props = defineProps<{
  config: StudioConfigView;
}>();

const emit = defineEmits<{
  "logged-in": [config: StudioConfigView];
  toast: [message: string, kind?: "info" | "error"];
}>();

const prefillUrl = ref(props.config.baseUrl);
const prefillAlias = ref(props.config.siteAlias ?? "");
const prefillUsername = ref(props.config.username || "admin");
const prefillAtCredentials = ref(false);

watch(
  () => [props.config.baseUrl, props.config.siteAlias, props.config.username],
  ([url, alias, user]) => {
    prefillUrl.value = String(url ?? "");
    prefillAlias.value = String(alias ?? "");
    prefillUsername.value = String(user ?? "") || "admin";
    prefillAtCredentials.value = false;
  },
);

function onAuthenticated(nextConfig: StudioConfigView, postCount: number | null) {
  emit("logged-in", nextConfig);
  const countSuffix = typeof postCount === "number" ? `（${postCount} 篇）` : "";
  emit(
    "toast",
    `已连接 ${siteDisplayName(nextConfig.baseUrl, nextConfig.siteAlias)}${countSuffix}`,
  );
}

async function selectSavedSite(site: StudioSiteEntry) {
  if (site.authType === "none") {
    try {
      const probed = await window.studio.probeSite(site.url);
      prefillUrl.value = probed.baseUrl;
      prefillAlias.value = site.alias ?? "";
      prefillUsername.value = site.username || "admin";
      prefillAtCredentials.value = true;
    } catch (err) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
    return;
  }
  try {
    const next = await window.studio.switchSite(site.url);
    emit("logged-in", next);
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

async function removeSite(url: string) {
  try {
    const next = await window.studio.logout(url);
    emit("logged-in", next);
    emit("toast", `已移除 ${siteHostLabel(url)}`);
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}
</script>
