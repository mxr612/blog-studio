import type { CliVersionInfo } from "./types.js";

export const PROTOCOL_VERSION = 2;
export const DEFAULT_HEADER_PREFIX = "X-Blog-Studio";
export const LEGACY_HEADER_PREFIX = "X-Mxr612";

export interface ProtocolVersionHeaderValues {
  cliVersion: string;
  minCliVersion: string;
  protocolVersion: number;
}

/**
 * Build Protocol v2 response headers, optionally also emitting legacy `X-Mxr612-*` headers.
 */
export function buildProtocolHeaders(
  meta: Pick<CliVersionInfo, "version" | "minCliVersion" | "protocolVersion">,
  options: { headerPrefix?: string; emitLegacyHeaders?: boolean } = {},
): Record<string, string> {
  const prefix = (options.headerPrefix ?? DEFAULT_HEADER_PREFIX).replace(
    /-+$/,
    "",
  );
  const headers: Record<string, string> = {
    [`${prefix}-Cli-Version`]: meta.version,
    [`${prefix}-Min-Cli-Version`]: meta.minCliVersion,
    [`${prefix}-Protocol-Version`]: String(meta.protocolVersion),
  };
  if (
    options.emitLegacyHeaders !== false &&
    prefix.toLowerCase() !== LEGACY_HEADER_PREFIX.toLowerCase()
  ) {
    headers[`${LEGACY_HEADER_PREFIX}-Cli-Version`] = meta.version;
    headers[`${LEGACY_HEADER_PREFIX}-Min-Cli-Version`] = meta.minCliVersion;
    headers[`${LEGACY_HEADER_PREFIX}-Protocol-Version`] = String(
      meta.protocolVersion,
    );
  }
  return headers;
}

function lookupHeader(
  headers: Headers | Record<string, string | undefined>,
  name: string,
): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return typeof val === "string" && val.trim() ? val.trim() : undefined;
  }
  const needle = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === needle && typeof v === "string" && v.trim()) {
      return v.trim();
    }
  }
  return undefined;
}

/**
 * Read Protocol v2 version headers, preferring `X-Blog-Studio-*` (or custom prefix)
 * and falling back to legacy `X-Mxr612-*`.
 */
export function readProtocolHeaders(
  headers: Headers | Record<string, string | undefined> | null | undefined,
  headerPrefix = DEFAULT_HEADER_PREFIX,
): ProtocolVersionHeaderValues | null {
  if (!headers) return null;
  const prefixes = [headerPrefix, DEFAULT_HEADER_PREFIX, LEGACY_HEADER_PREFIX]
    .map((p) => p.replace(/-+$/, ""))
    .filter((v, i, arr) => arr.indexOf(v) === i);

  for (const prefix of prefixes) {
    const cliVersion = lookupHeader(headers, `${prefix}-Cli-Version`);
    if (!cliVersion) continue;
    const minCliVersion =
      lookupHeader(headers, `${prefix}-Min-Cli-Version`) ?? "1.0.0";
    const protoRaw = lookupHeader(headers, `${prefix}-Protocol-Version`);
    const protoParsed = Number.parseInt(protoRaw ?? "", 10);
    return {
      cliVersion,
      minCliVersion,
      protocolVersion:
        Number.isFinite(protoParsed) && protoParsed >= 1 ? protoParsed : 1,
    };
  }
  return null;
}
