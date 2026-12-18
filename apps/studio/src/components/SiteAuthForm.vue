<template>
  <div class="site-auth-container">
    <div
      v-if="!isProviderLocked"
      class="segmented segmented-full"
      role="group"
      :aria-label="t('siteAuth.typeAria')"
      style="margin-bottom: 14px"
    >
      <button
        :class="{ active: provider === 'blog-studio' }"
        :aria-pressed="provider === 'blog-studio'"
        type="button"
        :disabled="busy"
        @click="switchProvider('blog-studio')"
      >
        {{ t("siteAuth.blogSite") }}
      </button>
      <button
        :class="{ active: provider === 'wechat' }"
        :aria-pressed="provider === 'wechat'"
        type="button"
        :disabled="busy"
        @click="switchProvider('wechat')"
      >
        {{ t("siteAuth.wechatSite") }}
      </button>
    </div>

    <template v-if="provider === 'wechat'">
      <div class="site-auth-form">
        <div
          class="segmented segmented-full"
          role="group"
          :aria-label="t('siteAuth.wechatModeAria')"
        >
          <button
            :class="{ active: wechatAuthMode === 'web' }"
            :aria-pressed="wechatAuthMode === 'web'"
            type="button"
            :disabled="busy"
            @click="switchWechatAuthMode('web')"
          >
            {{ t("siteAuth.wechatWebMode") }}
          </button>
          <button
            :class="{ active: wechatAuthMode === 'openapi' }"
            :aria-pressed="wechatAuthMode === 'openapi'"
            type="button"
            :disabled="busy"
            @click="switchWechatAuthMode('openapi')"
          >
            {{ t("siteAuth.wechatApiMode") }}
          </button>
        </div>

        <div v-if="errorMsg" class="rail-check-note error">
          {{ errorMsg }}
        </div>

        <form
          v-if="wechatAuthMode === 'web'"
          class="site-auth-form"
          @submit.prevent="submitWechatWeb"
        >
          <div class="wechat-auth-note">
            <div class="field-label-row" style="margin-bottom: 4px">
              <span style="font-weight: 500">
                {{ t("siteAuth.wechatWebBadge") }}
              </span>
              <button
                class="field-link-btn"
                type="button"
                :title="t('rail.openWechatMpTitle')"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>{{ t("common.wechatConsoleShort") }}</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
            </div>
            <div class="muted" style="font-size: 12px; line-height: 1.55">
              {{ t("siteAuth.wechatWebDesc") }}
            </div>
          </div>

          <div class="field-row">
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-web-author`"
                >{{ t("siteAuth.defaultAuthorOpt") }}</label
              >
              <input
                :id="`${formId}-wx-web-author`"
                v-model="wechatDefaultAuthor"
                class="field-input"
                maxlength="16"
                :placeholder="t('common.max16Chars')"
                :disabled="busy"
              />
            </div>
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-web-theme`"
                >{{ t("siteAuth.defaultTheme") }}</label
              >
              <select
                :id="`${formId}-wx-web-theme`"
                v-model="wechatDefaultTheme"
                class="field-input"
                :disabled="busy"
              >
                <option
                  v-for="themeItem in WECHAT_THEMES"
                  :key="themeItem.id"
                  :value="themeItem.id"
                >
                  {{ wechatThemeLabel(themeItem.id) }}
                </option>
              </select>
            </div>
          </div>

          <div class="site-auth-actions">
            <button
              v-if="showCancel"
              class="btn"
              type="button"
              :disabled="busy"
              @click="emit('cancel')"
            >
              {{ t("common.cancel") }}
            </button>
            <button
              class="btn btn-primary"
              style="flex: 1; justify-content: center"
              type="submit"
              :disabled="busy"
            >
              {{ loggingIn ? t("siteAuth.wechatWebWaiting") : t("siteAuth.wechatWebStart") }}
            </button>
          </div>
        </form>

        <form
          v-else
          class="site-auth-form"
          @submit.prevent="submitWechatOpenApi"
        >
          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" :for="`${formId}-wx-appid`">AppID</label>
              <button
                class="field-link-btn"
                type="button"
                :title="t('siteAuth.appIdTitle')"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>{{ t("siteAuth.viewInMp") }}</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
            </div>
            <input
              :id="`${formId}-wx-appid`"
              v-model="wechatAppId"
              class="field-input"
              placeholder="wx..."
              autocomplete="off"
              :disabled="busy || Boolean(initialWechatAppId)"
              required
            />
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" :for="`${formId}-wx-secret`"
                >AppSecret</label
              >
              <button
                class="field-link-btn"
                type="button"
                :title="t('siteAuth.appSecretTitle')"
                @click="openExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)"
              >
                <span>{{ t("siteAuth.getInDevPlatform") }}</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
            </div>
            <input
              :id="`${formId}-wx-secret`"
              v-model="wechatAppSecret"
              class="field-input"
              type="password"
              autocomplete="off"
              :placeholder="t('siteAuth.appSecretPlaceholder')"
              :disabled="busy"
              required
            />
          </div>

          <div class="field-row">
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-alias`"
                >{{ t("siteAuth.displayNameOpt") }}</label
              >
              <input
                :id="`${formId}-wx-alias`"
                v-model="wechatAlias"
                class="field-input"
                maxlength="40"
                :placeholder="t('siteAuth.displayNamePlaceholder')"
                :disabled="busy"
              />
            </div>
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-author`"
                >{{ t("siteAuth.defaultAuthorOpt") }}</label
              >
              <input
                :id="`${formId}-wx-author`"
                v-model="wechatDefaultAuthor"
                class="field-input"
                maxlength="16"
                :placeholder="t('common.max16Chars')"
                :disabled="busy"
              />
            </div>
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" :for="`${formId}-wx-proxy`"
                >{{ t("siteAuth.proxyLabel") }}</label
              >
              <div class="field-link-group">
                <button
                  v-if="validWechatProxyUrl"
                  class="field-link-btn"
                  type="button"
                  :title="t('rail.visitProxyTitle')"
                  @click="openExternalHttpUrl(validWechatProxyUrl)"
                >
                  <span>{{ t("siteAuth.visitProxy") }}</span>
                  <ArrowUpRight :size="11" aria-hidden="true" />
                </button>
                <button
                  class="field-link-btn"
                  type="button"
                  :title="t('rail.configWhitelistTitle')"
                  @click="openExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)"
                >
                  <span>{{ t("rail.configWhitelist") }}</span>
                  <ArrowUpRight :size="11" aria-hidden="true" />
                </button>
              </div>
            </div>
            <input
              :id="`${formId}-wx-proxy`"
              v-model="wechatProxyUrl"
              class="field-input"
              placeholder="https://relay.example.com"
              :disabled="busy"
            />
          </div>

          <div class="field-group">
            <label class="field-label" :for="`${formId}-wx-theme`"
              >{{ t("siteAuth.defaultTheme") }}</label
            >
            <select
              :id="`${formId}-wx-theme`"
              v-model="wechatDefaultTheme"
              class="field-input"
              :disabled="busy"
            >
              <option
                v-for="themeItem in WECHAT_THEMES"
                :key="themeItem.id"
                :value="themeItem.id"
              >
                {{ wechatThemeLabel(themeItem.id) }}
              </option>
            </select>
          </div>

          <div class="muted" style="font-size: 11.5px; line-height: 1.5">
            {{ t("siteAuth.wechatApiNotice") }}
          </div>

          <div class="site-auth-actions">
            <button
              v-if="showCancel"
              class="btn"
              type="button"
              :disabled="busy"
              @click="emit('cancel')"
            >
              {{ t("common.cancel") }}
            </button>
            <button
              class="btn btn-primary"
              style="flex: 1; justify-content: center"
              type="submit"
              :disabled="!canSubmitOpenApi"
            >
              {{ loggingIn ? t("siteAuth.verifying") : t("siteAuth.verifyAndConnect") }}
            </button>
          </div>
        </form>
      </div>
    </template>

    <form
      v-else-if="step === 'url'"
      class="site-auth-form"
      @submit.prevent="connectSite"
    >
    <h1 v-if="urlTitle !== ''" class="login-title">
      {{ urlTitle || t("siteAuth.connectSite") }}
    </h1>

    <div v-if="errorMsg" class="rail-check-note error">
      {{ errorMsg }}
    </div>

    <div class="field-group">
      <div class="field-label-row">
        <label class="field-label" :for="`${formId}-url`">{{ t("siteAuth.siteUrl") }}</label>
        <button
          v-if="validBlogSiteUrl"
          class="field-link-btn"
          type="button"
          :title="t('siteAuth.openSiteTitle')"
          @click="openExternalHttpUrl(validBlogSiteUrl)"
        >
          <span>{{ t("siteAuth.openSite") }}</span>
          <ArrowUpRight :size="11" aria-hidden="true" />
        </button>
      </div>
      <input
        :id="`${formId}-url`"
        v-model="siteUrl"
        class="field-input"
        :placeholder="t('siteAuth.urlPlaceholder')"
        :disabled="probing"
        autofocus
        required
      />
    </div>

    <div class="site-auth-actions">
      <button
        v-if="showCancel"
        class="btn"
        type="button"
        :disabled="probing"
        @click="emit('cancel')"
      >
        {{ t("common.cancel") }}
      </button>
      <button
        class="btn btn-primary"
        style="flex: 1; justify-content: center"
        type="submit"
        :disabled="probing || !siteUrl.trim()"
      >
        {{ probing ? t("siteAuth.connecting") : t("siteAuth.connect") }}
      </button>
    </div>

    <slot name="step1-footer" />
  </form>

  <form
    v-else
    class="site-auth-form"
    @submit.prevent="submitLogin"
  >
    <h1 v-if="submitTitle !== ''" class="login-title">
      {{ submitTitle || t("siteAuth.loginTitle") }}
    </h1>

    <div class="login-site-bar">
      <div class="field-row" style="gap: 8px; min-width: 0; flex: 1">
        <span class="rail-status-dot ok" aria-hidden="true" />
        <span class="truncate" style="font-size: 13px">{{ connectedUrl }}</span>
      </div>
      <div class="field-row" style="gap: 6px; flex-shrink: 0">
        <button
          v-if="validConnectedUrl"
          class="field-link-btn"
          type="button"
          :title="t('siteAuth.openSiteTitle')"
          @click="openExternalHttpUrl(validConnectedUrl)"
        >
          <span>{{ t("common.open") }}</span>
          <ArrowUpRight :size="11" aria-hidden="true" />
        </button>
        <button
          class="btn btn-quiet btn-sm"
          type="button"
          :disabled="loggingIn"
          @click="backToUrl"
        >
          {{ t("siteAuth.changeSite") }}
        </button>
      </div>
    </div>

    <div class="segmented segmented-full" role="group" :aria-label="t('siteAuth.loginMethodAria')">
      <button
        :class="{ active: authMode === 'password' }"
        :aria-pressed="authMode === 'password'"
        type="button"
        :disabled="loggingIn"
        @click="switchAuthMode('password')"
      >
        {{ t("siteAuth.passwordTab") }}
      </button>
      <button
        :class="{ active: authMode === 'token' }"
        :aria-pressed="authMode === 'token'"
        type="button"
        :disabled="loggingIn"
        @click="switchAuthMode('token')"
      >
        API Token
      </button>
    </div>

    <div v-if="errorMsg" class="rail-check-note error">
      {{ errorMsg }}
    </div>

    <template v-if="authMode === 'password'">
      <div class="field-group">
        <label class="field-label" :for="`${formId}-username`">{{ t("siteAuth.username") }}</label>
        <input
          :id="`${formId}-username`"
          v-model="username"
          class="field-input"
          autocomplete="username"
          :disabled="loggingIn"
          required
        />
      </div>

      <div class="field-group">
        <label class="field-label" :for="`${formId}-password`">{{ t("siteAuth.password") }}</label>
        <input
          :id="`${formId}-password`"
          ref="passwordInputRef"
          v-model="password"
          class="field-input"
          type="password"
          autocomplete="current-password"
          :disabled="loggingIn"
          required
        />
      </div>
    </template>

    <template v-else>
      <div class="field-group">
        <label class="field-label" :for="`${formId}-token`">API Token</label>
        <input
          :id="`${formId}-token`"
          ref="tokenInputRef"
          v-model="token"
          class="field-input"
          type="password"
          autocomplete="off"
          :placeholder="t('siteAuth.tokenPlaceholder')"
          :disabled="loggingIn"
          required
        />
      </div>
    </template>

    <div class="site-auth-actions">
      <button
        v-if="showCancel"
        class="btn"
        type="button"
        :disabled="loggingIn"
        @click="emit('cancel')"
      >
        {{ t("common.cancel") }}
      </button>
      <button
        class="btn btn-primary"
        style="flex: 1; justify-content: center"
        type="submit"
        :disabled="!canSubmitLogin"
      >
        {{ loggingIn ? t("siteAuth.loggingIn") : t("siteAuth.loginBtn") }}
      </button>
    </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight } from "lucide-vue-next";
import { t, wechatThemeLabel } from "../i18n";
import { computed, nextTick, ref, watch } from "vue";
import {
  isWechatSiteUrl,
  WECHAT_THEMES,
} from "@mxr612/blog-cli/site-utils";
import type {
  SiteProvider,
  StudioConfigView,
  WechatAuthMode,
  WechatThemeId,
} from "../types/studio";
import {
  normalizeExternalHttpUrl,
  openExternalHttpUrl,
  WECHAT_DEV_PLATFORM_URL,
  WECHAT_MP_CONSOLE_URL,
} from "../utils/external-links";

let formSeq = 0;

const props = withDefaults(
  defineProps<{
    initialUrl?: string;
    initialUsername?: string;
    initialWechatMode?: WechatAuthMode;
    startAtCredentials?: boolean;
    showCancel?: boolean;
    urlTitle?: string;
    submitTitle?: string;
  }>(),
  {
    initialUrl: "",
    initialUsername: "admin",
    initialWechatMode: undefined,
    startAtCredentials: false,
    showCancel: false,
  },
);

const emit = defineEmits<{
  authenticated: [config: StudioConfigView, postCount: number | null, siteUrl?: string];
  cancel: [];
}>();

const formId = `site-auth-${++formSeq}`;
const initialIsWechat = computed(() => isWechatSiteUrl(props.initialUrl));
const isProviderLocked = computed(() => Boolean(props.initialUrl));
const provider = ref<SiteProvider>(
  initialIsWechat.value ? "wechat" : "blog-studio",
);
const wechatAuthMode = ref<WechatAuthMode>(props.initialWechatMode ?? "web");
const initialWechatAppId = computed(() => {
  if (!initialIsWechat.value || wechatAuthMode.value !== "openapi") return "";
  const id = props.initialUrl.slice("wechat://".length).trim();
  return id.startsWith("wx") ? id : "";
});
const wechatAppId = ref(initialWechatAppId.value);
const wechatAppSecret = ref("");
const wechatAlias = ref("");
const wechatProxyUrl = ref("");
const wechatDefaultAuthor = ref("");
const wechatDefaultTheme = ref<WechatThemeId>("classic");

const step = ref<"url" | "credentials">(
  props.startAtCredentials && props.initialUrl && !initialIsWechat.value
    ? "credentials"
    : "url",
);
const authMode = ref<"password" | "token">("password");
const siteUrl = ref(initialIsWechat.value ? "" : props.initialUrl);
const connectedUrl = ref(
  props.startAtCredentials && props.initialUrl && !initialIsWechat.value
    ? props.initialUrl
    : "",
);
const username = ref(props.initialUsername || "admin");
const password = ref("");
const token = ref("");
const probing = ref(false);
const loggingIn = ref(false);
const errorMsg = ref("");
const passwordInputRef = ref<HTMLInputElement | null>(null);
const tokenInputRef = ref<HTMLInputElement | null>(null);
const busy = computed(() => probing.value || loggingIn.value);

watch(
  () => [
    props.initialUrl,
    props.initialUsername,
    props.initialWechatMode,
    props.startAtCredentials,
  ],
  ([nextUrl, nextUser, nextWxMode, nextStart]) => {
    if (probing.value || loggingIn.value) return;
    const rawUrl = String(nextUrl ?? "");
    const nextIsWechat = isWechatSiteUrl(rawUrl);
    provider.value = nextIsWechat ? "wechat" : "blog-studio";
    if (nextIsWechat) {
      const inferredMode: WechatAuthMode =
        nextWxMode === "openapi" || nextWxMode === "web"
          ? nextWxMode
          : rawUrl.slice("wechat://".length).startsWith("wx")
            ? "openapi"
            : "web";
      wechatAuthMode.value = inferredMode;
      wechatAppId.value =
        inferredMode === "openapi"
          ? rawUrl.slice("wechat://".length).trim()
          : "";
    } else {
      wechatAppId.value = "";
    }
    wechatAppSecret.value = "";
    wechatAlias.value = "";
    wechatProxyUrl.value = "";
    siteUrl.value = nextIsWechat ? "" : rawUrl;
    username.value = String(nextUser ?? "") || "admin";
    password.value = "";
    token.value = "";
    errorMsg.value = "";
    if (nextStart && rawUrl && !nextIsWechat) {
      connectedUrl.value = rawUrl;
      step.value = "credentials";
    } else {
      connectedUrl.value = "";
      step.value = "url";
    }
  },
);

const canSubmitOpenApi = computed(() => {
  if (busy.value) return false;
  return Boolean(wechatAppId.value.trim() && wechatAppSecret.value.trim());
});

const validWechatProxyUrl = computed(() =>
  normalizeExternalHttpUrl(wechatProxyUrl.value),
);
const validBlogSiteUrl = computed(() =>
  normalizeExternalHttpUrl(siteUrl.value, { allowImplicitHttps: true }),
);
const validConnectedUrl = computed(() =>
  normalizeExternalHttpUrl(connectedUrl.value),
);

const canSubmitLogin = computed(() => {
  if (loggingIn.value || !connectedUrl.value) return false;
  if (authMode.value === "token") {
    return Boolean(token.value.trim());
  }
  return Boolean(username.value.trim() && password.value);
});

function switchProvider(next: SiteProvider) {
  if (isProviderLocked.value || busy.value) return;
  provider.value = next;
  errorMsg.value = "";
}

function switchWechatAuthMode(mode: WechatAuthMode) {
  if (busy.value) return;
  wechatAuthMode.value = mode;
  errorMsg.value = "";
}

async function submitWechatWeb() {
  if (busy.value) return;
  errorMsg.value = "";
  loggingIn.value = true;
  try {
    const res = await window.studio.loginWechatWeb({
      siteUrl: initialIsWechat.value ? props.initialUrl : undefined,
      defaultAuthor: wechatDefaultAuthor.value.trim() || undefined,
      defaultTheme: wechatDefaultTheme.value,
    });
    if (!res.ok && "cancelled" in res && res.cancelled) {
      return;
    }
    if (res.ok) {
      emit("authenticated", res.config, res.postCount, res.siteUrl);
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loggingIn.value = false;
  }
}

async function submitWechatOpenApi() {
  if (!canSubmitOpenApi.value) return;
  errorMsg.value = "";
  loggingIn.value = true;
  try {
    const res = await window.studio.loginWechatOpenApi({
      appId: wechatAppId.value.trim(),
      appSecret: wechatAppSecret.value.trim(),
      proxyUrl: wechatProxyUrl.value.trim() || undefined,
      alias: wechatAlias.value.trim() || undefined,
      defaultAuthor: wechatDefaultAuthor.value.trim() || undefined,
      defaultTheme: wechatDefaultTheme.value,
    });
    wechatAppSecret.value = "";
    emit("authenticated", res.config, res.postCount, res.siteUrl);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loggingIn.value = false;
  }
}

async function switchAuthMode(mode: "password" | "token") {
  authMode.value = mode;
  errorMsg.value = "";
  await nextTick();
  if (mode === "password") {
    passwordInputRef.value?.focus();
  } else {
    tokenInputRef.value?.focus();
  }
}

async function connectSite() {
  const url = siteUrl.value.trim();
  if (probing.value || !url) return;
  errorMsg.value = "";
  probing.value = true;
  try {
    const res = await window.studio.probeSite(url);
    connectedUrl.value = res.baseUrl;
    step.value = "credentials";
    await nextTick();
    if (authMode.value === "password") {
      passwordInputRef.value?.focus();
    } else {
      tokenInputRef.value?.focus();
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    probing.value = false;
  }
}

function backToUrl() {
  errorMsg.value = "";
  password.value = "";
  token.value = "";
  step.value = "url";
}

function mapAuthError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/invalid credentials|unauthorized|401|用户名或密码/i.test(msg)) {
    return authMode.value === "token"
      ? t("siteAuth.invalidToken")
      : t("siteAuth.invalidCredentials");
  }
  if (/too many attempts|429/i.test(msg)) {
    return t("siteAuth.rateLimited");
  }
  return msg;
}

async function submitLogin() {
  if (!canSubmitLogin.value) return;
  errorMsg.value = "";
  loggingIn.value = true;
  try {
    const res =
      authMode.value === "token"
        ? await window.studio.loginWithToken({
            url: connectedUrl.value,
            token: token.value.trim(),
          })
        : await window.studio.loginWithPassword({
            url: connectedUrl.value,
            username: username.value.trim(),
            password: password.value,
          });
    password.value = "";
    token.value = "";
    emit("authenticated", res.config, res.postCount, res.siteUrl);
  } catch (err) {
    errorMsg.value = mapAuthError(err);
  } finally {
    loggingIn.value = false;
  }
}
</script>
