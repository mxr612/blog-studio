import {
  createLocalFileUploadStore,
  parseFeatureFlag,
  type BlogServerOptions,
  type BlogStorageAdapter,
  type BlogUploadAdapter,
} from "@blog-studio/server";

export interface NuxtBlogRuntimeConfig {
  adminUsername?: string;
  adminPassword?: string;
  adminPasswordHash?: string;
  sessionSecret?: string;
  adminApiToken?: string;
  featurePosts?: unknown;
  featureComments?: unknown;
  featureLinks?: unknown;
  uploadDir?: string;
  aiProvider?: string;
  aiApiKey?: string;
  aiBaseUrl?: string;
  aiModel?: string;
  aiTimeoutMs?: number | string;
  commentPowMaxNumber?: number | string;
  commentPowTtlMs?: number | string;
  domains?: string[];
}

export interface ResolveNuxtBlogOptionsOverrides
  extends Partial<Omit<BlogServerOptions, "store" | "uploads" | "auth">> {
  store: BlogStorageAdapter;
  uploads?: BlogUploadAdapter;
  auth?: Partial<BlogServerOptions["auth"]>;
}

function toPositiveInt(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : undefined;
}

/**
 * Map Nuxt `useRuntimeConfig()` fields into {@link BlogServerOptions}.
 */
export function resolveNuxtBlogOptions(
  runtimeConfig: NuxtBlogRuntimeConfig,
  overrides: ResolveNuxtBlogOptionsOverrides,
): BlogServerOptions {
  const aiApiKey = runtimeConfig.aiApiKey?.trim() || "";
  const uploads =
    overrides.uploads ??
    (runtimeConfig.uploadDir?.trim()
      ? createLocalFileUploadStore(runtimeConfig.uploadDir.trim())
      : undefined);

  return {
    ...overrides,
    store: overrides.store,
    uploads,
    auth: {
      username: runtimeConfig.adminUsername ?? "admin",
      password: runtimeConfig.adminPassword,
      passwordHash: runtimeConfig.adminPasswordHash,
      sessionSecret: runtimeConfig.sessionSecret,
      apiToken: runtimeConfig.adminApiToken,
      ...(overrides.auth ?? {}),
    },
    features: {
      posts: parseFeatureFlag(runtimeConfig.featurePosts, true),
      comments: parseFeatureFlag(runtimeConfig.featureComments, true),
      links: parseFeatureFlag(runtimeConfig.featureLinks, true),
      ...(overrides.features ?? {}),
    },
    ai:
      overrides.ai ??
      (aiApiKey
        ? {
            provider: runtimeConfig.aiProvider || "openai-compatible",
            apiKey: aiApiKey,
            baseUrl: runtimeConfig.aiBaseUrl || "https://api.openai.com/v1",
            model: runtimeConfig.aiModel || "gpt-4o-mini",
            timeoutMs: toPositiveInt(runtimeConfig.aiTimeoutMs) ?? 30_000,
          }
        : undefined),
    pow: {
      maxNumber: toPositiveInt(runtimeConfig.commentPowMaxNumber),
      ttlMs: toPositiveInt(runtimeConfig.commentPowTtlMs),
      ...(overrides.pow ?? {}),
    },
    domains: overrides.domains ?? runtimeConfig.domains,
  };
}
