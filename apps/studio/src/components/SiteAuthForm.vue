<template>
  <form
    v-if="step === 'url'"
    class="site-auth-form"
    @submit.prevent="connectSite"
  >
    <h1 v-if="urlTitle !== ''" class="login-title">
      {{ urlTitle || "连接站点" }}
    </h1>

    <div v-if="sessionExpired && !errorMsg" class="rail-check-note error">
      登录状态已失效，请重新登录。
    </div>
    <div v-else-if="errorMsg" class="rail-check-note error">
      {{ errorMsg }}
    </div>

    <div class="field-group">
      <label class="field-label" :for="`${formId}-url`">站点地址</label>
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

    <div class="field-group">
      <label class="field-label" :for="`${formId}-alias`">站点别名（可选）</label>
      <input
        :id="`${formId}-alias`"
        v-model="aliasInput"
        class="field-input"
        placeholder="例如 prod、staging，可用于 CLI --site"
        :disabled="probing"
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
        <span v-if="aliasInput.trim()" class="badge">{{ aliasInput.trim() }}</span>
      </div>
      <button
        class="btn btn-quiet btn-sm"
        type="button"
        :disabled="loggingIn"
        @click="backToUrl"
      >
        更换站点
      </button>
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

    <div class="field-group">
      <label class="field-label" :for="`${formId}-alias-step2`">站点别名（可选）</label>
      <input
        :id="`${formId}-alias-step2`"
        v-model="aliasInput"
        class="field-input"
        placeholder="例如 prod、staging，留空则不设置"
        :disabled="loggingIn"
      />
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
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { normalizeSiteAlias } from "@mxr612/blog-cli/site-utils";
import type { StudioConfigView } from "../types/studio";

let formSeq = 0;

const props = withDefaults(
  defineProps<{
    initialUrl?: string;
    initialAlias?: string;
    initialUsername?: string;
    startAtCredentials?: boolean;
    sessionExpired?: boolean;
    showCancel?: boolean;
    urlTitle?: string;
    submitTitle?: string;
    setDefault?: boolean;
  }>(),
  {
    initialUrl: "",
    initialAlias: "",
    initialUsername: "admin",
    startAtCredentials: false,
    sessionExpired: false,
    showCancel: false,
    urlTitle: "连接站点",
    submitTitle: "登录账号",
    setDefault: true,
  },
);

const emit = defineEmits<{
  authenticated: [config: StudioConfigView, postCount: number | null, siteUrl?: string];
  cancel: [];
}>();

const formId = `site-auth-${++formSeq}`;
const step = ref<"url" | "credentials">(
  props.startAtCredentials && props.initialUrl ? "credentials" : "url",
);
const authMode = ref<"password" | "token">("password");
const siteUrl = ref(props.initialUrl);
const connectedUrl = ref(
  props.startAtCredentials && props.initialUrl ? props.initialUrl : "",
);
const aliasInput = ref(props.initialAlias);
const username = ref(props.initialUsername || "admin");
const password = ref("");
const token = ref("");
const probing = ref(false);
const loggingIn = ref(false);
const errorMsg = ref("");
const passwordInputRef = ref<HTMLInputElement | null>(null);
const tokenInputRef = ref<HTMLInputElement | null>(null);

watch(
  () => [
    props.initialUrl,
    props.initialAlias,
    props.initialUsername,
    props.startAtCredentials,
  ],
  ([nextUrl, nextAlias, nextUser, nextStart]) => {
    if (probing.value || loggingIn.value) return;
    siteUrl.value = String(nextUrl ?? "");
    aliasInput.value = String(nextAlias ?? "");
    username.value = String(nextUser ?? "") || "admin";
    password.value = "";
    token.value = "";
    errorMsg.value = "";
    if (nextStart && nextUrl) {
      connectedUrl.value = String(nextUrl);
      step.value = "credentials";
    } else {
      connectedUrl.value = "";
      step.value = "url";
    }
  },
);

const canSubmitLogin = computed(() => {
  if (loggingIn.value || !connectedUrl.value) return false;
  if (authMode.value === "token") {
    return Boolean(token.value.trim());
  }
  return Boolean(username.value.trim() && password.value);
});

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
  try {
    normalizeSiteAlias(aliasInput.value);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    return;
  }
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
  let normalizedAlias: string | undefined;
  try {
    normalizedAlias = normalizeSiteAlias(aliasInput.value);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
    return;
  }

  const aliasPatch = normalizedAlias
    ? normalizedAlias
    : props.initialAlias
      ? ""
      : undefined;

  loggingIn.value = true;
  try {
    const res =
      authMode.value === "token"
        ? await window.studio.loginWithToken({
            url: connectedUrl.value,
            token: token.value.trim(),
            alias: aliasPatch,
            setDefault: props.setDefault,
          })
        : await window.studio.loginWithPassword({
            url: connectedUrl.value,
            username: username.value.trim(),
            password: password.value,
            alias: aliasPatch,
            setDefault: props.setDefault,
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
