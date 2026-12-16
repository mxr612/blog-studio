<template>
  <div class="site-auth-container">
    <div
      v-if="!isProviderLocked"
      class="segmented segmented-full"
      role="group"
      aria-label="站点类型"
      style="margin-bottom: 14px"
    >
      <button
        :class="{ active: provider === 'blog-studio' }"
        :aria-pressed="provider === 'blog-studio'"
        type="button"
        :disabled="busy"
        @click="switchProvider('blog-studio')"
      >
        博客站点
      </button>
      <button
        :class="{ active: provider === 'wechat' }"
        :aria-pressed="provider === 'wechat'"
        type="button"
        :disabled="busy"
        @click="switchProvider('wechat')"
      >
        微信公众号
      </button>
    </div>

    <template v-if="provider === 'wechat'">
      <div class="site-auth-form">
        <div
          class="segmented segmented-full"
          role="group"
          aria-label="公众号接入方式"
        >
          <button
            :class="{ active: wechatAuthMode === 'web' }"
            :aria-pressed="wechatAuthMode === 'web'"
            type="button"
            :disabled="busy"
            @click="switchWechatAuthMode('web')"
          >
            扫码登录（个人 / 企业）
          </button>
          <button
            :class="{ active: wechatAuthMode === 'openapi' }"
            :aria-pressed="wechatAuthMode === 'openapi'"
            type="button"
            :disabled="busy"
            @click="switchWechatAuthMode('openapi')"
          >
            官方 API（企业认证号）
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
                免 AppSecret · 免 IP 白名单
              </span>
              <button
                class="field-link-btn"
                type="button"
                title="在浏览器中打开微信公众平台官网"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>公众平台后台</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
            </div>
            <div class="muted" style="font-size: 12px; line-height: 1.55">
              支持个人未认证订阅号和企业号。将打开微信公众平台登录窗口，手机扫码确认后即可直接管理草稿箱、上传图片和读取历史文章。
            </div>
          </div>

          <div class="field-row">
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-web-author`"
                >默认作者（可选）</label
              >
              <input
                :id="`${formId}-wx-web-author`"
                v-model="wechatDefaultAuthor"
                class="field-input"
                maxlength="16"
                placeholder="最多 16 字"
                :disabled="busy"
              />
            </div>
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-web-theme`"
                >默认排版主题</label
              >
              <select
                :id="`${formId}-wx-web-theme`"
                v-model="wechatDefaultTheme"
                class="field-input"
                :disabled="busy"
              >
                <option
                  v-for="t in WECHAT_THEMES"
                  :key="t.id"
                  :value="t.id"
                >
                  {{ t.label }}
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
              取消
            </button>
            <button
              class="btn btn-primary"
              style="flex: 1; justify-content: center"
              type="submit"
              :disabled="busy"
            >
              {{ loggingIn ? "等待微信扫码确认..." : "打开微信扫码登录" }}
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
                title="打开微信公众平台「设置与开发 → 基本配置」查看 AppID"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>公众平台查看</span>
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
                title="打开微信开发者平台「我的业务 → 开发密钥」获取或重置 AppSecret"
                @click="openExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)"
              >
                <span>开发者平台获取</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
            </div>
            <input
              :id="`${formId}-wx-secret`"
              v-model="wechatAppSecret"
              class="field-input"
              type="password"
              autocomplete="off"
              placeholder="公众号开发者密码"
              :disabled="busy"
              required
            />
          </div>

          <div class="field-row">
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-alias`"
                >显示名称（可选）</label
              >
              <input
                :id="`${formId}-wx-alias`"
                v-model="wechatAlias"
                class="field-input"
                maxlength="40"
                placeholder="例如：公司官方号"
                :disabled="busy"
              />
            </div>
            <div class="field-group" style="flex: 1">
              <label class="field-label" :for="`${formId}-wx-author`"
                >默认作者（可选）</label
              >
              <input
                :id="`${formId}-wx-author`"
                v-model="wechatDefaultAuthor"
                class="field-input"
                maxlength="16"
                placeholder="最多 16 字"
                :disabled="busy"
              />
            </div>
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" :for="`${formId}-wx-proxy`"
                >IP 白名单代理地址（可选）</label
              >
              <div class="field-link-group">
                <button
                  v-if="validWechatProxyUrl"
                  class="field-link-btn"
                  type="button"
                  title="在浏览器中打开当前填写的代理地址"
                  @click="openExternalHttpUrl(validWechatProxyUrl)"
                >
                  <span>访问代理</span>
                  <ArrowUpRight :size="11" aria-hidden="true" />
                </button>
                <button
                  class="field-link-btn"
                  type="button"
                  title="打开微信开发者平台配置 API IP 白名单"
                  @click="openExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)"
                >
                  <span>配置白名单</span>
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
              >默认排版主题</label
            >
            <select
              :id="`${formId}-wx-theme`"
              v-model="wechatDefaultTheme"
              class="field-input"
              :disabled="busy"
            >
              <option
                v-for="t in WECHAT_THEMES"
                :key="t.id"
                :value="t.id"
              >
                {{ t.label }}
              </option>
            </select>
          </div>

          <div class="muted" style="font-size: 11.5px; line-height: 1.5">
            注：2025 年 7 月起个人号官方 API 已停用草稿箱接口（48001）。个人号或未配置固定 IP 白名单时，请切换到左侧「扫码登录」。
          </div>

          <div class="site-auth-actions">
            <button
              v-if="showCancel"
              class="btn"
              type="button"
              :disabled="busy"
              @click="emit('cancel')"
            >
              取消
            </button>
            <button
              class="btn btn-primary"
              style="flex: 1; justify-content: center"
              type="submit"
              :disabled="!canSubmitOpenApi"
            >
              {{ loggingIn ? "验证并连接..." : "验证并连接" }}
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
      {{ urlTitle || "连接站点" }}
    </h1>

    <div v-if="errorMsg" class="rail-check-note error">
      {{ errorMsg }}
    </div>

    <div class="field-group">
      <div class="field-label-row">
        <label class="field-label" :for="`${formId}-url`">站点地址</label>
        <button
          v-if="validBlogSiteUrl"
          class="field-link-btn"
          type="button"
          title="在浏览器中打开站点"
          @click="openExternalHttpUrl(validBlogSiteUrl)"
        >
          <span>打开站点</span>
          <ArrowUpRight :size="11" aria-hidden="true" />
        </button>
      </div>
      <input
        :id="`${formId}-url`"
        v-model="siteUrl"
        class="field-input"
        placeholder="https://blog.example.com 或 http://127.0.0.1:3000"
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
        取消
      </button>
      <button
        class="btn btn-primary"
        style="flex: 1; justify-content: center"
        type="submit"
        :disabled="probing || !siteUrl.trim()"
      >
        {{ probing ? "连接中..." : "连接" }}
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
      {{ submitTitle || "登录账号" }}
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
          title="在浏览器中打开站点"
          @click="openExternalHttpUrl(validConnectedUrl)"
        >
          <span>打开</span>
          <ArrowUpRight :size="11" aria-hidden="true" />
        </button>
        <button
          class="btn btn-quiet btn-sm"
          type="button"
          :disabled="loggingIn"
          @click="backToUrl"
        >
          更换站点
        </button>
      </div>
    </div>

    <div class="segmented segmented-full" role="group" aria-label="登录方式">
      <button
        :class="{ active: authMode === 'password' }"
        :aria-pressed="authMode === 'password'"
        type="button"
        :disabled="loggingIn"
        @click="switchAuthMode('password')"
      >
        账号密码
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
        <label class="field-label" :for="`${formId}-username`">管理员用户名</label>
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
        <label class="field-label" :for="`${formId}-password`">密码</label>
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
          placeholder="服务端 NUXT_ADMIN_API_TOKEN"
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
        取消
      </button>
      <button
        class="btn btn-primary"
        style="flex: 1; justify-content: center"
        type="submit"
        :disabled="!canSubmitLogin"
      >
        {{ loggingIn ? "登录中..." : "登录" }}
      </button>
    </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight } from "lucide-vue-next";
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
    urlTitle: "连接站点",
    submitTitle: "登录账号",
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
      ? "API Token 无效或未授权"
      : "用户名或密码不正确";
  }
  if (/too many attempts|429/i.test(msg)) {
    return "尝试次数过多，请稍后再试";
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
