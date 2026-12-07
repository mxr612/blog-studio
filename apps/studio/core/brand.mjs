/**
 * Single source of truth for Blog Studio brand tokens and protocol header compatibility.
 * Updating this file (alongside package manifests) is the main step when rebranding.
 */

export const PRODUCT_NAME = "Blog Studio";
export const CLI_NAME = "blog-studio";
export const APP_ID = "dev.blogstudio.app";
export const COPYRIGHT = "Copyright © 2026 mxr612 & contributors";
export const HOMEPAGE_URL = "https://github.com/mxr612/blog-studio";
export const EXAMPLE_SITE_URL = "https://blog.example.com";

export const SKILL_NAME = "blog-studio";
export const SKILL_META_FILENAME = ".blog-studio-skill.json";
export const LEGACY_SKILL_META_FILENAME = ".mxr612-skill.json";

export const CONFIG_DIR_NAME = "blog-studio";
export const MANAGED_INSTALL_DIR_NAME = "blog-studio";

export const INSTALL_DIR_ENV = "BLOG_STUDIO_INSTALL_DIR";
export const LEGACY_INSTALL_DIR_ENV = "MXR612_INSTALL_DIR";

export const HEADER_PREFIX = "x-blog-studio";
export const LEGACY_HEADER_PREFIX = "x-mxr612";

export const CLI_VERSION_HEADER = `${HEADER_PREFIX}-cli-version`;
export const MIN_CLI_VERSION_HEADER = `${HEADER_PREFIX}-min-cli-version`;
export const PROTOCOL_VERSION_HEADER = `${HEADER_PREFIX}-protocol-version`;

export const LEGACY_CLI_VERSION_HEADER = `${LEGACY_HEADER_PREFIX}-cli-version`;
export const LEGACY_MIN_CLI_VERSION_HEADER = `${LEGACY_HEADER_PREFIX}-min-cli-version`;
export const LEGACY_PROTOCOL_VERSION_HEADER = `${LEGACY_HEADER_PREFIX}-protocol-version`;

/**
 * Read a protocol header from Fetch `Headers` or a plain object, preferring the
 * primary `x-blog-studio-*` prefix and falling back to legacy `x-mxr612-*`.
 * @param {Headers | Record<string, string | undefined> | null | undefined} headers
 * @param {"cli-version" | "min-cli-version" | "protocol-version"} suffix
 * @returns {string | undefined}
 */
export function readProtocolHeader(headers, suffix) {
  if (!headers) return undefined;
  const primary = `${HEADER_PREFIX}-${suffix}`;
  const legacy = `${LEGACY_HEADER_PREFIX}-${suffix}`;
  if (typeof headers.get === "function") {
    const val = headers.get(primary) ?? headers.get(legacy);
    return typeof val === "string" && val.trim() ? val.trim() : undefined;
  }
  const record = /** @type {Record<string, string | undefined>} */ (headers);
  for (const key of [primary, legacy]) {
    for (const [k, v] of Object.entries(record)) {
      if (k.toLowerCase() === key && typeof v === "string" && v.trim()) {
        return v.trim();
      }
    }
  }
  return undefined;
}
