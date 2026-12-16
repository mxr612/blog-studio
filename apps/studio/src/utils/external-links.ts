export const WECHAT_MP_CONSOLE_URL = "https://mp.weixin.qq.com/";
export const WECHAT_DEV_PLATFORM_URL = "https://developers.weixin.qq.com/platform";

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const IMPLICIT_HTTP_HOST_RE =
  /^(?:localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?|\[::1\](?::\d+)?|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)(?:\/|$|:)/;

/**
 * Normalize and validate an HTTP(S) URL for external browser navigation.
 */
export function normalizeExternalHttpUrl(
  raw: string,
  opts?: { allowImplicitHttps?: boolean },
): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || /\s/.test(trimmed)) return "";

  let candidate = trimmed;
  if (opts?.allowImplicitHttps && !EXPLICIT_SCHEME_RE.test(candidate)) {
    if (!IMPLICIT_HTTP_HOST_RE.test(candidate)) return "";
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname)
    ) {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return "";
}

/**
 * Open a validated HTTP(S) URL in the user's external browser via Electron IPC.
 */
export function openExternalHttpUrl(
  raw: string,
  opts?: { allowImplicitHttps?: boolean },
): void {
  const url = normalizeExternalHttpUrl(raw, opts);
  if (!url) return;
  void window.studio?.openExternal?.(url)?.catch(() => {});
}
