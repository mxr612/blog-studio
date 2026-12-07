export const PRODUCT_NAME: string;
export const CLI_NAME: string;
export const APP_ID: string;
export const COPYRIGHT: string;
export const HOMEPAGE_URL: string;
export const EXAMPLE_SITE_URL: string;

export const SKILL_NAME: string;
export const SKILL_META_FILENAME: string;
export const LEGACY_SKILL_META_FILENAME: string;

export const CONFIG_DIR_NAME: string;
export const MANAGED_INSTALL_DIR_NAME: string;

export const INSTALL_DIR_ENV: string;
export const LEGACY_INSTALL_DIR_ENV: string;

export const HEADER_PREFIX: string;
export const LEGACY_HEADER_PREFIX: string;

export const CLI_VERSION_HEADER: string;
export const MIN_CLI_VERSION_HEADER: string;
export const PROTOCOL_VERSION_HEADER: string;

export const LEGACY_CLI_VERSION_HEADER: string;
export const LEGACY_MIN_CLI_VERSION_HEADER: string;
export const LEGACY_PROTOCOL_VERSION_HEADER: string;

export function readProtocolHeader(
  headers: Headers | Record<string, string | undefined> | null | undefined,
  suffix: "cli-version" | "min-cli-version" | "protocol-version",
): string | undefined;
