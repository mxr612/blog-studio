import { spawn } from "node:child_process";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { gunzipSync } from "node:zlib";
import {
  CLI_NAME,
  CONFIG_DIR_NAME,
  EXAMPLE_SITE_URL,
  PRODUCT_NAME,
  SKILL_NAME,
} from "./brand.mjs";
import { callStudioBridge, readBridgeInfo } from "./bridge.mjs";
import {
  ApiError,
  applySiteCookieUpdate,
  buildCreatePayload,
  buildDraftPayload,
  buildUpdatePayload,
  createPostsClient,
  errorExitCode,
  verifyAdminConnection,
} from "./client.mjs";
import {
  assertUniqueAlias,
  defaultConfigPath,
  extractManifestFeatures,
  isWechatSiteUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizeSiteAlias,
  normalizeWechatSiteUrl,
  normalizeWechatThemeId,
  parseSiteFeatureList,
  readConfig,
  removeSiteConfig,
  renameSiteAlias,
  resolveAccountWorkspaceDir,
  resolveConnection,
  resolveEffectiveSiteFeatures,
  resolveSiteRef,
  sanitizeWechatPublicMeta,
  SITE_FEATURE_KEYS,
  updateSiteFeatures,
  upsertSiteConfig,
  WECHAT_SITE_FEATURES,
  WECHAT_THEMES,
  writeConfig,
} from "./config.mjs";
import { createWechatOpenApiClient } from "./wechat-openapi.mjs";
import { createWechatWebClient } from "./wechat-web.mjs";
import {
  defaultWechatBundlesPath,
  findWechatBundleByArticleId,
  findWechatBundleByMediaId,
  findWechatBundleByMsgId,
  listWechatBundles,
  readWechatBundles,
  upsertWechatBundle,
  writeWechatBundles,
} from "./wechat-bundles.mjs";
import {
  normalizeWechatCropSpec,
  parseWechatCompositePostId,
  prepareWechatArticleForUpload,
  WECHAT_LIMITS,
} from "./wechat-shared.mjs";
import { renderWechatArticleHtml } from "./wechat-render.mjs";
import {
  defaultAssetsRoot,
  getInstallStatus,
  installCliBinary,
  installManagedBundle,
  installSkill,
  resolveBundledAssets,
} from "./install.mjs";
import {
  compareSemver,
  computeLocalBundleSummary,
  defaultManagedInstallRoot,
  detectInstallMode,
  readBundleVersionInfo,
  readBundleVersionInfoSync,
  sha256Hex,
} from "./version.mjs";
import {
  computePostSyncHash,
  detectImageMime,
  extractPostFromMarkdown,
  findLocalImages,
  formatPostMarkdown,
  isLivePostStatus,
  MAX_IMAGE_BYTES,
  normalizeCitationStyle,
  POST_STATUSES,
  postTitleSlug,
  publicPostPath,
  rewriteMarkdownImages,
  translationStatusOf,
} from "./frontmatter.mjs";
import { normalizeBodyForCompare } from "./draft-compare.mjs";
import {
  embedCitationFrontmatter,
  extractCitationFrontmatter,
  extractCitedKeysFromMarkdown,
  pruneBibtexForMarkdown,
  sidecarBibPathForMarkdown,
} from "./bibtex.mjs";

/** @typedef {import("./frontmatter.mjs").PostRecord} PostRecord */
/** @typedef {import("./frontmatter.mjs").PostStatus} PostStatus */
/** @typedef {import("./frontmatter.mjs").Locale} Locale */

const BUNDLED_VERSION_INFO = readBundleVersionInfoSync(defaultAssetsRoot());

/**
 * Self-describing machine-readable schema emitted by `${CLI_NAME} schema`.
 */
export const CLI_SCHEMA = {
  name: CLI_NAME,
  version: BUNDLED_VERSION_INFO.version,
  protocolVersion: BUNDLED_VERSION_INFO.protocolVersion,
  minCliVersion: BUNDLED_VERSION_INFO.minCliVersion,
  capabilities: BUNDLED_VERSION_INFO.capabilities,
  description:
    "Unified article, comment, link, WeChat, and Desktop Studio CLI for Blog Studio Protocol v3 sites",
  exitCodes: {
    0: "Success",
    1: "Runtime, network, or server error",
    2: "CLI usage, input validation, frontmatter, image, conflict, or ambiguous reference error",
    3: "Authentication missing or unauthorized (401/403)",
    4: "Post or resource not found (404)",
  },
  auth: {
    precedence: [
      "CLI flags (--site/-s or --url, plus --token or --username/--password)",
      "Environment variables (POST_CLI_SITE or POST_CLI_URL, plus POST_CLI_TOKEN or POST_CLI_USERNAME + POST_CLI_PASSWORD)",
      `Persisted CLI config (~/.config/${CONFIG_DIR_NAME}/config.json or POST_CLI_CONFIG)`,
      "Local .env in cwd (ONLY when target URL is loopback: localhost, 127.0.0.1, ::1)",
    ],
    envVars: {
      POST_CLI_SITE:
        `Target site alias, host, or URL (e.g. prod or ${EXAMPLE_SITE_URL})`,
      POST_CLI_URL: `Target site base URL (e.g. ${EXAMPLE_SITE_URL})`,
      POST_CLI_TOKEN:
        "Static Bearer API token matching server BLOG_ADMIN_API_TOKEN (or NUXT_ADMIN_API_TOKEN)",
      POST_CLI_USERNAME: "Admin username for login (exchanges for a long-lived Bearer key, or cookie on legacy servers)",
      POST_CLI_PASSWORD: "Admin password for login (exchanges for a long-lived Bearer key, or cookie on legacy servers)",
      POST_CLI_CONFIG: "Override path for persisted config JSON",
      WECHAT_APP_ID: "WeChat Official Account AppID",
      WECHAT_APP_SECRET: "WeChat Official Account AppSecret",
      WECHAT_PROXY_URL: "Optional HTTPS relay URL for WeChat OpenAPI IP whitelist",
    },
    bearerAuth: {
      header: "Authorization: Bearer <token>",
      serverEnvVar: "BLOG_ADMIN_API_TOKEN",
      signedKeyPrefix: "bsk1",
      disabledWhenUnset: true,
    },
    cookieAuth: {
      loginEndpoint: "POST /api/admin/login",
      logoutEndpoint: "POST /api/admin/logout",
      cookieName: "admin_session",
      note: "Password login returns a stateless non-expiring Bearer key (`bsk1.`) and also sets a legacy `admin_session` cookie for older clients.",
    },
  },
  frontmatter: {
    editableFields: [
      "id",
      "slug",
      "title",
      "summary",
      "status",
      "excludeFromRss",
      "tags",
      "publishedAt",
    ],
    readOnlyFields: ["sourceLocale", "translationStatus", "updatedAt"],
    statuses: [...POST_STATUSES],
    notes: [
      "Drafts may omit title/body and carry an internal `draft-<uuid>` placeholder slug until first publish/hide (slug and publicPath stabilize on first live transition).",
      'Hidden posts (`status: "hidden"`) are unlisted: directly accessible at their permanent `/blog/<id>-<slug>` link (rendered with `noindex`), excluded from public blog listings, RSS feeds, and sitemaps.',
      'Published posts with `excludeFromRss: true` remain in public blog listings, sitemaps, and direct links, while host RSS feeds omit them. Pass `--exclude-from-rss` or `--no-exclude-from-rss` on `create`, `update`, `publish`, `list`, or `studio patch`.',
      `Archived posts (\`status: "archived"\`) are soft-deleted (\`publishedAt: null\`, hidden in Desktop Studio), while remaining readable and restorable (\`${CLI_NAME} list --status archived\`, \`${CLI_NAME} get\`, \`${CLI_NAME} unpublish\`, \`${CLI_NAME} publish\`, \`${CLI_NAME} hide\`) via CLI.`,
      `Published and hidden posts support an isolated staged \`draft\` revision via PUT/DELETE /api/admin/posts/:id/draft (\`${CLI_NAME} draft ...\`, \`${CLI_NAME} update --draft\`, \`${CLI_NAME} push --draft\`) without altering the live content until \`${CLI_NAME} publish\`, \`${CLI_NAME} hide\`, \`${CLI_NAME} draft publish\`, or PUT /api/admin/posts/:id.`,
      "On create, an omitted or null publishedAt on a published or hidden post makes the server stamp the current UTC time. On PUT /api/admin/posts/:id, an omitted publishedAt keeps the stored date and only an explicit null or empty string restamps it; partial CLI updates preserve existing publishedAt unless --published-at or --clear-published-at is given. Editing a post never moves publishedAt; the sitemap lastmod and article:modified_time follow contentUpdatedAt, which changes only when public content does (staged drafts leave it alone).",
      "On create/update of published or hidden posts in Protocol v3, servers store and serve client-supplied translations (`translations`, `sourceLocale`, `summarySource`) without calling any server-side LLM. Desktop Studio generates one canonical bilingual summary + translation locally in background and syncs it to all bound sites; CLI/Agent callers supply translations declaratively on create/update or via `translations set`.",
    ],
  },
  commands: {
    help: { summary: "Show usage help", args: [] },
    version: {
      summary: "Show CLI version, protocol version, and install mode",
      aliases: ["--version", "-v"],
      args: [],
      options: ["--json"],
    },
    schema: { summary: "Print this JSON schema for AI agents", args: [] },
    login: {
      summary: "Sign in and save cookie, Bearer token, or WeChat Official Account credentials to local config",
      aliases: ["auth login", "sites add"],
      options: [
        "--site",
        "--url",
        "--provider",
        "--alias",
        "--token",
        "--username",
        "--password",
        "--password-stdin",
        "--app-id",
        "--app-secret",
        "--app-secret-stdin",
        "--proxy-url",
        "--author",
        "--theme",
        "--no-save",
        "--no-verify",
      ],
    },
    logout: {
      summary: "Clear saved credentials for the target site (or --all)",
      aliases: ["auth logout"],
      args: ["[site]"],
      options: ["--site", "--url", "--all", "--json"],
    },
    whoami: {
      summary: "Verify connectivity and authentication state",
      aliases: ["status", "auth status"],
      options: ["--site", "--url", "--token", "--json"],
    },
    sites: {
      summary:
        "List, inspect, add, alias, configure modules, or remove saved sites",
      aliases: ["site"],
      args: [
        "<list|current|alias|features|remove|add>",
        "[ref]",
        "[alias]",
      ],
      options: [
        "--verify",
        "--clear",
        "--enable",
        "--disable",
        "--set",
        "--reset",
        "--url",
        "--alias",
        "--token",
        "--username",
        "--password",
        "--password-stdin",
        "--no-save",
        "--no-verify",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    list: {
      summary:
        "List posts with optional filters (supports comma-separated --status and --has-draft)",
      aliases: ["ls"],
      options: [
        "--status",
        "--has-draft",
        "--exclude-from-rss",
        "--no-exclude-from-rss",
        "--tag",
        "--search",
        "--offset",
        "--limit",
        "--json",
      ],
    },
    get: {
      summary:
        "Fetch a single post by id, Base58 slug/URL, or slug prefix (pass --draft to inspect staged edits)",
      args: ["<ref>"],
      options: [
        "--draft",
        "--raw",
        "--body",
        "--body-only",
        "--locale",
        "--json",
      ],
    },
    create: {
      summary: "Create a post from flags, Markdown file, or JSON",
      args: [],
      options: [
        "--title",
        "--summary",
        "--body",
        "--body-file",
        "--status",
        "--exclude-from-rss",
        "--no-exclude-from-rss",
        "--tags",
        "--tag",
        "--published-at",
        "--from",
        "--stdin-json",
        "--json-file",
        "--upload-images",
        "--author",
        "--theme",
        "--cover",
        "--source-url",
        "--wechat-publish",
        "--wechat-mass",
        "--send-ignore-reprint",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    update: {
      summary:
        "Partially update a post while preserving omitted fields (pass --draft to stage changes on a published post)",
      args: ["<ref>"],
      options: [
        "--draft",
        "--title",
        "--summary",
        "--body",
        "--body-file",
        "--status",
        "--exclude-from-rss",
        "--no-exclude-from-rss",
        "--tags",
        "--tag",
        "--add-tag",
        "--remove-tag",
        "--published-at",
        "--clear-published-at",
        "--if-unmodified-since",
        "--from",
        "--stdin-json",
        "--json-file",
        "--upload-images",
        "--author",
        "--theme",
        "--cover",
        "--source-url",
        "--wechat-publish",
        "--wechat-mass",
        "--send-ignore-reprint",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    publish: {
      summary:
        "Publish a post or promote a staged draft (with optional overrides)",
      args: ["<ref>"],
      options: [
        "--title",
        "--summary",
        "--body",
        "--body-file",
        "--exclude-from-rss",
        "--no-exclude-from-rss",
        "--tags",
        "--tag",
        "--add-tag",
        "--remove-tag",
        "--published-at",
        "--clear-published-at",
        "--from",
        "--stdin-json",
        "--json-file",
        "--upload-images",
        "--author",
        "--theme",
        "--cover",
        "--crop-235",
        "--crop-1",
        "--source-url",
        "--wechat-mass",
        "--tag-id",
        "--client-msg-id",
        "--send-ignore-reprint",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    hide: {
      summary:
        "Make a post unlisted (status=hidden: accessible only via direct link, excluded from public lists/RSS/sitemap)",
      args: ["<ref>"],
      options: [
        "--title",
        "--summary",
        "--body",
        "--body-file",
        "--tags",
        "--tag",
        "--add-tag",
        "--remove-tag",
        "--published-at",
        "--clear-published-at",
        "--from",
        "--stdin-json",
        "--json-file",
        "--upload-images",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    unpublish: {
      summary:
        "Revert a published, hidden, or archived post to draft status (preserves staged draft content if present)",
      args: ["<ref>"],
      options: ["--dry-run", "--json"],
      supportsDryRun: true,
    },
    draft: {
      summary:
        "Inspect, stage, publish, or discard an unpublished draft revision (including staged drafts on published/hidden posts)",
      args: ["<show|save|publish|discard>", "<ref>"],
      options: [
        "--raw",
        "--body",
        "--body-only",
        "--title",
        "--summary",
        "--body-file",
        "--tags",
        "--tag",
        "--add-tag",
        "--remove-tag",
        "--published-at",
        "--clear-published-at",
        "--if-unmodified-since",
        "--from",
        "--stdin-json",
        "--json-file",
        "--upload-images",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    archive: {
      summary:
        "Soft-delete / archive a post (sets status=archived, publishedAt=null; hidden in Studio, readable via CLI)",
      args: ["<ref>"],
      options: ["--dry-run", "--json"],
      supportsDryRun: true,
    },
    translations: {
      summary:
        "Inspect or declaratively update client-generated translations and summary fields for a post",
      args: ["<get|set>", "<ref>"],
      options: ["--stdin-json", "--json-file", "--summary", "--dry-run", "--json"],
      supportsDryRun: true,
    },
    upload: {
      summary: "Upload one or more PNG/JPEG/GIF/WebP images (max 5 MB each; pass --thumb for WeChat permanent cover material)",
      args: ["<file...>"],
      options: ["--thumb", "--cover", "--dry-run", "--json"],
      supportsDryRun: true,
    },
    pull: {
      summary:
        "Export one post or --all posts as local Markdown files (supports comma-separated --status and --draft)",
      args: ["[ref]"],
      options: [
        "--all",
        "--status",
        "--draft",
        "--dir",
        "--force",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    push: {
      summary:
        "Create or update posts from local Markdown files (pass --draft to stage changes on published posts)",
      args: ["<file...>"],
      options: [
        "--draft",
        "--upload-images",
        "--force",
        "--no-writeback",
        "--author",
        "--theme",
        "--cover",
        "--crop-235",
        "--crop-1",
        "--source-url",
        "--wechat-publish",
        "--wechat-mass",
        "--tag-id",
        "--client-msg-id",
        "--send-ignore-reprint",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    edit: {
      summary: "Edit a post in $VISUAL/$EDITOR via a temporary Markdown file",
      args: ["<ref>"],
      options: [
        "--editor",
        "--upload-images",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    new: {
      summary: "Scaffold a new local Markdown draft file",
      args: ["[file]"],
      options: [
        "--title",
        "--summary",
        "--status",
        "--tags",
        "--tag",
        "--body",
        "--dir",
        "--force",
        "--edit",
        "--push",
        "--editor",
        "--upload-images",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    studio: {
      summary:
        "Inspect, patch, refresh, or open Desktop Studio via its loopback bridge",
      args: ["<status|current|patch|refresh|open>"],
      options: [
        "--site",
        "--url",
        "--title",
        "--summary",
        "--body",
        "--body-file",
        "--target",
        "--replacement",
        "--context-before",
        "--context-after",
        "--bib",
        "--bib-file",
        "--bib-upsert",
        "--remove-bib-keys",
        "--status",
        "--exclude-from-rss",
        "--no-exclude-from-rss",
        "--tags",
        "--tag",
        "--append",
        "--stdin-json",
        "--json-file",
        "--bridge-file",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    comments: {
      summary:
        "List/moderate reader comments (spam cascades matching email/URL/body root domains and saves rules) and manage spam rules",
      args: ["<list|approve|reject|spam|pending|rules>", "[id|subcmd]"],
      options: [
        "--status",
        "--page",
        "--reply",
        "--kind",
        "--value",
        "--apply",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    links: {
      summary: "Manage friend links",
      args: ["<list|create|update|delete>", "[id]"],
      options: [
        "--name",
        "--link-url",
        "--description",
        "--image",
        "--sort",
        "--active",
        "--no-active",
        "--inactive",
        "--stdin-json",
        "--json-file",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    backup: {
      summary:
        "Inspect scheduled S3 backups, trigger a snapshot, download/verify, delete, or restore",
      aliases: ["backups"],
      args: ["<status|list|run|download|delete|restore>", "[name]"],
      options: [
        "--latest",
        "--limit",
        "--out",
        "--dir",
        "--force",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    skill: {
      summary:
        `Inspect, print, or install the bundled ${SKILL_NAME} SKILL.md for external AI harnesses`,
      args: ["<path|print|install>"],
      options: ["--dir", "--dry-run", "--json"],
      supportsDryRun: true,
    },
    cli: {
      summary:
        "Inspect status, check server compatibility/updates, symlink CLI, or upgrade from target site",
      args: ["<status|check|install|upgrade>"],
      options: [
        "--offline",
        "--install-dir",
        "--bin-dir",
        "--dir",
        "--no-skill",
        "--force",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    upgrade: {
      summary:
        "Download, verify, and atomically install the CLI & skill bundle from the target site",
      aliases: ["cli upgrade"],
      args: [],
      options: [
        "--install-dir",
        "--bin-dir",
        "--dir",
        "--no-skill",
        "--force",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
    wechat: {
      summary:
        "Manage WeChat Official Account multi-article bundles, offline rendering, mobile preview, tags, mass status/delete, materials, stats, publish status, and quota",
      args: [
        "<render|publish-status|quota|bundle|preview|tags|mass-status|mass-delete|publish-delete|materials|stats>",
        "[subcmd|file|id...]",
      ],
      options: [
        "--theme",
        "--title",
        "--author",
        "--cover",
        "--crop-235",
        "--crop-1",
        "--source-url",
        "--no-footnote-links",
        "--out",
        "--path",
        "--index",
        "--wx",
        "--openid",
        "--preview-wx",
        "--tag-id",
        "--client-msg-id",
        "--label",
        "--offset",
        "--limit",
        "--begin-date",
        "--end-date",
        "--stats-kind",
        "--wechat-publish",
        "--wechat-mass",
        "--send-ignore-reprint",
        "--confirm",
        "--dry-run",
        "--json",
      ],
      supportsDryRun: true,
    },
  },
  httpApi: {
    endpoints: [
      { method: "POST", path: "/api/admin/login", auth: false },
      { method: "POST", path: "/api/admin/logout", auth: false },
      { method: "GET", path: "/api/admin/cli/manifest", auth: true },
      { method: "GET", path: "/api/admin/cli/bundle", auth: true },
      { method: "GET", path: "/api/admin/posts", auth: true },
      { method: "POST", path: "/api/admin/posts", auth: true },
      { method: "GET", path: "/api/admin/posts/:id", auth: true },
      { method: "PUT", path: "/api/admin/posts/:id", auth: true },
      { method: "PUT", path: "/api/admin/posts/:id/draft", auth: true },
      { method: "DELETE", path: "/api/admin/posts/:id/draft", auth: true },
      { method: "PUT", path: "/api/admin/posts/:id/translations", auth: true },
      { method: "DELETE", path: "/api/admin/posts/:id", auth: true },
      {
        method: "POST",
        path: "/api/admin/upload",
        auth: true,
        contentType: "multipart/form-data (field: file)",
      },
      { method: "GET", path: "/api/admin/comments", auth: true },
      { method: "PATCH", path: "/api/admin/comments/:id", auth: true },
      { method: "GET", path: "/api/admin/comment-spam-rules", auth: true },
      { method: "POST", path: "/api/admin/comment-spam-rules", auth: true },
      {
        method: "DELETE",
        path: "/api/admin/comment-spam-rules/:id",
        auth: true,
      },
      { method: "GET", path: "/api/admin/links", auth: true },
      { method: "POST", path: "/api/admin/links", auth: true },
      { method: "PUT", path: "/api/admin/links/:id", auth: true },
      { method: "DELETE", path: "/api/admin/links/:id", auth: true },
      { method: "GET", path: "/api/admin/backups", auth: true },
      { method: "POST", path: "/api/admin/backups", auth: true },
      { method: "GET", path: "/api/admin/backups/:name", auth: true },
      { method: "DELETE", path: "/api/admin/backups/:name", auth: true },
      { method: "POST", path: "/api/admin/backups/:name/restore", auth: true },
    ],
  },
};

const HELP_TEXT = `${CLI_NAME} — Manage blog articles, admin resources, and Desktop Studio

Usage:
  ${CLI_NAME} <command> [arguments] [options]

Commands:
  login                         Exchange credentials for a long-lived Bearer key, or save token/WeChat creds (--alias, --provider)
  logout [site]                 Remove saved credentials (--all clears all sites)
  whoami | status               Check target site, auth source, and connectivity
  sites <subcmd>                Manage saved sites (list|current|alias|features|remove|add)
  list | ls                     List posts (--status draft,published, --has-draft, --exclude-from-rss, --tag, --search)
  get <ref>                     Inspect post by id, Base58 slug/URL, or prefix (--draft shows staged)
  create                        Create a post (--title/--body, --from <file>, --stdin-json, --exclude-from-rss)
  update <ref>                  Update a post (partial update preserves publishedAt; --draft stages edits; --if-unmodified-since <iso>; --no-exclude-from-rss)
  publish <ref>                 Publish a draft or promote a live post's staged draft (--exclude-from-rss)
  hide <ref>                    Make a post unlisted (status=hidden, direct link only)
  unpublish <ref>               Revert a published, hidden, or archived post to draft
  draft <subcmd> <ref>          Manage staged/draft revisions (show|save|publish|discard)
  archive <ref>                 Soft-delete / archive a post (status=archived, CLI still reads)
  translations <get|set> <ref>  Inspect or set post translations & summary (--stdin-json / --json-file)
  upload <file...>              Upload PNG/JPEG/GIF/WebP images (max 5 MB; --thumb for WeChat cover)
  pull [ref]                    Save post(s) to per-site Markdown+Frontmatter folder (--all, --draft)
  push <file...>                Push local Markdown file(s) back to server (--draft stages changes)
  edit <ref>                    Edit a post in $VISUAL / $EDITOR and push changes
  new [file]                    Scaffold a new local Markdown draft (--edit, --push)
  comments <subcmd>             Moderate comments (list/approve/reject/spam/pending/rules)
  links <subcmd>                Manage friend links (list/create/update/delete)
  backup <subcmd>               Manage scheduled S3 backups (status/list/run/download/delete/restore)
  studio <subcmd>               Interact with Desktop Studio (status/current/patch/refresh/open)
  skill <path|print|install>    Inspect or install bundled SKILL.md for AI harnesses
  cli <subcmd>                  Check status/updates, symlink CLI, or upgrade (status|check|install|upgrade)
  upgrade                       Download, verify, and upgrade CLI & Skill from target site
  wechat <subcmd>               WeChat Official Account tools (render|publish-status|quota|bundle|preview|tags|mass-status|mass-delete|publish-delete|materials|stats)
  version                       Show CLI version, protocol version, and install mode
  schema                        Output machine-readable CLI & HTTP API JSON schema
  help                          Show this help

Global Options:
  -s, --site <alias|url>        Target saved site by alias, host, or URL (env: POST_CLI_SITE)
  --url <url>                   Target site URL (env: POST_CLI_URL)
  --token <token>               Bearer API token (env: POST_CLI_TOKEN)
  --username <user>             Admin username (env: POST_CLI_USERNAME)
  --password <pass>             Admin password (env: POST_CLI_PASSWORD)
  --config <path>               Config file path (env: POST_CLI_CONFIG)
  --json                        Output structured JSON (and JSON errors on stderr)
  --dry-run                     Preview mutations without calling write endpoints
  -v, --version                 Show CLI version info
  -h, --help                    Show help

Exit Codes:
  0  Success
  1  Runtime, network, or server failure
  2  Usage, validation, frontmatter, image, conflict, or ambiguous reference error
  3  Authentication required or unauthorized (401/403)
  4  Post or resource not found (404)
`;

const BOOLEAN_FLAGS = new Set([
  "help",
  "h",
  "version",
  "v",
  "json",
  "dry-run",
  "offline",
  "no-skill",
  "draft",
  "has-draft",
  "force",
  "all",
  "raw",
  "body-only",
  "stdin-json",
  "password-stdin",
  "no-save",
  "save",
  "no-verify",
  "verify",
  "no-writeback",
  "writeback",
  "upload-images",
  "clear-published-at",
  "exclude-from-rss",
  "no-exclude-from-rss",
  "edit",
  "push",
  "append",
  "bib-upsert",
  "active",
  "no-active",
  "inactive",
  "apply",
  "latest",
  "confirm",
  "clear",
  "reset",
  "app-secret-stdin",
  "wechat-publish",
  "wechat-mass",
  "send-ignore-reprint",
  "no-footnote-links",
  "footnote-links",
  "thumb",
]);

const VALUE_FLAGS = new Set([
  "site",
  "provider",
  "app-id",
  "app-secret",
  "proxy-url",
  "author",
  "theme",
  "cover",
  "source-url",
  "alias",
  "enable",
  "disable",
  "set",
  "url",
  "token",
  "username",
  "password",
  "config",
  "status",
  "tag",
  "tags",
  "add-tag",
  "remove-tag",
  "search",
  "limit",
  "offset",
  "locale",
  "title",
  "summary",
  "body",
  "body-file",
  "target",
  "replacement",
  "context-before",
  "context-after",
  "bib",
  "bib-file",
  "remove-bib-keys",
  "published-at",
  "if-unmodified-since",
  "from",
  "json-file",
  "dir",
  "editor",
  "bridge-file",
  "reply",
  "page",
  "name",
  "link-url",
  "description",
  "image",
  "sort",
  "kind",
  "value",
  "bin-dir",
  "install-dir",
  "out",
  "path",
  "index",
  "wx",
  "openid",
  "preview-wx",
  "tag-id",
  "client-msg-id",
  "label",
  "crop-235",
  "crop-1",
  "begin-date",
  "end-date",
  "stats-kind",
]);

const REPEATABLE_FLAGS = new Set(["tag", "add-tag", "remove-tag"]);

/**
 * Parse CLI arguments into command, positionals, and typed flag map.
 * @param {string[]} argv
 * @returns {{ command: string, positionals: string[], flags: Record<string, string | boolean | string[]> }}
 */
export function parseCliArgs(argv) {
  /** @type {Record<string, string | boolean | string[]>} */
  const flags = {};
  /** @type {string[]} */
  const positionals = [];
  let command = "";
  let afterDoubleDash = false;

  const setRepeatable = (
    /** @type {string} */ key,
    /** @type {string} */ val,
  ) => {
    const prev = flags[key];
    if (Array.isArray(prev)) prev.push(val);
    else flags[key] = [val];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (afterDoubleDash) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg === "-s") {
      if (i + 1 >= argv.length) {
        throw new ApiError("USAGE_ERROR", "Option -s requires a value", 400);
      }
      i += 1;
      flags.site = argv[i] ?? "";
      continue;
    }
    if (arg.startsWith("-s=")) {
      flags.site = arg.slice(3);
      continue;
    }
    if (!arg.startsWith("--") || arg === "-") {
      positionals.push(arg);
      if (!command) {
        command = arg;
      } else if (
        command === "auth" &&
        positionals.length === 2 &&
        (arg === "login" || arg === "logout" || arg === "status")
      ) {
        command = arg === "status" ? "whoami" : arg;
      }
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const rawName = eqIdx >= 0 ? arg.slice(2, eqIdx) : arg.slice(2);
    const hasInlineValue = eqIdx >= 0;
    const inlineValue = eqIdx >= 0 ? arg.slice(eqIdx + 1) : "";

    // `--body` is boolean on `get` and `draft show` (`--body` = body only), and a string value on write commands.
    const treatAsBoolean =
      BOOLEAN_FLAGS.has(rawName) ||
      (rawName === "body" &&
        (command === "get" ||
          (command === "draft" && positionals[1] === "show")) &&
        !hasInlineValue);

    if (treatAsBoolean) {
      if (hasInlineValue) {
        if (inlineValue === "true") flags[rawName] = true;
        else if (inlineValue === "false") flags[rawName] = false;
        else {
          throw new ApiError(
            "USAGE_ERROR",
            `Flag --${rawName} does not take value "${inlineValue}"`,
            400,
          );
        }
      } else {
        flags[rawName] = true;
      }
      continue;
    }

    if (VALUE_FLAGS.has(rawName)) {
      let val = inlineValue;
      if (!hasInlineValue) {
        if (i + 1 >= argv.length) {
          throw new ApiError(
            "USAGE_ERROR",
            `Option --${rawName} requires a value`,
            400,
          );
        }
        i += 1;
        val = argv[i] ?? "";
      }
      if (REPEATABLE_FLAGS.has(rawName)) {
        setRepeatable(rawName, val);
      } else {
        flags[rawName] = val;
      }
      continue;
    }

    throw new ApiError("USAGE_ERROR", `Unknown option: --${rawName}`, 400);
  }

  if (positionals[0] === "auth") {
    const sub = positionals[1];
    if (sub === "login" || sub === "logout" || sub === "status") {
      positionals.splice(0, 2);
      command = sub === "status" ? "whoami" : sub;
    }
  } else if (positionals.length > 0) {
    command = positionals.shift() ?? "";
  }

  return { command, positionals, flags };
}

/**
 * Split a command string like `code --wait` or `"My Editor" -n` into `[cmd, ...args]`.
 * @param {string} commandLine
 * @returns {string[]}
 */
export function splitEditorCommand(commandLine) {
  /** @type {string[]} */
  const parts = [];
  let current = "";
  let quote = /** @type {"'" | '"' | null} */ (null);
  let hasToken = false;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i] ?? "";
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < commandLine.length) {
        i += 1;
        current += commandLine[i] ?? "";
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        parts.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote) {
    throw new ApiError(
      "USAGE_ERROR",
      "Unterminated quote in editor command",
      400,
    );
  }
  if (hasToken) parts.push(current);
  return parts;
}

/**
 * Default external editor launcher using `node:child_process`.
 * @param {string} editorCmd
 * @param {string} filePath
 * @returns {Promise<void>}
 */
function defaultOpenEditor(editorCmd, filePath) {
  const parts = splitEditorCommand(editorCmd);
  const bin = parts[0];
  if (!bin) {
    throw new ApiError("USAGE_ERROR", "Editor command cannot be empty", 400);
  }
  const args = [...parts.slice(1), filePath];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: "inherit" });
    child.on("error", (err) => {
      reject(
        new ApiError(
          "VALIDATION_ERROR",
          `Failed to launch editor "${bin}": ${err.message}`,
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else {
        reject(
          new ApiError(
            "VALIDATION_ERROR",
            `Editor "${bin}" exited with status ${code ?? "unknown"}`,
          ),
        );
      }
    });
  });
}

const COMMENT_STATUSES = new Set(["pending", "approved", "rejected", "spam"]);
const BACKUP_NAME_PATTERN =
  /^(?:blog-studio|mxr612)-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z\.json\.gz$/;
const BACKUP_COLLECTION_NAMES = [
  "posts",
  "comments",
  "friendLinks",
  "taxonomyTerms",
  "commentSpamRules",
];

/**
 * Verify a downloaded `.json.gz` backup archive buffer and return its metadata + counts.
 * @param {Buffer} buffer
 */
function verifyDownloadedBackupBuffer(buffer) {
  let jsonText;
  try {
    jsonText = gunzipSync(buffer).toString("utf8");
  } catch (error) {
    throw new ApiError(
      "SERVER_ERROR",
      `Downloaded backup is not valid gzip: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new ApiError(
      "SERVER_ERROR",
      `Downloaded backup is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.version !== 1 ||
    typeof parsed.app !== "string" ||
    !parsed.app.trim() ||
    !parsed.collections ||
    typeof parsed.collections !== "object"
  ) {
    throw new ApiError(
      "SERVER_ERROR",
      "Downloaded backup failed envelope verification",
      500,
    );
  }
  /** @type {Record<string, unknown[]>} */
  const canonical = {};
  /** @type {Record<string, number>} */
  const counts = {};
  for (const name of BACKUP_COLLECTION_NAMES) {
    const rows = parsed.collections[name];
    if (!Array.isArray(rows)) {
      throw new ApiError(
        "SERVER_ERROR",
        `Downloaded backup is missing collection "${name}"`,
        500,
      );
    }
    canonical[name] = rows;
    counts[name] = rows.length;
  }
  const expectedChecksum = sha256Hex(JSON.stringify(canonical));
  if (parsed.checksum !== expectedChecksum) {
    throw new ApiError(
      "SERVER_ERROR",
      "Downloaded backup failed SHA-256 checksum verification",
      500,
    );
  }
  return {
    createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
    trigger: typeof parsed.trigger === "string" ? parsed.trigger : null,
    checksum: expectedChecksum,
    counts,
  };
}

/**
 * Whether a published post carries a staged draft revision.
 * @param {PostRecord | null | undefined} post
 * @returns {boolean}
 */
function hasStagedDraft(post) {
  return Boolean(
    post &&
    isLivePostStatus(post.status) &&
    (/** @type {any} */ (post).hasDraft === true ||
      (post.draft &&
        typeof post.draft === "object" &&
        !Array.isArray(post.draft))),
  );
}

/**
 * Extract embedded citation frontmatter from `post.body` into `bibliography` /
 * `citationStyle` fields, falling back to legacy top-level citation fields.
 * @param {PostRecord} post
 * @returns {PostRecord}
 */
function unpackCitations(post) {
  const ext = extractCitationFrontmatter(post.body ?? "");
  const bibliography =
    ext.bibliography ??
    (typeof post.bibliography === "string" ? post.bibliography : undefined);
  const citationStyle = ext.citationStyle ?? post.citationStyle ?? undefined;
  return {
    ...post,
    body: ext.body,
    ...(bibliography !== undefined ? { bibliography } : {}),
    ...(citationStyle !== undefined ? { citationStyle } : {}),
  };
}

/**
 * Return the working post view with staged draft edits overlaid onto live fields.
 * @param {PostRecord} post
 * @returns {PostRecord}
 */
function overlayDraft(post) {
  const base = unpackCitations(post);
  if (!hasStagedDraft(post) || !post.draft) return base;
  const draftExt = extractCitationFrontmatter(post.draft.body ?? "");
  const bibliography =
    typeof post.draft.bibliography === "string"
      ? post.draft.bibliography
      : (draftExt.bibliography ?? "");
  const citationStyle =
    draftExt.citationStyle ?? post.draft.citationStyle ?? "apa";
  return {
    ...base,
    title: post.draft.title,
    summary:
      typeof post.draft.summary === "string"
        ? post.draft.summary
        : (base.summary ?? ""),
    body: draftExt.body,
    tags: [...(post.draft.tags ?? [])],
    publishedAt: post.draft.publishedAt ?? null,
    bibliography,
    citationStyle,
    updatedAt: post.draft.updatedAt || post.updatedAt,
  };
}

/**
 * Parse a comma-separated `--status` filter for posts (returns `null` for empty/`all`).
 * @param {string | undefined} raw
 * @returns {Set<PostStatus> | null}
 */
function parsePostStatusFilter(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "all") return null;
  /** @type {Set<PostStatus>} */
  const allowed = new Set();
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (!POST_STATUSES.includes(/** @type {PostStatus} */ (token))) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Invalid --status "${raw}"; expected ${POST_STATUSES.join(", ")} or all`,
        400,
      );
    }
    allowed.add(/** @type {PostStatus} */ (token));
  }
  if (allowed.size === 0) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid --status "${raw}"; expected ${POST_STATUSES.join(", ")} or all`,
      400,
    );
  }
  return allowed;
}

/**
 * Parse a `--status` filter for comments (`"all"` or comma-separated statuses).
 * @param {string | undefined} raw
 * @returns {string | undefined}
 */
function parseCommentStatusFilter(raw) {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed === "all") return "all";
  /** @type {string[]} */
  const statuses = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (!COMMENT_STATUSES.has(token)) {
      throw new ApiError(
        "USAGE_ERROR",
        `Invalid comment status "${token}" (expected all, pending, approved, rejected, or spam)`,
        400,
      );
    }
    if (!statuses.includes(token)) statuses.push(token);
  }
  if (statuses.length === 0) {
    throw new ApiError(
      "USAGE_ERROR",
      "Invalid comment status filter (expected all, pending, approved, rejected, or spam)",
      400,
    );
  }
  return statuses.join(",");
}

/**
 * Enrich a server post record with computed `hasDraft`, `translationStatus`, and `publicPath`.
 * @param {PostRecord} post
 */
function enrichPost(post) {
  const unpacked = unpackCitations(post);
  const hasDraft = hasStagedDraft(unpacked);
  const explicitHttpPublicPath =
    typeof unpacked.publicPath === "string" &&
    /^https?:\/\//i.test(unpacked.publicPath)
      ? unpacked.publicPath
      : "";
  return {
    ...unpacked,
    excludeFromRss: Boolean(unpacked.excludeFromRss),
    hasDraft,
    draftUpdatedAt: hasDraft ? (unpacked.draft?.updatedAt ?? null) : null,
    translationStatus: translationStatusOf(unpacked),
    publicPath:
      explicitHttpPublicPath ||
      (isLivePostStatus(unpacked.status) ? publicPostPath(unpacked) : ""),
  };
}

/**
 * Summarize a post for list outputs without huge Markdown bodies.
 * @param {PostRecord} post
 */
function summarizePostItem(post) {
  const hasDraft = hasStagedDraft(post);
  const explicitPublicPath =
    typeof post.publicPath === "string" &&
    (/^https?:\/\//i.test(post.publicPath) ||
      (isLivePostStatus(post.status) && post.publicPath.startsWith("/")))
      ? post.publicPath
      : "";
  const precomputedTranslationStatus =
    typeof /** @type {any} */ (post).translationStatus === "string" &&
    /** @type {any} */ (post).translationStatus
      ? /** @type {any} */ (post).translationStatus
      : "";
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary ?? "",
    status: post.status,
    excludeFromRss: Boolean(post.excludeFromRss),
    tags: post.tags ?? [],
    publishedAt: post.publishedAt ?? null,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    hasDraft,
    draftUpdatedAt: hasDraft
      ? (post.draft?.updatedAt ?? /** @type {any} */ (post).draftUpdatedAt ?? null)
      : null,
    sourceLocale: post.sourceLocale ?? null,
    translationStatus: precomputedTranslationStatus || translationStatusOf(post),
    publicPath:
      explicitPublicPath ||
      (isLivePostStatus(post.status) ? publicPostPath(post) : ""),
    ...(/** @type {any} */ (post).wechatMeta
      ? { wechatMeta: /** @type {any} */ (post).wechatMeta }
      : {}),
  };
}

/**
 * Format a human-readable detail view of a post record.
 * @param {ReturnType<typeof enrichPost>} enriched
 * @returns {string}
 */
function formatPostDetailText(enriched) {
  const meta = [
    `Title:       ${enriched.title || "(untitled)"}`,
    `ID:          ${enriched.id ?? "-"}`,
    `Slug:        ${enriched.slug ?? "-"}`,
    `Status:      ${enriched.status}`,
    ...(enriched.excludeFromRss ? ["RSS:         excluded"] : []),
    ...(enriched.hasDraft
      ? [
          `Draft:       staged changes (updated ${enriched.draftUpdatedAt ?? "-"})`,
        ]
      : []),
    `Tags:        ${(enriched.tags ?? []).join(", ") || "-"}`,
    `Published:   ${enriched.publishedAt ?? "-"}`,
    `Updated:     ${enriched.updatedAt ?? "-"}`,
    `Translation: ${enriched.sourceLocale || "pending"} -> ${enriched.translationStatus}`,
    `Path:        ${enriched.publicPath || "(unpublished)"}`,
    ...(enriched.summary ? [`Summary:     ${enriched.summary}`] : []),
  ].join("\n");
  return `${meta}\n---\n${enriched.body}\n`;
}

/**
 * Localize a post for `--locale zh|en` matching `server/repositories/posts.ts`.
 * @param {PostRecord} post
 * @param {string} locale
 * @returns {PostRecord}
 */
function applyLocale(post, locale) {
  if (locale !== "zh" && locale !== "en") {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid locale "${locale}"; expected "zh" or "en"`,
      400,
    );
  }
  const translation = post.translations?.[locale];
  if (!translation || translation.status !== "ready") return post;
  return {
    ...post,
    title: translation.title,
    summary: translation.summary,
    body: translation.body,
  };
}

/**
 * Read a positive/negative boolean flag pair (e.g. `save` / `no-save`).
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} positiveKey
 * @param {string} negativeKey
 * @param {boolean} defaultValue
 * @returns {boolean}
 */
function readToggleFlag(flags, positiveKey, negativeKey, defaultValue) {
  if (negativeKey in flags) return flags[negativeKey] !== true;
  if (positiveKey in flags) return Boolean(flags[positiveKey]);
  return defaultValue;
}

/**
 * Parse mutually exclusive `--exclude-from-rss` / `--no-exclude-from-rss` flags.
 * @param {Record<string, string | boolean | string[]>} flags
 * @returns {boolean | undefined}
 */
function readOptionalExcludeFromRssFlag(flags) {
  const pos = flags["exclude-from-rss"] === true;
  const neg = flags["no-exclude-from-rss"] === true;
  if (pos && neg) {
    throw new ApiError(
      "USAGE_ERROR",
      "Cannot combine --exclude-from-rss and --no-exclude-from-rss",
      400,
    );
  }
  if (pos) return true;
  if (neg) return false;
  return undefined;
}

/**
 * Combine `--tags` (comma-separated) and `--tag` (repeatable) flags.
 * @param {Record<string, string | boolean | string[]>} flags
 * @returns {string[] | undefined}
 */
function parseExplicitTagsFlag(flags) {
  const hasTags = typeof flags.tags === "string";
  const hasTag = Array.isArray(flags.tag);
  if (!hasTags && !hasTag) return undefined;
  /** @type {string[]} */
  const out = [];
  if (hasTags) {
    for (const part of String(flags.tags).split(",")) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  if (hasTag) {
    for (const entry of /** @type {string[]} */ (flags.tag)) {
      const trimmed = entry.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/**
 * Read a JSON file or stdin safely into a record.
 * @param {string} raw
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function parseJsonInput(raw, label) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid JSON from ${label}: ${detail}`,
      400,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `JSON from ${label} must be an object`,
      400,
    );
  }
  return /** @type {Record<string, unknown>} */ (parsed);
}

/**
 * Resolve a local image reference relative to `baseDir` (trying URL-decoded path as fallback).
 * @param {string} baseDir
 * @param {string} rawPath
 * @returns {Promise<string>}
 */
async function resolveLocalImagePath(baseDir, rawPath) {
  const direct = path.resolve(baseDir, rawPath);
  try {
    await stat(direct);
    return direct;
  } catch {
    try {
      const decoded = decodeURIComponent(rawPath);
      if (decoded !== rawPath) {
        const alt = path.resolve(baseDir, decoded);
        await stat(alt);
        return alt;
      }
    } catch {
      // Fall through to returning `direct` so caller reports the missing path.
    }
    return direct;
  }
}

/**
 * Scan a Markdown body for local image paths, validate them, and upload them unless `dryRun`.
 * @param {string} markdownBody
 * @param {string} baseDir
 * @param {ReturnType<typeof createPostsClient>} client
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {Promise<{ body: string, uploads: { rawPath: string, file: string, url: string }[] }>}
 */
async function processLocalImages(markdownBody, baseDir, client, opts = {}) {
  const refs = findLocalImages(markdownBody);
  if (refs.length === 0) return { body: markdownBody, uploads: [] };

  /** @type {Map<string, string>} */
  const urlByRawPath = new Map();
  /** @type {{ rawPath: string, file: string, url: string }[]} */
  const uploads = [];

  for (const ref of refs) {
    if (urlByRawPath.has(ref.rawPath)) continue;
    const absPath = await resolveLocalImagePath(baseDir, ref.rawPath);
    if (opts.dryRun) {
      let buf;
      try {
        buf = await readFile(absPath);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ApiError(
          "VALIDATION_ERROR",
          `Cannot read image "${ref.rawPath}" (${absPath}): ${detail}`,
          400,
        );
      }
      if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Image "${ref.rawPath}" size (${buf.length} bytes) must be 1..${MAX_IMAGE_BYTES} bytes`,
          413,
        );
      }
      if (!detectImageMime(buf)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Unsupported image format for "${ref.rawPath}"`,
          415,
        );
      }
      const placeholder = `<pending-upload:${path.basename(absPath)}>`;
      urlByRawPath.set(ref.rawPath, placeholder);
      uploads.push({ rawPath: ref.rawPath, file: absPath, url: placeholder });
    } else {
      const { url } = await client.uploadImage(absPath);
      urlByRawPath.set(ref.rawPath, url);
      uploads.push({ rawPath: ref.rawPath, file: absPath, url });
    }
  }

  const { body } = rewriteMarkdownImages(markdownBody, urlByRawPath);
  return { body, uploads };
}

/**
 * Check whether `targetPath` is strictly inside `baseDir`.
 * @param {string} baseDir
 * @param {string} targetPath
 * @returns {boolean}
 */
function isPathInsideDir(baseDir, targetPath) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Derive a filesystem-safe filename stem from a post's slug or title.
 * @param {PostRecord} post
 * @returns {string}
 */
function sanitizePullSlugBase(post) {
  return (
    (post.slug || postTitleSlug(post.title || "post"))
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "post"
  );
}

/**
 * Build a safe file name for `pull`.
 * @param {PostRecord} post
 * @param {Set<string>} usedNames
 * @returns {string}
 */
function pickPullFilename(post, usedNames) {
  const baseSlug = sanitizePullSlugBase(post);
  let candidate = `${baseSlug}.md`;
  if (usedNames.has(candidate) && post.id) {
    candidate = `${baseSlug}-${post.id.slice(-6)}.md`;
  }
  let counter = 2;
  while (usedNames.has(candidate)) {
    candidate = `${baseSlug}-${counter}.md`;
    counter += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * Load canonical local file paths from Studio's `post-links.json` for a site.
 * @param {{ postLinksPath: string, siteBaseUrl: string, dir: string, allowOutsideDir: boolean }} params
 * @returns {Promise<Map<string, string>>}
 */
async function loadLinkedPostPathsForSite({
  postLinksPath,
  siteBaseUrl,
  dir,
  allowOutsideDir,
}) {
  /** @type {Map<string, string>} */
  const map = new Map();
  if (!postLinksPath) return map;
  let raw;
  try {
    raw = await readFile(postLinksPath, "utf8");
  } catch {
    return map;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return map;
  }
  const targetSite = normalizeBaseUrl(siteBaseUrl);
  for (const rec of Object.values(parsed?.records ?? {})) {
    if (!rec || typeof rec !== "object") continue;
    const localFilePath =
      typeof rec.localFilePath === "string" ? rec.localFilePath.trim() : "";
    if (!localFilePath) continue;
    for (const [rawSite, binding] of Object.entries(rec.bindings ?? {})) {
      let normalizedSite;
      try {
        normalizedSite = normalizeBaseUrl(rawSite);
      } catch {
        continue;
      }
      if (
        normalizedSite === targetSite &&
        typeof binding?.postId === "string" &&
        binding.postId.trim()
      ) {
        const resolved = path.resolve(localFilePath);
        if (allowOutsideDir || isPathInsideDir(dir, resolved)) {
          map.set(binding.postId.trim(), resolved);
        }
      }
    }
  }
  return map;
}

/**
 * Compare normalized editable fields of a local post document against a remote working post.
 * @param {Record<string, any>} local
 * @param {Record<string, any>} post
 * @returns {boolean}
 */
function localContentMatchesPost(local, post) {
  if (!local || !post) return false;
  const localTags = Array.isArray(local.tags)
    ? local.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const postTags = Array.isArray(post.tags)
    ? post.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  return (
    String(local.title ?? "").trim() === String(post.title ?? "").trim() &&
    String(local.summary ?? "").trim() === String(post.summary ?? "").trim() &&
    (local.status ?? "draft") === (post.status ?? "draft") &&
    normalizeBodyForCompare(local.body ?? "") ===
      normalizeBodyForCompare(post.body ?? "") &&
    normalizeBodyForCompare(local.bibliography ?? "") ===
      normalizeBodyForCompare(post.bibliography ?? "") &&
    normalizeCitationStyle(local.citationStyle) ===
      normalizeCitationStyle(post.citationStyle) &&
    JSON.stringify(localTags) === JSON.stringify(postTags)
  );
}

/**
 * Read a Markdown post file and its optional sidecar `.bib` file.
 * @param {string} mdPath
 * @returns {Promise<ReturnType<typeof extractPostFromMarkdown> & { bibliography: string }>}
 */
async function readSidecarPostFile(mdPath) {
  const raw = await readFile(mdPath, "utf8");
  const extracted = extractPostFromMarkdown(raw);
  const bibPath = sidecarBibPathForMarkdown(mdPath);
  let bibliography = extracted.bibliography ?? "";
  try {
    bibliography = (await readFile(bibPath, "utf8")).replace(/\r\n?/g, "\n");
  } catch {
    // Sidecar .bib optional; legacy inline bibliography remains supported.
  }
  return {
    ...extracted,
    bibliography,
  };
}

/**
 * Write a Markdown post file (with optional `syncedHash`) and manage its sidecar `.bib` file.
 * @param {string} mdPath
 * @param {PostRecord} post
 * @param {{ markSynced?: boolean }} [options]
 * @returns {Promise<string | undefined>}
 */
async function writeSidecarPostFile(mdPath, post, options = {}) {
  const unpacked = unpackCitations(post);
  const toWrite =
    options.markSynced !== false
      ? { ...unpacked, syncedHash: computePostSyncHash(unpacked) }
      : unpacked;
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(mdPath, formatPostMarkdown(toWrite), "utf8");
  const bibPath = sidecarBibPathForMarkdown(mdPath);
  const bibText =
    typeof unpacked?.bibliography === "string"
      ? unpacked.bibliography.replace(/\r\n?/g, "\n").trim()
      : "";
  if (bibText) {
    await writeFile(bibPath, `${bibText}\n`, "utf8");
    return bibPath;
  }
  await unlink(bibPath).catch(() => {});
  return undefined;
}

/**
 * Update cached binding metadata in Studio's `post-links.json` when present.
 * @param {{
 *   postLinksPath: string,
 *   siteBaseUrl: string,
 *   postId: string,
 *   working: PostRecord,
 *   savedPost: PostRecord,
 * }} params
 * @returns {Promise<{ matched: boolean, bindingCount: number, localFilePath: string | null }>}
 */
async function updateLinkedBindingForSite({
  postLinksPath,
  siteBaseUrl,
  postId,
  working,
  savedPost,
}) {
  if (!postLinksPath || !postId) {
    return {
      matched: false,
      bindingCount: 0,
      nonWechatBindingCount: 0,
      localFilePath: null,
    };
  }
  let raw;
  try {
    raw = await readFile(postLinksPath, "utf8");
  } catch {
    return {
      matched: false,
      bindingCount: 0,
      nonWechatBindingCount: 0,
      localFilePath: null,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      matched: false,
      bindingCount: 0,
      nonWechatBindingCount: 0,
      localFilePath: null,
    };
  }
  if (!parsed || typeof parsed !== "object" || !parsed.records || typeof parsed.records !== "object") {
    return {
      matched: false,
      bindingCount: 0,
      nonWechatBindingCount: 0,
      localFilePath: null,
    };
  }
  const targetSite = normalizeBaseUrl(siteBaseUrl);
  for (const rec of Object.values(parsed.records)) {
    if (!rec || typeof rec !== "object" || !rec.bindings || typeof rec.bindings !== "object") {
      continue;
    }
    for (const [rawSite, binding] of Object.entries(rec.bindings)) {
      let normalizedSite;
      try {
        normalizedSite = normalizeBaseUrl(rawSite);
      } catch {
        continue;
      }
      if (normalizedSite !== targetSite) continue;
      if (String(binding?.postId ?? "").trim() !== postId) continue;

      const nowIso = new Date().toISOString();
      const nextPublicPath =
        savedPost.publicPath ??
        (isLivePostStatus(savedPost.status) ? publicPostPath(savedPost) : "");
      rec.bindings[rawSite] = {
        ...binding,
        postId,
        slug: savedPost.slug ?? binding.slug ?? "",
        status: savedPost.status ?? binding.status ?? "draft",
        ...(typeof savedPost.excludeFromRss === "boolean"
          ? { excludeFromRss: savedPost.excludeFromRss }
          : typeof binding.excludeFromRss === "boolean"
            ? { excludeFromRss: binding.excludeFromRss }
            : {}),
        publishedAt:
          savedPost.publishedAt !== undefined
            ? savedPost.publishedAt
            : (binding.publishedAt ?? null),
        publicPath: nextPublicPath,
        updatedAt: working.updatedAt || savedPost.updatedAt || binding.updatedAt,
        lastSyncedAt: nowIso,
      };
      rec.updatedAt = nowIso;
      await writeFile(
        postLinksPath,
        `${JSON.stringify(parsed, null, 2)}\n`,
        "utf8",
      );
      const localFilePath =
        typeof rec.localFilePath === "string" && rec.localFilePath.trim()
          ? path.resolve(rec.localFilePath.trim())
          : null;
      const nonWechatBindingCount = Object.keys(rec.bindings).filter(
        (u) => !isWechatSiteUrl(u),
      ).length;
      return {
        matched: true,
        bindingCount: Object.keys(rec.bindings).length,
        nonWechatBindingCount,
        localFilePath,
      };
    }
  }
  return {
    matched: false,
    bindingCount: 0,
    nonWechatBindingCount: 0,
    localFilePath: null,
  };
}

/**
 * Index existing `.md` files in a pull directory by frontmatter `id` and filename.
 * @param {string} dir
 * @returns {Promise<{ existingById: Map<string, Array<{ filePath: string, filename: string, mtimeMs: number }>>, existingFileIdByName: Map<string, string | null> }>}
 */
async function scanExistingPullDir(dir) {
  /** @type {Map<string, Array<{ filePath: string, filename: string, mtimeMs: number }>>} */
  const existingById = new Map();
  /** @type {Map<string, string | null>} */
  const existingFileIdByName = new Map();
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error)?.code === "ENOENT") {
      return { existingById, existingFileIdByName };
    }
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const fullPath = path.join(dir, entry.name);
    let extractedId = null;
    let mtimeMs = 0;
    try {
      const [raw, st] = await Promise.all([
        readFile(fullPath, "utf8"),
        stat(fullPath),
      ]);
      mtimeMs = st.mtimeMs;
      const parsed = extractPostFromMarkdown(raw);
      if (typeof parsed?.id === "string" && parsed.id.trim()) {
        extractedId = parsed.id.trim();
      }
    } catch {
      extractedId = null;
    }
    existingFileIdByName.set(entry.name, extractedId);
    if (extractedId) {
      const list = existingById.get(extractedId) ?? [];
      list.push({ filePath: fullPath, filename: entry.name, mtimeMs });
      existingById.set(extractedId, list);
    }
  }
  return { existingById, existingFileIdByName };
}

/**
 * Choose the preferred existing local file when multiple files share a `postId`.
 * @param {Array<{ filePath: string, filename: string, mtimeMs: number }>} candidates
 * @param {string} expectedSlugFilename
 * @returns {{ filePath: string, filename: string, mtimeMs: number }}
 */
function pickExistingMatchById(candidates, expectedSlugFilename) {
  const sorted = [...candidates].sort((a, b) => {
    const aSlug = a.filename === expectedSlugFilename ? 1 : 0;
    const bSlug = b.filename === expectedSlugFilename ? 1 : 0;
    if (bSlug !== aSlug) return bSlug - aSlug;
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.filename.localeCompare(b.filename);
  });
  return sorted[0];
}

/**
 * Format a compact table for `list`.
 * @param {ReturnType<typeof summarizePostItem>[]} items
 * @returns {string}
 */
function formatListTable(items) {
  if (items.length === 0) return "No posts found.\n";
  const lines = items.map((item) => {
    const date = (item.publishedAt ?? item.updatedAt ?? "").slice(0, 10);
    const tags = item.tags.length ? `[${item.tags.join(", ")}]` : "";
    const draftBadge = item.hasDraft ? " [has-draft]" : "";
    const noRssBadge =
      item.excludeFromRss && item.status === "published" ? " [no-rss]" : "";
    return `${item.id ?? "-"}  ${item.status.padEnd(9)}  ${date.padEnd(10)}  ${item.slug}  —  ${item.title || "(untitled)"}${draftBadge}${noRssBadge}${tags ? `  ${tags}` : ""}`;
  });
  return `${lines.join("\n")}\n`;
}

/**
 * Read optional `--stdin-json` and `--json-file` objects into a single object.
 * @param {Record<string, string | boolean | string[]>} flags
 * @param {string} cwd
 * @param {() => Promise<string>} readStdin
 * @returns {Promise<Record<string, unknown>>}
 */
async function readJsonPayloadFlags(flags, cwd, readStdin) {
  /** @type {Record<string, unknown>} */
  const data = {};
  if (flags["stdin-json"]) {
    Object.assign(data, parseJsonInput(await readStdin(), "stdin"));
  }
  if (typeof flags["json-file"] === "string") {
    const jsonPath = path.resolve(cwd, flags["json-file"]);
    const rawJson = await readFile(jsonPath, "utf8");
    Object.assign(data, parseJsonInput(rawJson, jsonPath));
  }
  return data;
}

/**
 * Check whether a filesystem path exists.
 * @param {string} targetPath
 * @returns {Promise<boolean>}
 */
async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Launch Desktop Studio from a bundled macOS `.app` or local Electron workspace.
 * @param {{ assetsRoot: string, homeDir: string, platform?: string }} params
 * @returns {Promise<{ target: string, mode: string }>}
 */
async function defaultLaunchStudio({
  assetsRoot,
  homeDir,
  platform = process.platform,
}) {
  /** @type {string[]} */
  const candidates = [];
  if (
    path.basename(assetsRoot) === "Resources" &&
    path.basename(path.dirname(assetsRoot)) === "Contents" &&
    path.dirname(path.dirname(assetsRoot)).endsWith(".app")
  ) {
    candidates.push(path.dirname(path.dirname(assetsRoot)));
  }
  candidates.push(
    `/Applications/${PRODUCT_NAME}.app`,
    path.join(homeDir, "Applications", `${PRODUCT_NAME}.app`),
    path.join(assetsRoot, "release", "mac-arm64", `${PRODUCT_NAME}.app`),
    path.join(assetsRoot, "release", "mac", `${PRODUCT_NAME}.app`),
    "/Applications/mxr612.app",
    path.join(homeDir, "Applications", "mxr612.app"),
    path.join(assetsRoot, "release", "mac-arm64", "mxr612.app"),
    path.join(assetsRoot, "release", "mac", "mxr612.app"),
  );

  if (platform === "darwin") {
    for (const appPath of candidates) {
      if (await pathExists(appPath)) {
        const child = spawn("open", ["-a", appPath], {
          detached: true,
          stdio: "ignore",
        });
        child.on("error", () => {});
        child.unref();
        return { target: appPath, mode: "app" };
      }
    }
  }

  const electronBin = path.join(assetsRoot, "node_modules", ".bin", "electron");
  const mainEntry = path.join(assetsRoot, "electron", "main.mjs");
  const distIndex = path.join(assetsRoot, "dist", "renderer", "index.html");
  if ((await pathExists(electronBin)) && (await pathExists(mainEntry))) {
    if (await pathExists(distIndex)) {
      const child = spawn(electronBin, [assetsRoot], {
        cwd: assetsRoot,
        detached: true,
        stdio: "ignore",
      });
      child.on("error", () => {});
      child.unref();
      return { target: assetsRoot, mode: "electron" };
    }
    const child = spawn("pnpm", ["--dir", assetsRoot, "start"], {
      cwd: assetsRoot,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
    return { target: assetsRoot, mode: "pnpm-start" };
  }

  throw new ApiError(
    "NOT_FOUND",
    `${PRODUCT_NAME} desktop app not found. Build or install the desktop app first.`,
    404,
  );
}

/**
 * Run the Blog Studio CLI with injectable I/O for full unit and integration testing.
 * @param {string[]} argv
 * @param {{
 *   stdout?: (chunk: string) => void,
 *   stderr?: (chunk: string) => void,
 *   readStdin?: () => Promise<string>,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   cwd?: string,
 *   homeDir?: string,
 *   assetsRoot?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   openEditor?: (editorCmd: string, filePath: string) => Promise<void>,
 *   launchStudio?: (params: { assetsRoot: string, homeDir: string }) => Promise<{ target: string, mode: string }>,
 *   prompt?: (question: string) => Promise<string>,
 *   isTTY?: boolean,
 * }} [io]
 * @returns {Promise<number>}
 */
export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? ((chunk) => process.stdout.write(chunk));
  const stderr = io.stderr ?? ((chunk) => process.stderr.write(chunk));
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const homeDir = io.homeDir ?? os.homedir();
  const assetsRoot = io.assetsRoot ?? defaultAssetsRoot();
  const fetchImpl = io.fetchImpl ?? globalThis.fetch;
  const openEditor = io.openEditor ?? defaultOpenEditor;
  const launchStudio = io.launchStudio ?? defaultLaunchStudio;
  const isTTY = io.isTTY ?? Boolean(process.stdin.isTTY);

  const readStdin =
    io.readStdin ??
    (async () => {
      const chunks = /** @type {Buffer[]} */ ([]);
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString("utf8");
    });

  const prompt =
    io.prompt ??
    (async (question) => {
      const rl = createInterface({
        input: process.stdin,
        output: process.stderr,
      });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    });

  const wantsJsonHint = argv.includes("--json");

  const emitJson = (/** @type {unknown} */ data) => {
    stdout(`${JSON.stringify(data, null, 2)}\n`);
  };

  try {
    const parsed = parseCliArgs(argv);
    const { command, positionals, flags } = parsed;
    const jsonMode = Boolean(flags.json);
    const dryRun = Boolean(flags["dry-run"]);

    if (!flags.help && (Boolean(flags.version) || command === "version")) {
      const versionInfo = await readBundleVersionInfo(assetsRoot);
      const installMode = detectInstallMode(assetsRoot, { homeDir, env });
      if (jsonMode) {
        emitJson({
          ok: true,
          name: CLI_NAME,
          ...versionInfo,
          installMode,
          assetsRoot: path.resolve(assetsRoot),
        });
      } else {
        stdout(
          `${CLI_NAME} ${versionInfo.version} (protocol v${versionInfo.protocolVersion}, ${installMode})\n`,
        );
      }
      return 0;
    }

    if (!command || command === "help" || Boolean(flags.help)) {
      if (jsonMode) {
        emitJson({
          ok: true,
          help: HELP_TEXT,
          commands: Object.keys(CLI_SCHEMA.commands),
        });
      } else {
        stdout(HELP_TEXT);
      }
      return 0;
    }

    if (command === "schema") {
      emitJson(CLI_SCHEMA);
      return 0;
    }

    const PASSTHROUGH_ERROR_CODES = new Set([
      "NOT_FOUND",
      "AMBIGUOUS_REF",
      "CONFLICT",
      "USAGE_ERROR",
      "VALIDATION_ERROR",
      "AUTH_REQUIRED",
      "UNAUTHORIZED",
    ]);

    const toApiError = (
      /** @type {unknown} */ error,
      /** @type {import("./client.mjs").ApiErrorCode} */ fallbackCode = "VALIDATION_ERROR",
    ) => {
      if (error instanceof ApiError) return error;
      const msg = error instanceof Error ? error.message : String(error);
      if (error && typeof error === "object" && "code" in error) {
        const code = String(error.code);
        if (PASSTHROUGH_ERROR_CODES.has(code)) {
          const status =
            "status" in error && typeof error.status === "number"
              ? error.status
              : code === "NOT_FOUND"
                ? 404
                : code === "CONFLICT"
                  ? 409
                  : code === "AUTH_REQUIRED" || code === "UNAUTHORIZED"
                    ? 401
                    : 400;
          return new ApiError(
            /** @type {import("./client.mjs").ApiErrorCode} */ (code),
            msg,
            status,
          );
        }
      }
      return new ApiError(fallbackCode, msg, 400);
    };

    /**
     * @param {Partial<import("./config.mjs").ConnectionOptions>} [extra]
     * @returns {import("./config.mjs").ConnectionOptions}
     */
    const connOptions = (extra = {}) => {
      const hasWechatFlag =
        typeof flags["app-id"] === "string" ||
        typeof flags["app-secret"] === "string" ||
        typeof flags["proxy-url"] === "string";
      return {
        site: typeof flags.site === "string" ? flags.site : undefined,
        url: typeof flags.url === "string" ? flags.url : undefined,
        token: typeof flags.token === "string" ? flags.token : undefined,
        username: typeof flags.username === "string" ? flags.username : undefined,
        password: typeof flags.password === "string" ? flags.password : undefined,
        config: typeof flags.config === "string" ? flags.config : undefined,
        ...(hasWechatFlag
          ? {
              wechat: {
                authMode: "openapi",
                ...(typeof flags["app-id"] === "string"
                  ? { appId: flags["app-id"].trim() }
                  : {}),
                ...(typeof flags["app-secret"] === "string"
                  ? { appSecret: flags["app-secret"].trim() }
                  : {}),
                ...(typeof flags["proxy-url"] === "string"
                  ? { proxyUrl: flags["proxy-url"].trim() }
                  : {}),
              },
            }
          : {}),
        ...extra,
      };
    };

    const loadConnection = async (
      /** @type {Partial<import("./config.mjs").ConnectionOptions>} */ extra = {},
    ) => {
      try {
        return await resolveConnection({
          options: connOptions(extra),
          env,
          cwd,
        });
      } catch (error) {
        throw toApiError(error, "VALIDATION_ERROR");
      }
    };

    const resolveCliConfigPath = () =>
      typeof flags.config === "string"
        ? path.resolve(cwd, flags.config)
        : defaultConfigPath(env);

    const resolveCliPostDir = async (
      /** @type {Awaited<ReturnType<typeof loadConnection>>} */ conn,
    ) => {
      if (typeof flags.dir === "string" && flags.dir.trim()) {
        return path.resolve(cwd, flags.dir.trim());
      }
      if (env.POST_CLI_WORKSPACE?.trim()) {
        return path.resolve(cwd, env.POST_CLI_WORKSPACE.trim());
      }
      return resolveAccountWorkspaceDir({
        baseUrl: conn.baseUrl,
        username: conn.username,
        options: {
          config: typeof flags.config === "string" ? flags.config : undefined,
        },
        env,
        cwd,
      });
    };

    const makeClient = (
      /** @type {Awaited<ReturnType<typeof loadConnection>>} */ conn,
    ) => {
      const persistToken = async (
        /** @type {string} */ nextToken,
        /** @type {string} */ nextUser,
      ) => {
        if (conn.authSource !== "config") return;
        const fresh = await readConfig(conn.configPath);
        if (!Object.hasOwn(fresh.sites, conn.baseUrl)) return;
        const upserted = upsertSiteConfig(fresh, conn.baseUrl, {
          token: nextToken,
          username: nextUser || conn.username,
          updatedAt: new Date().toISOString(),
        });
        await writeConfig(conn.configPath, upserted.config);
      };

      const persistCookie = async (
        /** @type {string} */ nextCookie,
        /** @type {"login" | "refresh"} */ reason,
      ) => {
        if (conn.authSource !== "config") return;
        const fresh = await readConfig(conn.configPath);
        const updated = applySiteCookieUpdate(fresh, conn.baseUrl, nextCookie, {
          reason,
          username: conn.username,
        });
        if (updated.changed) {
          await writeConfig(conn.configPath, updated.config);
        }
      };

      if (conn.provider === "wechat") {
        if (conn.wechat?.authMode === "openapi") {
          return createWechatOpenApiClient({
            baseUrl: conn.baseUrl,
            ...conn.wechat,
            fetchImpl,
          });
        }
        if (conn.wechat?.authMode === "web") {
          return createWechatWebClient({
            baseUrl: conn.baseUrl,
            ...conn.wechat,
            fetchImpl,
          });
        }
        throw new ApiError(
          "AUTH_REQUIRED",
          "微信公众号未登录，请运行 login --provider wechat 或在 Desktop Studio 扫码登录",
          401,
        );
      }
      return createPostsClient({
        baseUrl: conn.baseUrl,
        token: conn.token,
        cookie: conn.cookie,
        username: conn.username,
        password: conn.password,
        fetchImpl,
        onTokenUpdate: (nextToken, nextUser) => persistToken(nextToken, nextUser),
        onCookieUpdate: (nextCookie) => persistCookie(nextCookie, "login"),
        onCookieRefresh: (nextCookie) => persistCookie(nextCookie, "refresh"),
      });
    };

    const featuresEqual = (
      /** @type {Record<string, unknown> | null | undefined} */ a,
      /** @type {Record<string, unknown> | null | undefined} */ b,
    ) =>
      (a ?? null) === (b ?? null) ||
      Boolean(
        a &&
        b &&
        SITE_FEATURE_KEYS.every(
          (key) => (a[key] ?? undefined) === (b[key] ?? undefined),
        ),
      );

    const persistDetectedFeaturesIfChanged = async (
      /** @type {string} */ targetConfigPath,
      /** @type {string} */ baseUrl,
      /** @type {Partial<Record<"posts" | "comments" | "links", boolean>> | null | undefined} */ detectedFeatures,
    ) => {
      if (!detectedFeatures) return;
      const fresh = await readConfig(targetConfigPath);
      const existing = fresh.sites[baseUrl];
      if (!existing) return;
      if (featuresEqual(existing.detectedFeatures ?? null, detectedFeatures)) {
        return;
      }
      const updated = updateSiteFeatures(fresh, baseUrl, detectedFeatures, {
        mode: "detected",
      });
      await writeConfig(targetConfigPath, updated.config);
    };

    const formatEnabledFeatures = (
      /** @type {{ posts: boolean, comments: boolean, links: boolean }} */ feat,
    ) => {
      const enabled = SITE_FEATURE_KEYS.filter((k) => feat[k]);
      return enabled.length > 0 ? enabled.join(", ") : "none";
    };

    // ------------------------------------------------------------------
    // Auth & Multi-Site commands
    // ------------------------------------------------------------------
    const handleLogin = async (
      /** @type {string | undefined} */ positionalUrl,
    ) => {
      if (
        positionalUrl &&
        (typeof flags.url === "string" || typeof flags.site === "string")
      ) {
        throw new ApiError(
          "USAGE_ERROR",
          "Cannot combine positional <url> with --url or --site",
          400,
        );
      }

      const rawProvider =
        typeof flags.provider === "string"
          ? flags.provider.trim().toLowerCase()
          : "";
      if (rawProvider && rawProvider !== "blog-studio" && rawProvider !== "wechat") {
        throw new ApiError(
          "USAGE_ERROR",
          `Unknown --provider "${rawProvider}". Expected "blog-studio" or "wechat".`,
          400,
        );
      }
      const explicitTargetUrl =
        positionalUrl || (typeof flags.url === "string" ? flags.url.trim() : "");
      const isWechatLogin =
        rawProvider === "wechat" ||
        typeof flags["app-id"] === "string" ||
        isWechatSiteUrl(explicitTargetUrl);

      if (isWechatLogin) {
        const configPath = resolveCliConfigPath();
        const stored = await readConfig(configPath);
        const save = readToggleFlag(flags, "save", "no-save", true);
        const verify = readToggleFlag(flags, "verify", "no-verify", true);
        const hasAliasFlag = typeof flags.alias === "string";
        let appId =
          (typeof flags["app-id"] === "string" ? flags["app-id"].trim() : "") ||
          env.WECHAT_APP_ID?.trim() ||
          (isWechatSiteUrl(explicitTargetUrl)
            ? explicitTargetUrl.replace(/^wechat:\/\//i, "").replace(/\/+$/, "").trim()
            : "");
        if (!appId) {
          throw new ApiError(
            "VALIDATION_ERROR",
            "WeChat login requires --app-id <AppID> (or WECHAT_APP_ID)",
            400,
          );
        }
        const baseUrl = normalizeWechatSiteUrl(appId);
        /** @type {string | undefined} */
        let validatedAlias;
        if (hasAliasFlag) {
          try {
            validatedAlias = normalizeSiteAlias(flags.alias);
            if (validatedAlias) {
              assertUniqueAlias(stored.sites, validatedAlias, baseUrl);
            }
          } catch (error) {
            throw toApiError(error, "VALIDATION_ERROR");
          }
        }
        let appSecret =
          (typeof flags["app-secret"] === "string"
            ? flags["app-secret"].trim()
            : "") ||
          (flags["app-secret-stdin"] ? (await readStdin()).trim() : "") ||
          env.WECHAT_APP_SECRET?.trim() ||
          "";
        if (!appSecret && (io.prompt || isTTY)) {
          appSecret = (await prompt(`WeChat AppSecret for ${appId}: `)).trim();
        }
        if (!appSecret) {
          throw new ApiError(
            "AUTH_REQUIRED",
            "WeChat AppSecret is required (--app-secret, --app-secret-stdin, or WECHAT_APP_SECRET)",
            401,
          );
        }
        const proxyUrl =
          (typeof flags["proxy-url"] === "string"
            ? flags["proxy-url"].trim()
            : "") ||
          env.WECHAT_PROXY_URL?.trim() ||
          "";
        const defaultAuthor =
          typeof flags.author === "string" ? flags.author.trim() : "";
        const defaultTheme =
          typeof flags.theme === "string"
            ? normalizeWechatThemeId(flags.theme)
            : undefined;

        const client = createWechatOpenApiClient({
          baseUrl,
          appId,
          appSecret,
          proxyUrl,
          defaultAuthor,
          defaultTheme,
          fetchImpl,
        });
        let postCount = /** @type {number | null | undefined} */ (undefined);
        if (verify) {
          const verified = await client.verifyConnection();
          postCount = verified.postCount;
        }
        const wechatEntry = {
          authMode: /** @type {const} */ ("openapi"),
          appId,
          appSecret,
          accountId: appId,
          ...(proxyUrl ? { proxyUrl } : {}),
          ...(defaultAuthor ? { defaultAuthor } : {}),
          ...(defaultTheme ? { defaultTheme } : {}),
        };
        let savedAlias = validatedAlias ?? stored.sites[baseUrl]?.alias;
        if (save) {
          const upserted = upsertSiteConfig(
            stored,
            baseUrl,
            {
              provider: "wechat",
              wechat: wechatEntry,
              updatedAt: new Date().toISOString(),
              detectedFeatures: { ...WECHAT_SITE_FEATURES },
            },
            {
              alias: hasAliasFlag ? (validatedAlias ?? "") : undefined,
            },
          );
          await writeConfig(configPath, upserted.config);
          savedAlias = upserted.alias ?? undefined;
        }
        const publicWechat = sanitizeWechatPublicMeta(wechatEntry);
        const out = {
          ok: true,
          baseUrl,
          provider: "wechat",
          ...(savedAlias ? { alias: savedAlias } : {}),
          authType: "wechat-openapi",
          saved: save,
          verified: verify,
          features: { ...WECHAT_SITE_FEATURES },
          wechat: publicWechat,
          ...(postCount !== undefined ? { postCount } : {}),
        };
        if (jsonMode) emitJson(out);
        else {
          stdout(
            `Saved WeChat Official Account ${baseUrl}${savedAlias ? ` (${savedAlias})` : ""}${verify ? ` (verified${postCount !== null && postCount !== undefined ? `, ${postCount} drafts` : ""})` : ""}.\n`,
          );
        }
        return 0;
      }

      const conn = await loadConnection(
        positionalUrl ? { url: positionalUrl } : {},
      );
      const save = readToggleFlag(flags, "save", "no-save", true);
      const verify = readToggleFlag(flags, "verify", "no-verify", true);
      const hasAliasFlag = typeof flags.alias === "string";
      /** @type {string | undefined} */
      let validatedAlias;
      if (hasAliasFlag) {
        try {
          validatedAlias = normalizeSiteAlias(flags.alias);
          if (validatedAlias) {
            assertUniqueAlias(conn.stored.sites, validatedAlias, conn.baseUrl);
          }
        } catch (error) {
          throw toApiError(error, "VALIDATION_ERROR");
        }
      }
      const flagToken =
        typeof flags.token === "string" ? flags.token.trim() : "";

      if (flagToken) {
        const client = createPostsClient({
          baseUrl: conn.baseUrl,
          token: flagToken,
          fetchImpl,
        });
        let postCount = /** @type {number | null | undefined} */ (undefined);
        let detectedFeatures =
          /** @type {Partial<Record<"posts" | "comments" | "links", boolean>> | null} */ (
            null
          );
        let effectiveFeatures = conn.siteFeatures;
        if (verify) {
          const verified = await verifyAdminConnection(client, {
            featureOverrides: conn.siteFeatureOverrides,
          });
          postCount = verified.postCount;
          detectedFeatures = verified.detectedFeatures;
          effectiveFeatures = verified.features;
        }
        let savedAlias = validatedAlias ?? conn.siteAlias;
        if (save) {
          const next = await readConfig(conn.configPath);
          let upserted;
          try {
            upserted = upsertSiteConfig(
              next,
              conn.baseUrl,
              {
                token: flagToken,
                updatedAt: new Date().toISOString(),
                ...(detectedFeatures ? { detectedFeatures } : {}),
              },
              {
                alias: hasAliasFlag ? (validatedAlias ?? "") : undefined,
              },
            );
          } catch (error) {
            throw toApiError(error, "VALIDATION_ERROR");
          }
          await writeConfig(conn.configPath, upserted.config);
          savedAlias = upserted.alias ?? undefined;
        }
        const out = {
          ok: true,
          baseUrl: conn.baseUrl,
          ...(savedAlias ? { alias: savedAlias } : {}),
          authType: "bearer",
          saved: save,
          verified: verify,
          features: effectiveFeatures,
          ...(postCount !== undefined ? { postCount } : {}),
        };
        if (jsonMode) emitJson(out);
        else {
          const verifySuffix = verify
            ? postCount !== null && postCount !== undefined
              ? ` (verified, ${postCount} posts)`
              : " (verified)"
            : "";
          stdout(
            `Saved Bearer token for ${conn.baseUrl}${savedAlias ? ` (${savedAlias})` : ""}${verifySuffix}.\n`,
          );
        }
        return 0;
      }

      const username =
        (typeof flags.username === "string" ? flags.username.trim() : "") ||
        env.POST_CLI_USERNAME?.trim() ||
        conn.username ||
        "admin";

      let password =
        typeof flags.password === "string" ? flags.password : undefined;
      if (password === undefined && flags["password-stdin"]) {
        password = (await readStdin()).replace(/\r?\n$/, "");
      }
      if (
        password === undefined &&
        (conn.authSource === "env" || conn.authSource === "dotenv")
      ) {
        password = conn.password;
      }
      if (password === undefined && (io.prompt || isTTY)) {
        password = await prompt(
          `Admin password for ${username}@${conn.baseUrl}: `,
        );
      }
      if (!password) {
        throw new ApiError(
          "AUTH_REQUIRED",
          "Admin password is required (pass --password, --password-stdin, or POST_CLI_PASSWORD)",
          401,
        );
      }

      const client = createPostsClient({ baseUrl: conn.baseUrl, fetchImpl });
      const loginResult = await client.login(username, password);
      const authType = loginResult.token ? "bearer" : "cookie";
      let detectedFeatures =
        /** @type {Partial<Record<"posts" | "comments" | "links", boolean>> | null} */ (
          null
        );
      if (verify) {
        try {
          const manifest = await client.getCliManifest();
          detectedFeatures = extractManifestFeatures(manifest) ?? null;
        } catch {
          // Older servers without /api/admin/cli/manifest keep default features
        }
      }
      let savedAlias = validatedAlias ?? conn.siteAlias;
      if (save) {
        const next = await readConfig(conn.configPath);
        let upserted;
        try {
          upserted = upsertSiteConfig(
            next,
            conn.baseUrl,
            {
              ...(loginResult.token
                ? { token: loginResult.token }
                : { cookie: loginResult.cookie }),
              username,
              updatedAt: new Date().toISOString(),
              ...(detectedFeatures ? { detectedFeatures } : {}),
            },
            {
              alias: hasAliasFlag ? (validatedAlias ?? "") : undefined,
            },
          );
        } catch (error) {
          throw toApiError(error, "VALIDATION_ERROR");
        }
        await writeConfig(conn.configPath, upserted.config);
        savedAlias = upserted.alias ?? undefined;
      }
      const out = {
        ok: true,
        baseUrl: conn.baseUrl,
        ...(savedAlias ? { alias: savedAlias } : {}),
        authType,
        username,
        saved: save,
        features: resolveEffectiveSiteFeatures(
          detectedFeatures ?? conn.detectedSiteFeatures,
          conn.siteFeatureOverrides,
        ),
      };
      if (jsonMode) emitJson(out);
      else {
        stdout(
          `Signed in to ${conn.baseUrl}${savedAlias ? ` (${savedAlias})` : ""} as ${username}.\n`,
        );
      }
      return 0;
    };

    if (command === "login") {
      return await handleLogin(positionals[0]);
    }

    if (command === "logout") {
      const clearAll = Boolean(flags.all);
      const targetPos = !clearAll ? positionals[0] : undefined;
      if (
        targetPos &&
        (typeof flags.site === "string" || typeof flags.url === "string")
      ) {
        throw new ApiError(
          "USAGE_ERROR",
          "Cannot combine positional <site> with --site or --url",
          400,
        );
      }
      if (clearAll) {
        const configPath = resolveCliConfigPath();
        const stored = await readConfig(configPath);
        const siteEntries = Object.entries(stored.sites ?? {});
        for (const [siteUrl, creds] of siteEntries) {
          if (creds?.cookie) {
            await createPostsClient({
              baseUrl: siteUrl,
              cookie: creds.cookie,
              fetchImpl,
            })
              .logout()
              .catch(() => {});
          }
        }
        await writeConfig(configPath, { sites: {} });
        const out = {
          ok: true,
          clearedAll: true,
          removedCount: siteEntries.length,
        };
        if (jsonMode) emitJson(out);
        else stdout("Cleared all saved credentials.\n");
        return 0;
      }
      const conn = await loadConnection(targetPos ? { site: targetPos } : {});
      const client = makeClient(conn);
      if (conn.cookie) await client.logout();

      const next = await readConfig(conn.configPath);
      if (Object.hasOwn(next.sites, conn.baseUrl)) {
        const removed = removeSiteConfig(next, conn.baseUrl);
        await writeConfig(conn.configPath, removed.config);
      } else {
        await writeConfig(conn.configPath, {
          sites: { ...next.sites },
        });
      }

      const out = {
        ok: true,
        baseUrl: conn.baseUrl,
        ...(conn.siteAlias ? { alias: conn.siteAlias } : {}),
        clearedAll: false,
      };
      if (jsonMode) emitJson(out);
      else {
        stdout(
          `Signed out of ${conn.baseUrl}${conn.siteAlias ? ` (${conn.siteAlias})` : ""}.\n`,
        );
      }
      return 0;
    }

    if (command === "whoami" || command === "status") {
      const conn = await loadConnection();
      const client = makeClient(conn);
      const verified = await verifyAdminConnection(client, {
        featureOverrides: conn.siteFeatureOverrides,
      });
      if (conn.authSource === "config") {
        await persistDetectedFeaturesIfChanged(
          conn.configPath,
          conn.baseUrl,
          verified.detectedFeatures,
        );
      }
      const versionInfo = await readBundleVersionInfo(assetsRoot);
      const serverVersion = client.serverVersionInfo();
      const compatible = serverVersion
        ? compareSemver(versionInfo.version, serverVersion.minCliVersion) >= 0
        : true;
      const updateAvailable = serverVersion
        ? compareSemver(serverVersion.cliVersion, versionInfo.version) > 0
        : false;
      const out = {
        ok: true,
        baseUrl: conn.baseUrl,
        provider: conn.provider,
        ...(conn.siteAlias ? { siteAlias: conn.siteAlias } : {}),
        savedSiteCount: Object.keys(conn.stored.sites).length,
        authSource: conn.authSource,
        authType: client.authType(),
        ...(conn.username ? { username: conn.username } : {}),
        ...(conn.provider === "wechat"
          ? { wechat: sanitizeWechatPublicMeta(conn.wechat) }
          : {}),
        features: verified.features,
        ...(conn.siteFeatureOverrides
          ? { featureOverrides: conn.siteFeatureOverrides }
          : {}),
        postCount: verified.postCount,
        cliVersion: versionInfo.version,
        protocolVersion: versionInfo.protocolVersion,
        ...(serverVersion
          ? {
              serverVersion,
              compatible,
              updateAvailable,
            }
          : {}),
      };
      if (jsonMode) emitJson(out);
      else {
        stdout(
          `Site: ${conn.baseUrl}${conn.siteAlias ? ` (${conn.siteAlias})` : ""}\nAuth: ${out.authType} (via ${conn.authSource})${conn.username ? `\nUser: ${conn.username}` : ""}\nModules: ${formatEnabledFeatures(verified.features)}${verified.postCount !== null ? `\nPosts: ${verified.postCount}` : ""}\nCLI: v${versionInfo.version}${serverVersion ? ` (server v${serverVersion.cliVersion}${!compatible ? ", INCOMPATIBLE" : updateAvailable ? ", update available" : ", compatible"})` : ""}\n`,
        );
      }
      return 0;
    }

    if (command === "sites" || command === "site") {
      const rawSub = positionals[0] ?? "list";
      const subAliasMap = /** @type {Record<string, string>} */ ({
        ls: "list",
        rename: "alias",
        feature: "features",
        rm: "remove",
        delete: "remove",
      });
      const sub = subAliasMap[rawSub] ?? rawSub;
      if (
        ![
          "list",
          "current",
          "alias",
          "features",
          "remove",
          "add",
        ].includes(sub)
      ) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} sites <list|current|alias|features|remove|add>`,
          400,
        );
      }

      if (sub === "add") {
        return await handleLogin(positionals[1]);
      }

      const configPath = resolveCliConfigPath();

      if (sub === "current") {
        const conn = await loadConnection();
        const client = makeClient(conn);
        const workspaceDir = await resolveAccountWorkspaceDir({
          baseUrl: conn.baseUrl,
          username: conn.username,
          options: {
            config: typeof flags.config === "string" ? flags.config : undefined,
          },
          env,
          cwd,
        });
        const out = {
          ok: true,
          baseUrl: conn.baseUrl,
          provider: conn.provider,
          alias: conn.siteAlias ?? null,
          authSource: conn.authSource,
          authType: client.authType(),
          username: conn.username ?? null,
          ...(conn.provider === "wechat"
            ? { wechat: sanitizeWechatPublicMeta(conn.wechat) }
            : {}),
          features: conn.siteFeatures,
          featureOverrides: conn.siteFeatureOverrides ?? null,
          detectedFeatures: conn.detectedSiteFeatures ?? null,
          workspaceDir,
          configPath: conn.configPath,
        };
        if (jsonMode) emitJson(out);
        else {
          stdout(
            `Site:      ${out.baseUrl}${out.alias ? ` (${out.alias})` : ""}\nAuth:      ${out.authType} (via ${out.authSource})${out.username ? ` as ${out.username}` : ""}\nModules:   ${formatEnabledFeatures(out.features)}\nWorkspace: ${out.workspaceDir}\n`,
          );
        }
        return 0;
      }

      if (sub === "list") {
        const stored = await readConfig(configPath);
        const rawList = listSavedSites(stored);
        const hasExplicitTarget = Boolean(
          (typeof flags.site === "string" && flags.site.trim()) ||
            (typeof flags.url === "string" && flags.url.trim()) ||
            env.POST_CLI_SITE?.trim() ||
            env.POST_CLI_URL?.trim(),
        );
        const selectedUrl =
          hasExplicitTarget || rawList.length === 1
            ? (await loadConnection()).baseUrl
            : null;
        const verify = Boolean(flags.verify);
        const enrichedSites = await Promise.all(
          rawList.map(async (item) => {
            const workspaceDir = await resolveAccountWorkspaceDir({
              baseUrl: item.url,
              username: item.username,
              options: {
                config:
                  typeof flags.config === "string" ? flags.config : undefined,
              },
              env,
              cwd,
            });
            if (!verify) {
              return {
                ...item,
                workspaceDir,
              };
            }
            try {
              const siteConn = await resolveConnection({
                options: { url: item.url, config: configPath },
                env,
                cwd,
                allowEnvAuth: false,
              });
              const client = makeClient(siteConn);
              const verified = await verifyAdminConnection(client, {
                featureOverrides: item.featureOverrides,
              });
              await persistDetectedFeaturesIfChanged(
                configPath,
                item.url,
                verified.detectedFeatures,
              );
              return {
                ...item,
                features: verified.features,
                detectedFeatures:
                  verified.detectedFeatures ?? item.detectedFeatures,
                workspaceDir,
                reachable: true,
                authenticated: true,
                postCount: verified.postCount,
              };
            } catch (error) {
              const reachable = !(
                error instanceof ApiError && error.code === "NETWORK_ERROR"
              );
              const authenticated =
                reachable &&
                !(
                  error instanceof ApiError &&
                  (error.code === "AUTH_REQUIRED" ||
                    error.code === "UNAUTHORIZED")
                );
              return {
                ...item,
                workspaceDir,
                reachable,
                authenticated,
                postCount: null,
                error: error instanceof Error ? error.message : String(error),
              };
            }
          }),
        );
        const out = {
          ok: true,
          configPath,
          sites: enrichedSites,
        };
        if (jsonMode) emitJson(out);
        else if (enrichedSites.length === 0) {
          stdout(
            `No saved sites. Run "${CLI_NAME} login --url <url>" to add one.\n`,
          );
        } else {
          for (const item of enrichedSites) {
            const marker = selectedUrl && item.url === selectedUrl ? ">" : " ";
            const aliasCol = (item.alias ?? "-").padEnd(14);
            const providerCol = item.provider === "wechat" ? "[wechat] " : "";
            const authCol =
              (item.authType === "cookie" || item.authType === "bearer") &&
              item.username
                ? `${item.authType} (${item.username})`
                : item.authType;
            const modCol = SITE_FEATURE_KEYS.every((k) => item.features[k])
              ? ""
              : `  [${formatEnabledFeatures(item.features)}]`;
            const verifyCol =
              "reachable" in item
                ? item.reachable && item.authenticated
                  ? `  [ok${item.postCount !== null ? `: ${item.postCount} posts` : ""}]`
                  : `  [error: ${item.error ?? "failed"}]`
                : "";
            stdout(
              `${marker} ${aliasCol}  ${providerCol}${item.url}  ${authCol}${modCol}${verifyCol}\n`,
            );
          }
        }
        return 0;
      }

      if (sub === "alias") {
        const ref = positionals[1];
        const clear = Boolean(flags.clear);
        const rawAliasArg =
          positionals[2] ??
          (typeof flags.alias === "string" ? flags.alias : undefined);
        if (!ref || (!clear && rawAliasArg === undefined)) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} sites alias <ref> <new-alias> | ${CLI_NAME} sites alias <ref> --clear`,
            400,
          );
        }
        if (clear && rawAliasArg !== undefined) {
          throw new ApiError(
            "USAGE_ERROR",
            "Cannot pass both <new-alias> and --clear",
            400,
          );
        }
        if (!clear && !String(rawAliasArg).trim()) {
          throw new ApiError(
            "VALIDATION_ERROR",
            "Site alias cannot be empty (pass --clear to remove an alias)",
            400,
          );
        }
        const stored = await readConfig(configPath);
        let renamed;
        try {
          renamed = renameSiteAlias(stored, ref, clear ? "" : rawAliasArg);
        } catch (error) {
          throw toApiError(error, "VALIDATION_ERROR");
        }
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "sites-alias",
            baseUrl: renamed.url,
            alias: renamed.alias,
            previousAlias: renamed.previousAlias,
          };
          if (jsonMode) emitJson(preview);
          else {
            stdout(
              renamed.alias
                ? `[dry-run] Would set alias "${renamed.alias}" for ${renamed.url}.\n`
                : `[dry-run] Would clear alias for ${renamed.url}.\n`,
            );
          }
          return 0;
        }
        await writeConfig(configPath, renamed.config);
        const out = {
          ok: true,
          baseUrl: renamed.url,
          alias: renamed.alias,
          previousAlias: renamed.previousAlias,
        };
        if (jsonMode) emitJson(out);
        else {
          stdout(
            renamed.alias
              ? `Set alias "${renamed.alias}" for ${renamed.url}.\n`
              : `Cleared alias for ${renamed.url}.\n`,
          );
        }
        return 0;
      }

      if (sub === "features") {
        const refArg =
          positionals[1] ||
          (typeof flags.site === "string" ? flags.site : undefined) ||
          (typeof flags.url === "string" ? flags.url : undefined) ||
          (await loadConnection()).baseUrl;
        const hasReset = Boolean(flags.reset);
        const hasSet = flags.set !== undefined;
        const hasEnable = flags.enable !== undefined;
        const hasDisable = flags.disable !== undefined;
        if (hasReset && (hasSet || hasEnable || hasDisable)) {
          throw new ApiError(
            "USAGE_ERROR",
            "Cannot combine --reset with --enable, --disable, or --set",
            400,
          );
        }
        if (hasSet && (hasEnable || hasDisable)) {
          throw new ApiError(
            "USAGE_ERROR",
            "Cannot combine --set with --enable or --disable",
            400,
          );
        }

        const stored = await readConfig(configPath);
        if (!hasReset && !hasSet && !hasEnable && !hasDisable) {
          let resolved;
          try {
            resolved = resolveSiteRef(refArg, stored, { requireSaved: true });
          } catch (error) {
            throw toApiError(error, "NOT_FOUND");
          }
          const siteSummary = listSavedSites(stored).find(
            (item) => item.url === resolved.url,
          );
          const out = {
            ok: true,
            baseUrl: resolved.url,
            alias: resolved.creds?.alias ?? null,
            features: siteSummary?.features ?? {
              posts: true,
              comments: true,
              links: true,
            },
            featureOverrides: siteSummary?.featureOverrides ?? null,
            detectedFeatures: siteSummary?.detectedFeatures ?? null,
          };
          if (jsonMode) emitJson(out);
          else {
            const source = out.featureOverrides
              ? "local override"
              : out.detectedFeatures
                ? "server manifest"
                : "default";
            stdout(
              `Site: ${out.baseUrl}${out.alias ? ` (${out.alias})` : ""}\nModules: ${formatEnabledFeatures(out.features)} (${source})\n`,
            );
          }
          return 0;
        }

        /** @type {Partial<Record<"posts" | "comments" | "links", boolean>> | null} */
        let patch = null;
        if (!hasReset) {
          try {
            if (hasSet) {
              const rawSet = String(flags.set).trim();
              if (!rawSet) {
                throw new ApiError(
                  "VALIDATION_ERROR",
                  "Pass feature names or 'none' to --set",
                  400,
                );
              }
              const enabledSet = new Set(
                rawSet.toLowerCase() === "none"
                  ? []
                  : parseSiteFeatureList(rawSet),
              );
              patch = {
                posts: enabledSet.has("posts"),
                comments: enabledSet.has("comments"),
                links: enabledSet.has("links"),
              };
            } else {
              const enableList = hasEnable
                ? parseSiteFeatureList(String(flags.enable))
                : [];
              const disableList = hasDisable
                ? parseSiteFeatureList(String(flags.disable))
                : [];
              if (hasEnable && enableList.length === 0) {
                throw new ApiError(
                  "VALIDATION_ERROR",
                  "--enable requires at least one feature (posts, comments, links)",
                  400,
                );
              }
              if (hasDisable && disableList.length === 0) {
                throw new ApiError(
                  "VALIDATION_ERROR",
                  "--disable requires at least one feature (posts, comments, links)",
                  400,
                );
              }
              const overlap = enableList.find((k) => disableList.includes(k));
              if (overlap) {
                throw new ApiError(
                  "VALIDATION_ERROR",
                  `Cannot both enable and disable feature "${overlap}"`,
                  400,
                );
              }
              /** @type {Partial<Record<"posts" | "comments" | "links", boolean>>} */
              const obj = {};
              for (const k of enableList) obj[k] = true;
              for (const k of disableList) obj[k] = false;
              patch = obj;
            }
          } catch (error) {
            throw toApiError(error, "VALIDATION_ERROR");
          }
        }

        let updated;
        try {
          updated = updateSiteFeatures(stored, refArg, patch, {
            mode: "override",
          });
        } catch (error) {
          throw toApiError(error, "NOT_FOUND");
        }

        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "sites-features",
            baseUrl: updated.url,
            features: updated.features,
            featureOverrides: updated.featureOverrides,
            detectedFeatures: updated.detectedFeatures,
          };
          if (jsonMode) emitJson(preview);
          else {
            stdout(
              `[dry-run] Would set modules for ${updated.url}: ${formatEnabledFeatures(updated.features)}.\n`,
            );
          }
          return 0;
        }

        await writeConfig(configPath, updated.config);
        const out = {
          ok: true,
          baseUrl: updated.url,
          features: updated.features,
          featureOverrides: updated.featureOverrides,
          detectedFeatures: updated.detectedFeatures,
        };
        if (jsonMode) emitJson(out);
        else {
          stdout(
            hasReset
              ? `Reset module overrides for ${updated.url}; active modules: ${formatEnabledFeatures(updated.features)}.\n`
              : `Updated modules for ${updated.url}: ${formatEnabledFeatures(updated.features)}.\n`,
          );
        }
        return 0;
      }

      // sites remove <ref>
      const ref = positionals[1];
      if (!ref) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} sites remove <alias|url|host>`,
          400,
        );
      }
      const stored = await readConfig(configPath);
      let resolved;
      let removed;
      try {
        resolved = resolveSiteRef(ref, stored, { requireSaved: true });
        removed = removeSiteConfig(stored, ref);
      } catch (error) {
        throw toApiError(error, "NOT_FOUND");
      }
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "sites-remove",
          removedUrl: removed.removedUrl,
          removedAlias: removed.removedAlias,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would remove ${removed.removedUrl}${removed.removedAlias ? ` (${removed.removedAlias})` : ""}.\n`,
          );
        }
        return 0;
      }
      if (resolved.creds?.cookie) {
        await createPostsClient({
          baseUrl: resolved.url,
          cookie: resolved.creds.cookie,
          fetchImpl,
        }).logout();
      }
      await writeConfig(configPath, removed.config);
      const out = {
        ok: true,
        removedUrl: removed.removedUrl,
        removedAlias: removed.removedAlias,
      };
      if (jsonMode) emitJson(out);
      else {
        stdout(
          `Removed ${removed.removedUrl}${removed.removedAlias ? ` (${removed.removedAlias})` : ""}.\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // studio <status|current|patch|refresh|open>
    // ------------------------------------------------------------------
    if (command === "studio") {
      const sub = positionals[0];
      const bridgeFilePath =
        typeof flags["bridge-file"] === "string"
          ? path.resolve(cwd, flags["bridge-file"])
          : undefined;
      if (
        !sub ||
        !["status", "current", "patch", "refresh", "open"].includes(sub)
      ) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} studio <status|current|patch|refresh|open>`,
          400,
        );
      }

      const assertBridgeMatchesExplicitSite = async (mode = "default") => {
        if (typeof flags.site !== "string" && typeof flags.url !== "string") {
          return;
        }
        const targetConn = await loadConnection();
        const state = await callStudioBridge("/state", {
          bridgeFilePath,
          fetchImpl,
        });
        const normalizeSafe = (/** @type {unknown} */ rawUrl) => {
          if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
          try {
            return normalizeBaseUrl(rawUrl.trim());
          } catch {
            return rawUrl.trim();
          }
        };
        const normalizedBridgeUrl = normalizeSafe(
          state && typeof state === "object" && "baseUrl" in state
            ? state.baseUrl
            : "",
        );
        if (mode === "refresh") {
          const siteUrls = new Set();
          if (normalizedBridgeUrl) siteUrls.add(normalizedBridgeUrl);
          if (
            state &&
            typeof state === "object" &&
            "sites" in state &&
            Array.isArray(state.sites)
          ) {
            for (const entry of state.sites) {
              const u = normalizeSafe(
                entry && typeof entry === "object" && "url" in entry
                  ? entry.url
                  : "",
              );
              if (u) siteUrls.add(u);
            }
          }
          if (siteUrls.size > 0 && !siteUrls.has(targetConn.baseUrl)) {
            throw new ApiError(
              "CONFLICT",
              `Desktop Studio does not have ${targetConn.baseUrl} connected.`,
              409,
            );
          }
          return;
        }
        if (mode === "patch") {
          const activeDraft =
            state &&
            typeof state === "object" &&
            "activeDraft" in state &&
            state.activeDraft &&
            typeof state.activeDraft === "object"
              ? /** @type {Record<string, unknown>} */ (state.activeDraft)
              : null;
          if (activeDraft) {
            const draftSiteUrls = new Set();
            const addUrl = (/** @type {unknown} */ v) => {
              const u = normalizeSafe(v);
              if (u) draftSiteUrls.add(u);
            };
            addUrl(activeDraft.siteUrl);
            if (Array.isArray(activeDraft.targetSites)) {
              for (const s of activeDraft.targetSites) addUrl(s);
            }
            if (Array.isArray(activeDraft.siteBindings)) {
              for (const b of activeDraft.siteBindings) {
                if (b && typeof b === "object" && "siteUrl" in b) {
                  addUrl(b.siteUrl);
                }
              }
            }
            if (draftSiteUrls.size > 0) {
              if (!draftSiteUrls.has(targetConn.baseUrl)) {
                throw new ApiError(
                  "CONFLICT",
                  `Desktop Studio active draft belongs to ${[...draftSiteUrls].join(", ")}, not ${targetConn.baseUrl}.`,
                  409,
                );
              }
              return;
            }
          }
        }
        if (normalizedBridgeUrl && normalizedBridgeUrl !== targetConn.baseUrl) {
          throw new ApiError(
            "CONFLICT",
            `Desktop Studio is currently open on ${normalizedBridgeUrl}, not ${targetConn.baseUrl}.`,
            409,
          );
        }
      };

      if (sub === "open") {
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "studio-open",
          };
          if (jsonMode) emitJson(preview);
          else stdout("[dry-run] Would focus or launch Desktop Studio.\n");
          return 0;
        }
        const bridgeInfo = await readBridgeInfo(bridgeFilePath);
        let focusedLive = false;
        if (bridgeInfo) {
          try {
            await callStudioBridge("/focus", {
              method: "POST",
              bridgeFilePath,
              fetchImpl,
            });
            focusedLive = true;
          } catch (error) {
            const isOffline =
              error instanceof ApiError &&
              (error.code === "NETWORK_ERROR" ||
                error.message.includes("missing bridge file"));
            if (!isOffline) {
              throw error;
            }
          }
        }
        if (focusedLive) {
          if (jsonMode) {
            emitJson({
              ok: true,
              action: "focused",
              running: true,
            });
          } else {
            stdout("Focused running Desktop Studio.\n");
          }
          return 0;
        }
        const launched = await launchStudio({ assetsRoot, homeDir });
        if (jsonMode) {
          emitJson({
            ok: true,
            action: "launched",
            running: false,
            ...launched,
          });
        } else {
          stdout(`Launched Desktop Studio (${launched.target}).\n`);
        }
        return 0;
      }
      if (sub === "status" || sub === "current") {
        const state = await callStudioBridge("/state", {
          bridgeFilePath,
          fetchImpl,
        });
        if (jsonMode) emitJson(state);
        else {
          const stateObj =
            state && typeof state === "object"
              ? /** @type {Record<string, unknown>} */ (state)
              : null;
          const sitesList =
            stateObj && Array.isArray(stateObj.sites) ? stateObj.sites : [];
          const formattedSites = sitesList
            .map((entry) => {
              if (!entry || typeof entry !== "object") return "";
              const rec = /** @type {Record<string, unknown>} */ (entry);
              const u = typeof rec.url === "string" ? rec.url.trim() : "";
              const a = typeof rec.alias === "string" ? rec.alias.trim() : "";
              if (!u) return "";
              return a ? `${a} (${u})` : u;
            })
            .filter(Boolean);
          const siteUrl =
            stateObj && typeof stateObj.baseUrl === "string"
              ? stateObj.baseUrl
              : "";
          const siteAlias =
            stateObj && typeof stateObj.siteAlias === "string"
              ? stateObj.siteAlias
              : "";
          const siteLine =
            formattedSites.length > 0
              ? `Studio sites (${formattedSites.length}): ${formattedSites.join(", ")}\n`
              : siteUrl
                ? `Studio site: ${siteUrl}${siteAlias ? ` (${siteAlias})` : ""}\n`
                : "";
          const active = /** @type {Record<string, unknown> | null} */ (
            stateObj && "activeDraft" in stateObj ? stateObj.activeDraft : null
          );
          stdout(
            `${siteLine}${
              active
                ? `Studio active draft: ${String(active.title ?? "(untitled)")} [${String(active.status ?? "draft")}]\n`
                : "Studio running (no active draft open).\n"
            }`,
          );
        }
        return 0;
      }
      if (sub === "refresh") {
        if (dryRun) {
          const preview = { ok: true, dryRun: true, action: "studio-refresh" };
          if (jsonMode) emitJson(preview);
          else stdout("[dry-run] Would refresh Desktop Studio workspace.\n");
          return 0;
        }
        await assertBridgeMatchesExplicitSite("refresh");
        const res = await callStudioBridge("/refresh", {
          method: "POST",
          bridgeFilePath,
          fetchImpl,
        });
        if (jsonMode) emitJson(res);
        else stdout("Refreshed Desktop Studio.\n");
        return 0;
      }

      const patch = await readJsonPayloadFlags(flags, cwd, readStdin);
      if (typeof flags.title === "string") patch.title = flags.title;
      if (typeof flags.summary === "string") patch.summary = flags.summary;
      if (typeof flags.status === "string") patch.status = flags.status;
      const excludeFromRssFlag = readOptionalExcludeFromRssFlag(flags);
      if (excludeFromRssFlag !== undefined) {
        patch.excludeFromRss = excludeFromRssFlag;
      }
      const explicitTags = parseExplicitTagsFlag(flags);
      if (explicitTags !== undefined) patch.tags = explicitTags;
      if (typeof flags["body-file"] === "string") {
        patch.body =
          flags["body-file"] === "-"
            ? await readStdin()
            : await readFile(path.resolve(cwd, flags["body-file"]), "utf8");
      } else if (typeof flags.body === "string") {
        patch.body = flags.body;
      }
      if (flags.append) patch.mode = "append";
      if (typeof flags.target === "string") {
        if (
          typeof flags.replacement !== "string" &&
          typeof patch.replacement !== "string"
        ) {
          throw new ApiError(
            "USAGE_ERROR",
            '--target requires --replacement (pass --replacement "" to delete matched text)',
            400,
          );
        }
        patch.targetText = flags.target;
      }
      if (typeof flags.replacement === "string") {
        patch.replacement = flags.replacement;
      }
      if (typeof flags["context-before"] === "string") {
        patch.contextBefore = flags["context-before"];
      }
      if (typeof flags["context-after"] === "string") {
        patch.contextAfter = flags["context-after"];
      }
      if (typeof flags["bib-file"] === "string") {
        patch.bibliography =
          flags["bib-file"] === "-"
            ? await readStdin()
            : await readFile(path.resolve(cwd, flags["bib-file"]), "utf8");
      } else if (typeof flags.bib === "string") {
        patch.bibliography = flags.bib;
      }
      if (flags["bib-upsert"]) patch.bibliographyMode = "upsert";
      if (typeof flags["remove-bib-keys"] === "string") {
        patch.removeBibliographyKeys = String(flags["remove-bib-keys"])
          .split(",")
          .map((k) => k.trim().replace(/^@+/, ""))
          .filter(Boolean);
      }

      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "studio-patch",
          patch,
        };
        if (jsonMode) emitJson(preview);
        else stdout("[dry-run] Would patch active draft in Desktop Studio.\n");
        return 0;
      }

      await assertBridgeMatchesExplicitSite("patch");
      const res = await callStudioBridge("/draft/patch", {
        method: "POST",
        body: patch,
        bridgeFilePath,
        fetchImpl,
      });
      if (jsonMode) emitJson(res);
      else stdout("Patched active draft in Desktop Studio.\n");
      return 0;
    }

    // ------------------------------------------------------------------
    // skill <path|print|install>
    // ------------------------------------------------------------------
    if (command === "skill") {
      const sub = positionals[0];
      if (!sub || !["path", "print", "install"].includes(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} skill <path|print|install>`,
          400,
        );
      }
      const assets = resolveBundledAssets(assetsRoot);
      if (sub === "path") {
        if (jsonMode) {
          emitJson({
            ok: true,
            skillName: SKILL_NAME,
            path: assets.skillFile,
            dir: assets.skillDir,
          });
        } else {
          stdout(`${assets.skillFile}\n`);
        }
        return 0;
      }
      if (sub === "print") {
        const content = await readFile(assets.skillFile, "utf8");
        if (jsonMode) {
          emitJson({
            ok: true,
            skillName: SKILL_NAME,
            path: assets.skillFile,
            content,
          });
        } else {
          stdout(content.endsWith("\n") ? content : `${content}\n`);
        }
        return 0;
      }

      const customDirs =
        typeof flags.dir === "string"
          ? [path.resolve(cwd, flags.dir)]
          : undefined;
      if (dryRun) {
        const status = await getInstallStatus({ assetsRoot, homeDir, env });
        const previewDirs = customDirs
          ? customDirs.map((dir) => path.join(dir, status.skill.skillName))
          : status.skill.targets.map((target) => target.dir);
        if (jsonMode) {
          emitJson({
            ok: true,
            dryRun: true,
            action: "skill-install",
            skillName: status.skill.skillName,
            dirs: previewDirs,
          });
        } else {
          stdout(
            `[dry-run] Would install skill to: ${previewDirs.join(", ")}\n`,
          );
        }
        return 0;
      }

      const res = await installSkill({
        assetsRoot,
        dirs: customDirs,
        homeDir,
      });
      if (jsonMode) emitJson({ ok: true, ...res });
      else {
        stdout(
          `Installed ${res.skillName} skill to:\n${res.installedDirs.map((dir) => `  - ${dir}`).join("\n")}\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // cli <status|check|install|upgrade> / upgrade
    // ------------------------------------------------------------------
    const isTopLevelUpgrade = command === "upgrade";
    if (command === "cli" || isTopLevelUpgrade) {
      const sub = isTopLevelUpgrade ? "upgrade" : (positionals[0] ?? "status");
      if (!["status", "check", "install", "upgrade"].includes(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} cli <status|check|install|upgrade>`,
          400,
        );
      }
      const binDir =
        typeof flags["bin-dir"] === "string"
          ? path.resolve(cwd, flags["bin-dir"])
          : undefined;
      const installRoot =
        typeof flags["install-dir"] === "string"
          ? path.resolve(cwd, flags["install-dir"])
          : defaultManagedInstallRoot({ homeDir, env });

      if (sub === "status") {
        const status = await getInstallStatus({
          assetsRoot,
          binDir,
          homeDir,
          env,
          installRoot,
        });
        if (jsonMode) emitJson({ ok: true, ...status });
        else {
          stdout(
            `Version: v${status.version} (protocol v${status.protocolVersion}, mode: ${status.installMode})\n`,
          );
          stdout(`CLI target: ${status.cli.targetPath}\n`);
          stdout(
            `CLI installed: ${status.cli.installed ? (status.cli.pointsToBundled ? "yes (points to bundled binary)" : `yes (points to ${status.cli.linkTarget ?? "file"})`) : status.cli.broken ? "broken symlink" : "no"}\n`,
          );
          stdout(`Bin dir in PATH: ${status.cli.inPath ? "yes" : "no"}\n`);
          for (const target of status.skill.targets) {
            stdout(
              `Skill (${target.dir}): ${target.installed ? (target.upToDate ? "installed (up to date)" : "installed (outdated)") : "not installed"}\n`,
            );
          }
        }
        return 0;
      }

      if (sub === "check") {
        const offline = Boolean(flags.offline);
        const localStatus = await getInstallStatus({
          assetsRoot,
          binDir,
          homeDir,
          env,
          installRoot,
        });
        const localSummary = await computeLocalBundleSummary(assetsRoot);

        /** @type {Awaited<ReturnType<ReturnType<typeof makeClient>["getCliManifest"]>> | null} */
        let remote = null;
        let remoteSupported = false;
        /** @type {Awaited<ReturnType<typeof loadConnection>> | null} */
        let checkConn = null;

        if (!offline) {
          checkConn = await loadConnection();
          const client = makeClient(checkConn);
          try {
            remote = await client.getCliManifest();
            remoteSupported = true;
          } catch (error) {
            if (
              error instanceof ApiError &&
              (error.code === "NOT_FOUND" || error.status === 404)
            ) {
              remote = null;
              remoteSupported = false;
            } else {
              throw error;
            }
          }
        }

        const compatible = remote
          ? compareSemver(localStatus.version, remote.minCliVersion) >= 0
          : true;
        const localAhead = remote
          ? compareSemver(localStatus.version, remote.version) > 0
          : false;
        const updateAvailable = remote
          ? compareSemver(remote.version, localStatus.version) > 0 ||
            (remote.version === localStatus.version &&
              Boolean(localSummary.bundleSha256) &&
              Boolean(remote.bundleSha256) &&
              remote.bundleSha256 !== localSummary.bundleSha256)
          : false;
        const skillUpToDate = remote
          ? localStatus.skill.targets.length > 0 &&
            localStatus.skill.targets.every(
              (target) =>
                target.installed &&
                target.installedSha256 === remote.skillSha256,
            )
          : localStatus.skill.targets.length > 0 &&
            localStatus.skill.targets.every(
              (target) => target.installed && target.upToDate,
            );

        let recommendedAction = "none";
        if (!compatible || updateAvailable) {
          recommendedAction =
            localStatus.installMode === "repo" ? "git-pull" : "upgrade";
        } else if (!skillUpToDate) {
          recommendedAction = "install-skill";
        } else if (
          !localStatus.cli.pointsToBundled &&
          !localStatus.cli.isNewerThanBundled
        ) {
          recommendedAction = "install-cli";
        }

        const report = {
          ok: true,
          offline,
          remoteSupported,
          ...(checkConn ? { baseUrl: checkConn.baseUrl } : {}),
          ...(checkConn?.siteAlias ? { siteAlias: checkConn.siteAlias } : {}),
          localVersion: localStatus.version,
          remoteVersion: remote?.version ?? null,
          minCliVersion: remote?.minCliVersion ?? localStatus.minCliVersion,
          protocolVersion: localStatus.protocolVersion,
          remoteProtocolVersion: remote?.protocolVersion ?? null,
          installMode: localStatus.installMode,
          bundleSha256: localSummary.bundleSha256,
          skillSha256: localStatus.skill.sha256,
          compatible,
          localAhead,
          updateAvailable,
          skillUpToDate,
          capabilities: remote?.capabilities ?? localStatus.capabilities,
          recommendedAction,
          local: localStatus,
          remote,
        };

        if (jsonMode) {
          emitJson(report);
        } else {
          stdout(
            `Local CLI: v${localStatus.version} (protocol v${localStatus.protocolVersion}, mode: ${localStatus.installMode})\n`,
          );
          if (offline) {
            stdout("Remote check: skipped (--offline)\n");
          } else if (remote) {
            stdout(
              `Remote site: v${remote.version} (minCli: v${remote.minCliVersion}, protocol v${remote.protocolVersion})\n`,
            );
          } else {
            stdout("Remote site: manifest endpoint unavailable (404)\n");
          }
          stdout(`Compatible: ${compatible ? "yes" : "no"}\n`);
          stdout(
            `Update available: ${updateAvailable ? "yes" : localAhead ? "no (local ahead)" : "no"}\n`,
          );
          stdout(`Skill up to date: ${skillUpToDate ? "yes" : "no"}\n`);
          stdout(`Recommended action: ${recommendedAction}\n`);
        }
        return 0;
      }

      if (sub === "upgrade") {
        const force = Boolean(flags.force);
        const syncSkill = !flags["no-skill"];
        const skillDirs =
          typeof flags.dir === "string"
            ? [path.resolve(cwd, flags.dir)]
            : undefined;
        const installMode = detectInstallMode(assetsRoot, {
          homeDir,
          env,
          managedRoot: installRoot,
        });
        const blockedByRepoCheckout =
          installMode === "repo" &&
          !force &&
          typeof flags["install-dir"] !== "string" &&
          typeof flags["bin-dir"] !== "string";

        if (blockedByRepoCheckout) {
          if (dryRun) {
            const preview = {
              ok: true,
              dryRun: true,
              action: "cli-upgrade",
              blockedByRepoCheckout: true,
              installMode,
              assetsRoot: path.resolve(assetsRoot),
              message:
                "Running from a local git repository checkout; update via git pull or pass --force/--install-dir.",
            };
            if (jsonMode) emitJson(preview);
            else stdout(`[dry-run] ${preview.message}\n`);
            return 0;
          }
          throw new ApiError(
            "CONFLICT",
            `Running from a local git repository checkout (${path.resolve(assetsRoot)}). Update via git pull, or pass --force (or --install-dir) to install into a managed location.`,
            409,
          );
        }

        const localStatus = await getInstallStatus({
          assetsRoot,
          binDir,
          homeDir,
          env,
          installRoot,
        });
        const localSummary = await computeLocalBundleSummary(assetsRoot);
        const conn = await loadConnection();
        const client = makeClient(conn);
        const manifest = await client.getCliManifest();

        let skillUpToDate = !syncSkill;
        if (syncSkill) {
          if (skillDirs) {
            const matches = await Promise.all(
              skillDirs.map(async (dir) => {
                try {
                  const buf = await readFile(
                    path.join(dir, localStatus.skill.skillName, "SKILL.md"),
                  );
                  return sha256Hex(buf) === manifest.skillSha256;
                } catch {
                  return false;
                }
              }),
            );
            skillUpToDate = matches.length > 0 && matches.every(Boolean);
          } else {
            skillUpToDate =
              localStatus.skill.targets.length > 0 &&
              localStatus.skill.targets.every(
                (target) =>
                  target.installed &&
                  target.installedSha256 === manifest.skillSha256,
              );
          }
        }

        const isDowngrade =
          compareSemver(manifest.version, localStatus.version) < 0;
        const blockedByDowngrade = isDowngrade && !force;
        const binaryMatches =
          localStatus.version === manifest.version &&
          localSummary.bundleSha256 === manifest.bundleSha256 &&
          localStatus.cli.installed &&
          localStatus.cli.isSymlink;
        const alreadyUpToDate =
          binaryMatches && skillUpToDate && !force && !isDowngrade;

        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "cli-upgrade",
            blockedByRepoCheckout: false,
            blockedByDowngrade,
            baseUrl: conn.baseUrl,
            ...(conn.siteAlias ? { siteAlias: conn.siteAlias } : {}),
            installMode,
            currentVersion: localStatus.version,
            remoteVersion: manifest.version,
            protocolVersion: manifest.protocolVersion,
            minCliVersion: manifest.minCliVersion,
            bundleSha256: manifest.bundleSha256,
            skillSha256: manifest.skillSha256,
            alreadyUpToDate,
            installRoot,
            binDir: localStatus.cli.binDir,
            syncSkill,
          };
          if (jsonMode) emitJson(preview);
          else {
            stdout(
              blockedByDowngrade
                ? `[dry-run] Target site serves v${manifest.version}, which is older than installed v${localStatus.version}. Refusing to downgrade without --force.\n`
                : alreadyUpToDate
                  ? `[dry-run] Already up to date (v${localStatus.version}).\n`
                  : `[dry-run] Would upgrade ${CLI_NAME} v${localStatus.version} -> v${manifest.version} into ${installRoot}.\n`,
            );
          }
          return 0;
        }

        if (blockedByDowngrade) {
          throw new ApiError(
            "CONFLICT",
            `Target site ${conn.baseUrl} serves ${CLI_NAME} v${manifest.version}, which is older than your installed v${localStatus.version}. Refusing to downgrade across sites (pass --force to downgrade intentionally).`,
            409,
          );
        }

        if (alreadyUpToDate) {
          const res = {
            ok: true,
            upgraded: false,
            alreadyUpToDate: true,
            baseUrl: conn.baseUrl,
            ...(conn.siteAlias ? { siteAlias: conn.siteAlias } : {}),
            previousVersion: localStatus.version,
            version: manifest.version,
            protocolVersion: manifest.protocolVersion,
            bundleSha256: manifest.bundleSha256,
            skillSha256: manifest.skillSha256,
            cli: localStatus.cli,
            skill: null,
          };
          if (jsonMode) emitJson(res);
          else stdout(`${CLI_NAME} is already up to date (v${manifest.version}).\n`);
          return 0;
        }

        if (
          binaryMatches &&
          !force &&
          syncSkill &&
          !skillUpToDate &&
          localSummary.skillSha256 === manifest.skillSha256
        ) {
          const skillRes = await installSkill({
            assetsRoot,
            dirs: skillDirs,
            homeDir,
          });
          const res = {
            ok: true,
            upgraded: false,
            alreadyUpToDate: true,
            skillSynced: true,
            baseUrl: conn.baseUrl,
            ...(conn.siteAlias ? { siteAlias: conn.siteAlias } : {}),
            previousVersion: localStatus.version,
            version: manifest.version,
            protocolVersion: manifest.protocolVersion,
            bundleSha256: manifest.bundleSha256,
            skillSha256: manifest.skillSha256,
            cli: localStatus.cli,
            skill: skillRes,
          };
          if (jsonMode) emitJson(res);
          else
            stdout(
              `${CLI_NAME} CLI is up to date (v${manifest.version}); synced skill.\n`,
            );
          return 0;
        }

        const bundle = await client.getCliBundle();
        const installed = await installManagedBundle({
          bundle,
          installRoot,
          binDir,
          homeDir,
          env,
          force,
          syncSkill,
          skillDirs,
        });
        const out = {
          ok: true,
          upgraded: true,
          alreadyUpToDate: false,
          baseUrl: conn.baseUrl,
          ...(conn.siteAlias ? { siteAlias: conn.siteAlias } : {}),
          previousVersion: localStatus.version,
          ...installed,
        };
        if (jsonMode) emitJson(out);
        else {
          stdout(
            `Upgraded ${CLI_NAME} v${localStatus.version} -> v${installed.version} (${installed.cli.targetPath})\n`,
          );
        }
        return 0;
      }

      const force = Boolean(flags.force);
      if (dryRun) {
        const status = await getInstallStatus({
          assetsRoot,
          binDir,
          homeDir,
          env,
        });
        const preview = {
          ok: true,
          dryRun: true,
          action: "cli-install",
          sourcePath: status.assets.binEntry,
          targetPath: status.cli.targetPath,
          inPath: status.cli.inPath,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would symlink ${status.cli.targetPath} -> ${status.assets.binEntry}\n`,
          );
        }
        return 0;
      }

      const res = await installCliBinary({
        assetsRoot,
        binDir,
        homeDir,
        env,
        force,
      });
      if (jsonMode) emitJson({ ok: true, ...res });
      else {
        stdout(
          `Installed CLI symlink: ${res.targetPath} -> ${res.sourcePath}\n`,
        );
        if (!res.inPath) {
          stdout(`Note: add "${res.binDir}" to your PATH.\n`);
        }
      }
      return 0;
    }

    /** @type {Record<string, "posts" | "comments" | "links">} */
    const COMMAND_FEATURE_MAP = {
      list: "posts",
      ls: "posts",
      get: "posts",
      create: "posts",
      update: "posts",
      publish: "posts",
      hide: "posts",
      unpublish: "posts",
      draft: "posts",
      archive: "posts",
      delete: "posts",
      translations: "posts",
      upload: "posts",
      pull: "posts",
      push: "posts",
      edit: "posts",
      new: "posts",
      comments: "comments",
      links: "links",
    };

    const assertFeatureEnabled = (
      /** @type {Awaited<ReturnType<typeof loadConnection>>} */ targetConn,
      /** @type {"posts" | "comments" | "links"} */ feature,
    ) => {
      if (!targetConn.siteFeatures?.[feature]) {
        const targetRef = targetConn.siteAlias ?? targetConn.baseUrl;
        throw new ApiError(
          "NOT_FOUND",
          `Module "${feature}" is disabled for site ${targetConn.baseUrl}${targetConn.siteAlias ? ` (${targetConn.siteAlias})` : ""}. Enable it on the server or run "${CLI_NAME} sites features ${targetRef} --enable ${feature}" to override locally.`,
          404,
        );
      }
    };

    // ------------------------------------------------------------------
    // wechat <render|publish-status> ...
    // ------------------------------------------------------------------
    if (command === "wechat") {
      const sub = positionals[0];
      if (sub === "publish-status") {
        const publishId = positionals[1]?.trim();
        if (!publishId) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat publish-status <publish_id>`,
            400,
          );
        }
        const conn = await loadConnection();
        assertFeatureEnabled(conn, "posts");
        if (conn.provider !== "wechat") {
          throw new ApiError(
            "USAGE_ERROR",
            "wechat publish-status only applies to WeChat Official Account sites",
            400,
          );
        }
        const client = makeClient(conn);
        if (typeof (/** @type {any} */ (client).getPublishStatus) !== "function") {
          throw new ApiError(
            "VALIDATION_ERROR",
            "扫码登录模式的微信公众号不支持查询官方发表状态接口，请改用「官方 API」接入或前往 mp.weixin.qq.com 查看",
            400,
          );
        }
        const statusRes = await /** @type {any} */ (client).getPublishStatus(
          publishId,
        );
        if (jsonMode) {
          emitJson(statusRes);
        } else {
          stdout(
            `publishId=${statusRes.publishId} state=${statusRes.publishState}${statusRes.articleUrl ? ` url=${statusRes.articleUrl}` : ""}${statusRes.failureReason ? ` reason=${statusRes.failureReason}` : ""}\n`,
          );
        }
        return 0;
      }

      if (sub === "quota") {
        const conn = await loadConnection();
        assertFeatureEnabled(conn, "posts");
        if (conn.provider !== "wechat") {
          throw new ApiError(
            "USAGE_ERROR",
            "wechat quota only applies to WeChat Official Account sites",
            400,
          );
        }
        const client = makeClient(conn);
        if (typeof (/** @type {any} */ (client).getWechatQuotas) !== "function") {
          throw new ApiError(
            "VALIDATION_ERROR",
            "扫码登录模式的微信公众号不支持 OpenAPI 额度查询接口，请改用「官方 API」接入或前往 mp.weixin.qq.com 查看",
            400,
          );
        }
        const singlePath =
          typeof flags.path === "string" ? flags.path.trim() : "";
        if (singlePath) {
          const single = await /** @type {any} */ (client).getApiQuota(
            singlePath,
          );
          if (jsonMode) {
            emitJson(single);
          } else {
            stdout(
              `${single.cgiPath}: remain=${single.remain}/${single.dailyLimit} (used=${single.used})\n`,
            );
          }
          return 0;
        }
        const quotas = await /** @type {any} */ (client).getWechatQuotas();
        if (jsonMode) {
          emitJson(quotas);
        } else {
          for (const item of quotas.items ?? []) {
            if (item.ok) {
              stdout(
                `${item.label} (${item.cgiPath}): remain=${item.remain}/${item.dailyLimit} (used=${item.used})\n`,
              );
            } else {
              stdout(`${item.label} (${item.cgiPath}): error=${item.error}\n`);
            }
          }
          if (quotas.note) {
            stdout(`${quotas.note}\n`);
          }
        }
        return 0;
      }

      const requireWechatSite = async (
        /** @type {string} */ cmdLabel,
        /** @type {boolean} */ requireOpenApi = false,
      ) => {
        const conn = await loadConnection();
        assertFeatureEnabled(conn, "posts");
        if (conn.provider !== "wechat") {
          throw new ApiError(
            "USAGE_ERROR",
            `wechat ${cmdLabel} only applies to WeChat Official Account sites`,
            400,
          );
        }
        if (requireOpenApi && conn.wechat?.authMode !== "openapi") {
          throw new ApiError(
            "VALIDATION_ERROR",
            "此命令仅支持微信公众号「官方 API」接入模式，扫码登录模式不支持",
            400,
          );
        }
        return { conn, client: /** @type {any} */ (makeClient(conn)) };
      };

      const loadMarkdownForWechatBundle = async (
        /** @type {string} */ filePath,
        /** @type {boolean} */ isMulti,
        /** @type {any} */ conn,
        /** @type {any} */ client,
      ) => {
        const absPath = path.resolve(cwd, filePath);
        const raw = await readFile(absPath, "utf8").catch((err) => {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Cannot read file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
            400,
          );
        });
        const extracted = extractPostFromMarkdown(raw);
        const wechatMeta = {
          ...(typeof flags.author === "string"
            ? { author: flags.author.trim() }
            : {}),
          ...(typeof flags.theme === "string"
            ? { theme: normalizeWechatThemeId(flags.theme) }
            : {}),
          ...(typeof flags.cover === "string"
            ? { coverImage: flags.cover.trim() }
            : {}),
          ...(typeof flags["crop-235"] === "string"
            ? { coverCrop235_1: normalizeWechatCropSpec(flags["crop-235"]) }
            : {}),
          ...(typeof flags["crop-1"] === "string"
            ? { coverCrop1_1: normalizeWechatCropSpec(flags["crop-1"]) }
            : {}),
          ...(typeof flags["source-url"] === "string"
            ? { contentSourceUrl: flags["source-url"].trim() }
            : {}),
        };
        if (dryRun) {
          return {
            title: extracted.title || path.basename(absPath, path.extname(absPath)),
            summary: extracted.summary || "",
            body: extracted.body,
            file: absPath,
            wechatMeta,
          };
        }
        const prepared = await prepareWechatArticleForUpload({
          markdown: extracted.body,
          title: extracted.title || path.basename(absPath, path.extname(absPath)),
          summary: extracted.summary || "",
          wechatMeta,
          siteDefaults: conn.wechat ?? null,
          baseDir: path.dirname(absPath),
          client,
          fetchImpl,
          footnoteLinks: !flags["no-footnote-links"],
          isMultiArticle: isMulti,
        });
        return {
          title: prepared.article.title,
          summary: prepared.article.digest,
          body: extracted.body,
          file: absPath,
          wechatArticle: prepared.article,
          coverHash: prepared.coverHash,
        };
      };

      if (sub === "bundle") {
        const action = positionals[1];
        const bundlesPath = defaultWechatBundlesPath(process.env);
        if (action === "list") {
          const { conn } = await requireWechatSite("bundle list", false);
          const store = await readWechatBundles(bundlesPath);
          const bundles = listWechatBundles(store, conn.baseUrl);
          if (jsonMode) {
            emitJson({ ok: true, siteUrl: conn.baseUrl, bundles });
          } else if (bundles.length === 0) {
            stdout("No saved WeChat bundles.\n");
          } else {
            for (const b of bundles) {
              stdout(
                `${b.bundleId} [${b.status}] mediaId=${b.remoteMediaId || "-"} msgId=${b.msgId || "-"} (${b.items.length} articles)\n`,
              );
            }
          }
          return 0;
        }
        if (action === "get") {
          const mediaId = positionals[2]?.trim();
          if (!mediaId) {
            throw new ApiError(
              "USAGE_ERROR",
              `Usage: ${CLI_NAME} wechat bundle get <media_id>`,
              400,
            );
          }
          const { client } = await requireWechatSite("bundle get", false);
          const bundle = await client.getDraftBundle(mediaId);
          if (jsonMode) {
            emitJson(bundle);
          } else {
            stdout(`mediaId=${bundle.mediaId} count=${bundle.articleCount}\n`);
            for (const art of bundle.articles) {
              stdout(
                `  [${art.wechatMeta?.articleIndex ?? 0}] ${art.id} — ${art.title}\n`,
              );
            }
          }
          return 0;
        }
        if (action === "create" || action === "replace") {
          const isReplace = action === "replace";
          const oldMediaId = isReplace ? positionals[2]?.trim() : "";
          const files = isReplace ? positionals.slice(3) : positionals.slice(2);
          if ((isReplace && !oldMediaId) || files.length === 0) {
            throw new ApiError(
              "USAGE_ERROR",
              isReplace
                ? `Usage: ${CLI_NAME} wechat bundle replace <media_id> <file1.md> [file2.md ...]`
                : `Usage: ${CLI_NAME} wechat bundle create <file1.md> [file2.md ...]`,
              400,
            );
          }
          if (files.length > WECHAT_LIMITS.maxArticlesPerBundle) {
            throw new ApiError(
              "VALIDATION_ERROR",
              `WeChat multi-article bundle supports at most ${WECHAT_LIMITS.maxArticlesPerBundle} articles`,
              400,
            );
          }
          const { conn, client } = await requireWechatSite(
            `bundle ${action}`,
            false,
          );
          if (flags["wechat-mass"] && !flags.confirm) {
            throw new ApiError(
              "USAGE_ERROR",
              "微信公众号群发会向粉丝发送通知并消耗额度，请同时传入 --confirm 确认执行",
              400,
            );
          }
          const isMulti = files.length > 1;
          const payloads = [];
          for (const f of files) {
            payloads.push(
              await loadMarkdownForWechatBundle(f, isMulti, conn, client),
            );
          }
          if (dryRun) {
            const preview = {
              ok: true,
              dryRun: true,
              action: `bundle-${action}`,
              ...(oldMediaId ? { oldMediaId } : {}),
              articleCount: payloads.length,
              articles: payloads.map((p, idx) => ({
                index: idx,
                title: p.title,
                file: p.file,
              })),
            };
            if (jsonMode) emitJson(preview);
            else {
              stdout(
                `[dry-run] Would ${action} ${payloads.length}-article WeChat draft bundle.\n`,
              );
            }
            return 0;
          }
          const saved = isReplace
            ? await client.replaceDraftBundle(oldMediaId, payloads)
            : await client.createDraftBundle(payloads);
          const now = new Date().toISOString();
          let previewResult = null;
          let wechatPublish = null;
          const previewWx =
            typeof flags["preview-wx"] === "string"
              ? flags["preview-wx"].trim()
              : "";
          if (previewWx && typeof client.previewDraft === "function") {
            previewResult = await client.previewDraft(saved.mediaId, {
              wxname: previewWx,
            });
          }
          let bundleStatus = /** @type {any} */ ("draft");
          let msgId = "";
          let msgDataId = "";
          let publishId = "";
          let remoteArticleId = "";
          let usedClientMsgId = "";
          if (flags["wechat-mass"]) {
            const rawTagId =
              typeof flags["tag-id"] === "string" ? flags["tag-id"].trim() : "";
            const mass = await client.massSendDraft(saved.mediaId, {
              isToAll: !rawTagId,
              ...(rawTagId ? { tagId: Number(rawTagId) } : {}),
              sendIgnoreReprint: Boolean(flags["send-ignore-reprint"]),
              ...(typeof flags["client-msg-id"] === "string" &&
              flags["client-msg-id"].trim()
                ? { clientMsgId: flags["client-msg-id"].trim() }
                : {}),
            });
            wechatPublish = mass;
            bundleStatus = "mass-sending";
            msgId = String(mass.msgId ?? "");
            msgDataId = String(mass.msgDataId ?? "");
            usedClientMsgId = String(mass.clientMsgId ?? "");
          } else if (flags["wechat-publish"]) {
            const pub = await client.publishDraft(saved.mediaId);
            wechatPublish = pub;
            publishId = String(pub.publishId ?? "");
            remoteArticleId = String(pub.articleId ?? "");
            msgDataId = String(pub.msgDataId ?? "");
            bundleStatus =
              pub.publishState === "published" && remoteArticleId
                ? "published"
                : "freepublish-pending";
          }
          const store = await readWechatBundles(bundlesPath);
          const existingForReplace = isReplace
            ? findWechatBundleByMediaId(
                store,
                conn.baseUrl,
                parseWechatCompositePostId(oldMediaId).baseId,
              )
            : null;
          const reuseExistingBundle = Boolean(
            existingForReplace &&
              (existingForReplace.status === "draft" ||
                existingForReplace.status === "freepublish-failed"),
          );
          const bundleRecord = upsertWechatBundle(store, {
            ...(reuseExistingBundle && existingForReplace
              ? {
                  bundleId: existingForReplace.bundleId,
                  createdAt: existingForReplace.createdAt,
                }
              : {}),
            siteUrl: conn.baseUrl,
            ...(typeof flags.label === "string" && flags.label.trim()
              ? { label: flags.label.trim() }
              : reuseExistingBundle && existingForReplace?.label
                ? { label: existingForReplace.label }
                : {}),
            status: bundleStatus,
            remoteMediaId: saved.mediaId,
            ...(remoteArticleId ? { remoteArticleId } : {}),
            ...(publishId ? { publishId } : {}),
            ...(msgId ? { msgId } : {}),
            ...(msgDataId ? { msgDataId } : {}),
            ...(usedClientMsgId ? { clientMsgId: usedClientMsgId } : {}),
            items: payloads.map((p, idx) => ({
              slotIndex: idx,
              docId: null,
              localFilePath: p.file,
              remoteTitle: p.title,
              thumbMediaId: p.wechatArticle?.thumbMediaId ?? "",
              thumbUrl: p.wechatArticle?.thumbUrl ?? "",
              coverHash: p.coverHash ?? "",
              ...(p.wechatArticle?.picCrop235_1
                ? { coverCrop235_1: p.wechatArticle.picCrop235_1 }
                : {}),
              ...(p.wechatArticle?.picCrop1_1
                ? { coverCrop1_1: p.wechatArticle.picCrop1_1 }
                : {}),
              ...(wechatPublish?.articles?.find((a) => a.index === idx)
                ?.articleUrl
                ? {
                    articleUrl: wechatPublish.articles.find(
                      (a) => a.index === idx,
                    ).articleUrl,
                  }
                : {}),
            })),
            createdAt:
              reuseExistingBundle && existingForReplace
                ? existingForReplace.createdAt
                : now,
            updatedAt: now,
          });
          await writeWechatBundles(bundlesPath, store);
          if (jsonMode) {
            emitJson({
              ok: true,
              ...saved,
              bundle: bundleRecord,
              ...(previewResult ? { preview: previewResult } : {}),
              ...(wechatPublish ? { wechatPublish } : {}),
            });
          } else {
            stdout(
              `Saved ${saved.articleCount}-article WeChat draft bundle: mediaId=${saved.mediaId}${previewResult ? ` [preview -> ${previewResult.target}]` : ""}${wechatPublish?.mode === "mass" ? ` [mass msgId=${msgId}]` : ""}${wechatPublish?.mode === "freepublish" ? ` [freepublish ${wechatPublish.publishState} publishId=${publishId}]` : ""}\n`,
            );
          }
          return 0;
        }
        if (action === "update") {
          const mediaId = positionals[2]?.trim();
          const fileArg = positionals[3]?.trim();
          const rawIdx = typeof flags.index === "string" ? flags.index.trim() : "";
          const idx = /^\d+$/.test(rawIdx) ? Number.parseInt(rawIdx, 10) : NaN;
          if (!mediaId || !fileArg || !Number.isInteger(idx)) {
            throw new ApiError(
              "USAGE_ERROR",
              `Usage: ${CLI_NAME} wechat bundle update <media_id> --index <0..7> <file.md>`,
              400,
            );
          }
          const { conn, client } = await requireWechatSite(
            "bundle update",
            false,
          );
          if (conn.wechat?.authMode === "web") {
            const compositeId = `draft:${parseWechatCompositePostId(mediaId).baseId}#${idx}`;
            const payload = await loadMarkdownForWechatBundle(
              fileArg,
              true,
              conn,
              client,
            );
            if (dryRun) {
              if (jsonMode) {
                emitJson({ ok: true, dryRun: true, mediaId, index: idx, title: payload.title });
              } else {
                stdout(`[dry-run] Would update slot ${idx} of ${mediaId}.\n`);
              }
              return 0;
            }
            const updated = await client.updatePost(compositeId, payload);
            if (jsonMode) emitJson({ ok: true, mediaId, index: idx, article: updated });
            else stdout(`Updated slot ${idx} of ${mediaId} (${updated.title})\n`);
            return 0;
          }
          const payload = await loadMarkdownForWechatBundle(
            fileArg,
            true,
            conn,
            client,
          );
          if (dryRun) {
            if (jsonMode) {
              emitJson({ ok: true, dryRun: true, mediaId, index: idx, title: payload.title });
            } else {
              stdout(`[dry-run] Would update slot ${idx} of ${mediaId}.\n`);
            }
            return 0;
          }
          const res = await client.updateDraftArticle(mediaId, idx, payload);
          if (jsonMode) emitJson(res);
          else stdout(`Updated slot ${idx} of ${res.mediaId} (${res.article.title})\n`);
          return 0;
        }
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} wechat bundle <create|get|update|replace|list> ...`,
          400,
        );
      }

      if (sub === "preview") {
        const mediaId = positionals[1]?.trim();
        const wxname = typeof flags.wx === "string" ? flags.wx.trim() : "";
        const openid = typeof flags.openid === "string" ? flags.openid.trim() : "";
        if (!mediaId || (!wxname && !openid)) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat preview <media_id> (--wx <wxname> | --openid <openid>)`,
            400,
          );
        }
        const { client } = await requireWechatSite("preview", true);
        const res = await client.previewDraft(mediaId, { wxname, openid });
        if (jsonMode) emitJson(res);
        else stdout(`Sent preview to ${res.target} (msgId=${res.msgId || "-"})\n`);
        return 0;
      }

      if (sub === "tags") {
        const { client } = await requireWechatSite("tags", true);
        const res = await client.listUserTags();
        if (jsonMode) emitJson(res);
        else {
          for (const tg of res.tags) {
            stdout(`${tg.id}\t${tg.name}\t(${tg.count})\n`);
          }
        }
        return 0;
      }

      if (sub === "mass-status") {
        const msgId = positionals[1]?.trim();
        if (!msgId) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat mass-status <msg_id>`,
            400,
          );
        }
        const { conn, client } = await requireWechatSite("mass-status", true);
        const res = await client.getMassSendStatus(msgId);
        const bundlesPath = defaultWechatBundlesPath(process.env);
        const bStore = await readWechatBundles(bundlesPath);
        const matchedBundle = findWechatBundleByMsgId(
          bStore,
          conn.baseUrl,
          res.msgId || msgId,
        );
        if (matchedBundle) {
          const rawStatus = String(res.msgStatus ?? "").toUpperCase();
          /** @type {typeof matchedBundle.status | null} */
          let nextStatus = null;
          if (rawStatus === "SEND_SUCCESS") nextStatus = "mass-sent";
          else if (rawStatus === "SEND_FAIL") nextStatus = "mass-failed";
          else if (rawStatus === "DELETE") nextStatus = "deleted";
          else if (rawStatus === "SENDING") nextStatus = "mass-sending";
          if (nextStatus && nextStatus !== matchedBundle.status) {
            matchedBundle.status = nextStatus;
            matchedBundle.updatedAt = new Date().toISOString();
            await writeWechatBundles(bundlesPath, bStore);
          }
        }
        if (jsonMode) emitJson(res);
        else stdout(`msgId=${res.msgId} status=${res.msgStatus}\n`);
        return 0;
      }

      if (sub === "mass-delete") {
        const msgId = positionals[1]?.trim();
        if (!msgId) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat mass-delete <msg_id> [--index <0..7>] --confirm`,
            400,
          );
        }
        if (!flags.confirm) {
          throw new ApiError(
            "USAGE_ERROR",
            "删除群发消息不可逆，请传入 --confirm 确认",
            400,
          );
        }
        const rawIdx = typeof flags.index === "string" ? flags.index.trim() : "";
        const articleIndex =
          rawIdx !== "" && /^\d+$/.test(rawIdx)
            ? Number.parseInt(rawIdx, 10)
            : null;
        if (dryRun) {
          const preview = { ok: true, dryRun: true, msgId, articleIndex };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would delete mass msg ${msgId} (index=${articleIndex ?? "all"}).\n`);
          return 0;
        }
        const { conn, client } = await requireWechatSite("mass-delete", true);
        const res = await client.deleteMassSend(msgId, { articleIndex });
        const bundlesPath = defaultWechatBundlesPath(process.env);
        const bStore = await readWechatBundles(bundlesPath);
        const matchedBundle = findWechatBundleByMsgId(
          bStore,
          conn.baseUrl,
          res.msgId || msgId,
        );
        if (matchedBundle) {
          if (articleIndex === null) {
            matchedBundle.status = "deleted";
            matchedBundle.items = matchedBundle.items.map((it) => ({
              ...it,
              isDeleted: true,
            }));
          } else {
            matchedBundle.items = matchedBundle.items.map((it) =>
              it.slotIndex === articleIndex ? { ...it, isDeleted: true } : it,
            );
            if (matchedBundle.items.every((it) => it.isDeleted)) {
              matchedBundle.status = "deleted";
            }
          }
          matchedBundle.updatedAt = new Date().toISOString();
          await writeWechatBundles(bundlesPath, bStore);
        }
        if (jsonMode) emitJson(res);
        else stdout(`Deleted mass msg ${res.msgId} (article_idx=${res.articleIdx})\n`);
        return 0;
      }

      if (sub === "publish-delete") {
        const articleId = positionals[1]?.trim();
        if (!articleId) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat publish-delete <article_id> [--index <0..7>] --confirm`,
            400,
          );
        }
        if (!flags.confirm) {
          throw new ApiError(
            "USAGE_ERROR",
            "删除已发表文章不可逆，请传入 --confirm 确认",
            400,
          );
        }
        const rawIdx = typeof flags.index === "string" ? flags.index.trim() : "";
        const articleIndex =
          rawIdx !== "" && /^\d+$/.test(rawIdx)
            ? Number.parseInt(rawIdx, 10)
            : null;
        if (dryRun) {
          const preview = { ok: true, dryRun: true, articleId, articleIndex };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would delete published ${articleId} (index=${articleIndex ?? "all"}).\n`);
          return 0;
        }
        const { conn, client } = await requireWechatSite("publish-delete", true);
        const res = await client.deletePublishedArticle(articleId, { articleIndex });
        const bundlesPath = defaultWechatBundlesPath(process.env);
        const bStore = await readWechatBundles(bundlesPath);
        const matchedBundle = findWechatBundleByArticleId(
          bStore,
          conn.baseUrl,
          res.articleId || articleId,
        );
        if (matchedBundle) {
          if (articleIndex === null) {
            matchedBundle.status = "deleted";
            matchedBundle.items = matchedBundle.items.map((it) => ({
              ...it,
              isDeleted: true,
            }));
          } else {
            matchedBundle.items = matchedBundle.items.map((it) =>
              it.slotIndex === articleIndex ? { ...it, isDeleted: true } : it,
            );
            if (matchedBundle.items.every((it) => it.isDeleted)) {
              matchedBundle.status = "deleted";
            }
          }
          matchedBundle.updatedAt = new Date().toISOString();
          await writeWechatBundles(bundlesPath, bStore);
        }
        if (jsonMode) emitJson(res);
        else stdout(`Deleted published ${res.articleId} (index=${res.index})\n`);
        return 0;
      }

      if (sub === "materials") {
        const { client } = await requireWechatSite("materials", true);
        const offset =
          typeof flags.offset === "string" ? Number.parseInt(flags.offset, 10) || 0 : 0;
        const count =
          typeof flags.limit === "string" ? Number.parseInt(flags.limit, 10) || 20 : 20;
        const res = await client.listImageMaterials({ offset, count });
        if (jsonMode) emitJson(res);
        else {
          for (const item of res.items) {
            stdout(`${item.mediaId}\t${item.name}\t${item.url}\n`);
          }
        }
        return 0;
      }

      if (sub === "stats") {
        const beginDate =
          typeof flags["begin-date"] === "string"
            ? flags["begin-date"].trim()
            : "";
        const endDate =
          typeof flags["end-date"] === "string"
            ? flags["end-date"].trim()
            : beginDate;
        const kind =
          typeof flags["stats-kind"] === "string"
            ? flags["stats-kind"].trim()
            : "total";
        if (!beginDate) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} wechat stats --begin-date YYYY-MM-DD [--end-date YYYY-MM-DD] [--stats-kind total|summary|read|share]`,
            400,
          );
        }
        const { client } = await requireWechatSite("stats", true);
        const res = await client.getArticleStats({
          beginDate,
          endDate,
          kind: /** @type {any} */ (kind),
        });
        if (jsonMode) emitJson(res);
        else {
          for (const row of res.list) {
            stdout(`${JSON.stringify(row)}\n`);
          }
        }
        return 0;
      }

      const fileArg = positionals[1];
      if (sub !== "render" || !fileArg) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} wechat render <file.md|-> [--theme ${WECHAT_THEMES.map((t) => t.id).join("|")}] [--no-footnote-links] [--out <file.html>] | ${CLI_NAME} wechat publish-status <publish_id> | ${CLI_NAME} wechat quota [--path </cgi-bin/...>]`,
          400,
        );
      }
      const rawMarkdown =
        fileArg === "-"
          ? await readStdin()
          : await readFile(path.resolve(cwd, fileArg), "utf8").catch((err) => {
              throw new ApiError(
                "VALIDATION_ERROR",
                `Cannot read file "${fileArg}": ${err instanceof Error ? err.message : String(err)}`,
                400,
              );
            });
      let title = typeof flags.title === "string" ? flags.title.trim() : "";
      if (!title) {
        try {
          title = extractPostFromMarkdown(rawMarkdown).title ?? "";
        } catch {
          title = "";
        }
      }
      const themeId = normalizeWechatThemeId(flags.theme);
      const rendered = renderWechatArticleHtml(rawMarkdown, {
        theme: themeId,
        footnoteLinks: !flags["no-footnote-links"],
        title,
        includeTitleHeading: Boolean(flags.title),
      });
      let outPath = "";
      if (typeof flags.out === "string" && flags.out.trim()) {
        outPath = path.resolve(cwd, flags.out.trim());
        await mkdir(path.dirname(outPath), { recursive: true });
        await writeFile(outPath, rendered.html, "utf8");
      }
      if (jsonMode) {
        emitJson({
          ok: true,
          theme: rendered.theme,
          html: rendered.html,
          plainText: rendered.plainText,
          footnotes: rendered.footnotes,
          imageUrls: rendered.imageUrls,
          ...(outPath ? { out: outPath } : {}),
        });
      } else if (outPath) {
        stdout(`Rendered WeChat HTML (${rendered.theme}) -> ${outPath}\n`);
      } else {
        stdout(`${rendered.html}\n`);
      }
      return 0;
    }

    // All remaining commands operate on posts/uploads/comments/links/backups and use an active client.
    const conn = await loadConnection();
    const requiredFeature = COMMAND_FEATURE_MAP[command];
    if (requiredFeature) {
      assertFeatureEnabled(conn, requiredFeature);
    }
    const client = makeClient(conn);

    const hasExplicitConfigPath = Boolean(
      (typeof flags.config === "string" && flags.config.trim()) ||
        env.POST_CLI_CONFIG?.trim(),
    );
    const resolvePostLinksPath = () => {
      if (env.POST_CLI_POST_LINKS?.trim()) {
        return path.resolve(cwd, env.POST_CLI_POST_LINKS.trim());
      }
      if (conn.authSource === "config" || hasExplicitConfigPath) {
        return path.join(
          path.dirname(conn.configPath || resolveCliConfigPath()),
          "post-links.json",
        );
      }
      return path.join(homeDir, ".config", CONFIG_DIR_NAME, "post-links.json");
    };
    const resolveAutoBridgeFilePath = () => {
      if (
        typeof flags["bridge-file"] === "string" &&
        flags["bridge-file"].trim()
      ) {
        return path.resolve(cwd, flags["bridge-file"].trim());
      }
      if (env.POST_CLI_BRIDGE_FILE?.trim()) {
        return path.resolve(cwd, env.POST_CLI_BRIDGE_FILE.trim());
      }
      if (conn.authSource === "config" || hasExplicitConfigPath) {
        return path.join(
          path.dirname(conn.configPath || resolveCliConfigPath()),
          "studio-bridge.json",
        );
      }
      return path.join(
        homeDir,
        ".config",
        CONFIG_DIR_NAME,
        "studio-bridge.json",
      );
    };
    const canAutoSyncLocal = () =>
      conn.authSource === "config" ||
      hasExplicitConfigPath ||
      Boolean(
        (typeof flags.dir === "string" && flags.dir.trim()) ||
          env.POST_CLI_WORKSPACE?.trim() ||
          env.POST_CLI_POST_LINKS?.trim(),
      );
    const canAutoNotifyBridge = () =>
      conn.authSource === "config" ||
      hasExplicitConfigPath ||
      Boolean(
        (typeof flags["bridge-file"] === "string" &&
          flags["bridge-file"].trim()) ||
          env.POST_CLI_BRIDGE_FILE?.trim(),
      );

    const notifyStudioRefreshBestEffort = async () => {
      if (!canAutoNotifyBridge()) return;
      const autoBridgePath = resolveAutoBridgeFilePath();
      try {
        const info = await readBridgeInfo(autoBridgePath);
        if (!info) return;
        await callStudioBridge("/refresh", {
          method: "POST",
          bridgeFilePath: autoBridgePath,
          fetchImpl,
        });
      } catch {
        // Best-effort notification when Desktop Studio is open
      }
    };

    const assertNoDirtyStudioConflict = async (
      /** @type {string} */ targetPostId,
    ) => {
      if (dryRun || flags.force || !targetPostId || !canAutoNotifyBridge()) {
        return;
      }
      const autoBridgePath = resolveAutoBridgeFilePath();
      let state;
      try {
        const info = await readBridgeInfo(autoBridgePath);
        if (!info) return;
        state = await callStudioBridge("/state", {
          bridgeFilePath: autoBridgePath,
          fetchImpl,
          timeoutMs: 1500,
        });
      } catch {
        return;
      }
      const active =
        state &&
        typeof state === "object" &&
        "activeDraft" in state &&
        state.activeDraft &&
        typeof state.activeDraft === "object"
          ? /** @type {Record<string, unknown>} */ (state.activeDraft)
          : null;
      if (!active || active.dirty !== true) return;
      const targetSite = normalizeBaseUrl(conn.baseUrl);
      const targetId = String(targetPostId).trim();
      let activeSiteMatches = true;
      if (typeof active.siteUrl === "string" && active.siteUrl.trim()) {
        try {
          activeSiteMatches = normalizeBaseUrl(active.siteUrl) === targetSite;
        } catch {
          activeSiteMatches = false;
        }
      }
      const directMatch =
        activeSiteMatches && String(active.id ?? "").trim() === targetId;
      const bindingMatch =
        Array.isArray(active.siteBindings) &&
        active.siteBindings.some((b) => {
          if (!b || typeof b !== "object") return false;
          const bSite = typeof b.siteUrl === "string" ? b.siteUrl : "";
          const bId = String(b.postId ?? "").trim();
          if (!bSite || bId !== targetId) return false;
          try {
            return normalizeBaseUrl(bSite) === targetSite;
          } catch {
            return false;
          }
        });
      if (directMatch || bindingMatch) {
        throw new ApiError(
          "CONFLICT",
          `Post ${targetId} is currently open with unsaved edits in Desktop Studio. Use "${CLI_NAME} studio patch" to apply changes live, save/discard in Desktop Studio, or pass --force to overwrite remotely.`,
          409,
        );
      }
    };

    const assertIfUnmodifiedSince = (
      /** @type {string | null | undefined} */ remoteUpdatedAt,
      /** @type {string} */ refLabel,
    ) => {
      const raw =
        typeof flags["if-unmodified-since"] === "string"
          ? flags["if-unmodified-since"].trim()
          : "";
      if (!raw || flags.force) return;
      const expectedMs = Date.parse(raw);
      if (Number.isNaN(expectedMs)) {
        throw new ApiError(
          "USAGE_ERROR",
          "--if-unmodified-since must be a valid ISO-8601 timestamp",
          400,
        );
      }
      const remoteMs = remoteUpdatedAt ? Date.parse(remoteUpdatedAt) : NaN;
      if (!Number.isNaN(remoteMs) && remoteMs > expectedMs) {
        throw new ApiError(
          "CONFLICT",
          `Remote post ${refLabel} was modified at ${remoteUpdatedAt} (after --if-unmodified-since ${raw}). Re-read or pass --force to overwrite.`,
          409,
        );
      }
    };

    const syncLocalMirrorAfterRemoteMutation = async ({
      savedPost,
      previousRemotePost = null,
      createMirrorIfMissing = false,
      skipPath = null,
      skipNotify = false,
    }) => {
      try {
        if (canAutoSyncLocal() && savedPost?.id) {
          const postId = String(savedPost.id).trim();
          const working =
            isLivePostStatus(savedPost.status) && savedPost.draft
              ? overlayDraft(savedPost)
              : unpackCitations(savedPost);
          const prevWorking = previousRemotePost
            ? isLivePostStatus(previousRemotePost.status) &&
              previousRemotePost.draft
              ? overlayDraft(previousRemotePost)
              : unpackCitations(previousRemotePost)
            : null;
          const resolvedSkip = skipPath ? path.resolve(skipPath) : null;
          const postLinksPath = resolvePostLinksPath();
          const linkInfo = await updateLinkedBindingForSite({
            postLinksPath,
            siteBaseUrl: conn.baseUrl,
            postId,
            working,
            savedPost,
          });

          /** @type {string | null} */
          let targetPath = null;
          let isNewCreateFile = false;

          if (linkInfo.matched) {
            if (
              linkInfo.nonWechatBindingCount <= 1 &&
              linkInfo.localFilePath &&
              conn.provider !== "wechat"
            ) {
              targetPath = linkInfo.localFilePath;
            }
          } else {
            const siteDir = await resolveCliPostDir(conn);
            if (await pathExists(siteDir)) {
              const { existingById, existingFileIdByName } =
                await scanExistingPullDir(siteDir);
              const candidates = existingById.get(postId);
              if (candidates && candidates.length > 0) {
                const expectedSlugFilename = `${sanitizePullSlugBase(working)}.md`;
                targetPath = pickExistingMatchById(
                  candidates,
                  expectedSlugFilename,
                ).filePath;
              } else if (createMirrorIfMissing) {
                const usedNames = new Set(existingFileIdByName.keys());
                targetPath = path.join(
                  siteDir,
                  pickPullFilename(working, usedNames),
                );
                isNewCreateFile = true;
              }
            }
          }

          if (
            targetPath &&
            (!resolvedSkip || path.resolve(targetPath) !== resolvedSkip)
          ) {
            if (isNewCreateFile) {
              await writeSidecarPostFile(targetPath, working, {
                markSynced: true,
              });
            } else if (await pathExists(targetPath)) {
              const localDoc = await readSidecarPostFile(targetPath);
              const hasRecordedHash =
                typeof localDoc.syncedHash === "string" &&
                localDoc.syncedHash.trim().length > 0;
              const isClean = hasRecordedHash
                ? computePostSyncHash(localDoc) ===
                  localDoc.syncedHash.trim()
                : (prevWorking !== null &&
                    localContentMatchesPost(localDoc, prevWorking)) ||
                  localContentMatchesPost(localDoc, working);
              if (isClean) {
                await writeSidecarPostFile(targetPath, working, {
                  markSynced: true,
                });
              }
            }
          }
        }
      } catch {
        // Best-effort local mirror sync; never fail a succeeded remote API write
      }
      if (!skipNotify) {
        await notifyStudioRefreshBestEffort();
      }
    };

    // ------------------------------------------------------------------
    // list / ls
    // ------------------------------------------------------------------
    if (command === "list" || command === "ls") {
      const statusSet = parsePostStatusFilter(
        typeof flags.status === "string" ? flags.status : undefined,
      );
      const hasDraftOnly = Boolean(flags["has-draft"]);

      const offsetRaw =
        typeof flags.offset === "string" ? Number(flags.offset) : 0;
      if (!Number.isInteger(offsetRaw) || offsetRaw < 0) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "--offset must be a non-negative integer",
          400,
        );
      }

      const limitRaw =
        typeof flags.limit === "string" ? Number(flags.limit) : undefined;
      if (
        limitRaw !== undefined &&
        (!Number.isInteger(limitRaw) || limitRaw <= 0)
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "--limit must be a positive integer",
          400,
        );
      }

      const tagFilter =
        typeof flags.tag === "string"
          ? flags.tag.trim().toLowerCase()
          : Array.isArray(flags.tag) && flags.tag[0]
            ? flags.tag[0].trim().toLowerCase()
            : undefined;
      const searchFilter =
        typeof flags.search === "string"
          ? flags.search.trim().toLowerCase()
          : undefined;

      const excludeFromRssFilter = readOptionalExcludeFromRssFlag(flags);
      const allPosts = searchFilter
        ? await client.listPosts()
        : await client.listPosts({ summary: true });
      const filtered = allPosts.filter((post) => {
        if (
          statusSet &&
          !statusSet.has(/** @type {PostStatus} */ (post.status))
        ) {
          return false;
        }
        if (hasDraftOnly && !hasStagedDraft(post)) {
          return false;
        }
        if (
          excludeFromRssFilter !== undefined &&
          Boolean(post.excludeFromRss) !== excludeFromRssFilter
        ) {
          return false;
        }
        if (
          tagFilter &&
          !(post.tags ?? []).some((t) => t.toLowerCase() === tagFilter)
        ) {
          return false;
        }
        if (searchFilter) {
          const hay = [
            post.title,
            post.draft?.title ?? "",
            post.slug,
            post.summary ?? "",
            post.body,
            post.draft?.body ?? "",
          ]
            .join("\n")
            .toLowerCase();
          if (!hay.includes(searchFilter)) return false;
        }
        return true;
      });

      const sliced = filtered.slice(
        offsetRaw,
        limitRaw !== undefined ? offsetRaw + limitRaw : undefined,
      );
      const summaries = sliced.map(summarizePostItem);
      if (jsonMode) {
        emitJson({
          ok: true,
          total: filtered.length,
          count: summaries.length,
          posts: summaries,
        });
      } else {
        stdout(formatListTable(summaries));
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // get <ref>
    // ------------------------------------------------------------------
    if (command === "get") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} get <ref>`, 400);
      }
      let post = await client.resolvePost(ref);
      const showingDraft = Boolean(flags.draft && hasStagedDraft(post));
      if (showingDraft) {
        post = overlayDraft(post);
      }
      const localeFlag =
        typeof flags.locale === "string" ? flags.locale.trim() : undefined;
      if (localeFlag) {
        post = applyLocale(post, localeFlag);
      }

      const enriched = enrichPost(post);
      const bodyOnly = Boolean(flags["body-only"] || flags.body === true);
      if (jsonMode) {
        emitJson({
          ok: true,
          ...(localeFlag ? { activeLocale: localeFlag } : {}),
          ...(flags.draft ? { showingDraft } : {}),
          post: enriched,
        });
      } else if (flags.raw) {
        if (
          conn.provider === "wechat" &&
          typeof (/** @type {any} */ (enriched).wechatHtml) === "string"
        ) {
          const rawWechatHtml = /** @type {any} */ (enriched).wechatHtml;
          stdout(rawWechatHtml.endsWith("\n") ? rawWechatHtml : `${rawWechatHtml}\n`);
        } else {
          stdout(formatPostMarkdown(enriched, { inlineBibliography: true }));
        }
      } else if (bodyOnly) {
        const bodyText = enriched.body ?? "";
        stdout(bodyText.endsWith("\n") ? bodyText : `${bodyText}\n`);
      } else {
        stdout(formatPostDetailText(enriched));
      }
      return 0;
    }

    // Shared input reader for `create`, `update`, `publish`, and `draft save`
    const readInputPatch = async () => {
      /** @type {Record<string, unknown>} */
      const patch = {};
      let sourceDir = cwd;
      let usedStdin = false;

      if (flags["stdin-json"]) {
        usedStdin = true;
        Object.assign(patch, parseJsonInput(await readStdin(), "stdin"));
      }
      if (typeof flags["json-file"] === "string") {
        const jsonPath = path.resolve(cwd, flags["json-file"]);
        const rawJson = await readFile(jsonPath, "utf8").catch((err) => {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Cannot read JSON file "${jsonPath}": ${err instanceof Error ? err.message : String(err)}`,
            400,
          );
        });
        Object.assign(patch, parseJsonInput(rawJson, jsonPath));
        sourceDir = path.dirname(jsonPath);
      }
      if (typeof flags.from === "string") {
        const mdPath = path.resolve(cwd, flags.from);
        const rawMd = await readFile(mdPath, "utf8").catch((err) => {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Cannot read Markdown file "${mdPath}": ${err instanceof Error ? err.message : String(err)}`,
            400,
          );
        });
        let extracted;
        try {
          extracted = extractPostFromMarkdown(rawMd);
        } catch (err) {
          throw new ApiError(
            "VALIDATION_ERROR",
            err instanceof Error ? err.message : String(err),
            400,
          );
        }
        if (extracted.title !== undefined) patch.title = extracted.title;
        if (extracted.summary !== undefined) patch.summary = extracted.summary;
        if (extracted.status !== undefined) patch.status = extracted.status;
        if (extracted.excludeFromRss !== undefined) {
          patch.excludeFromRss = extracted.excludeFromRss;
        }
        if (extracted.tags !== undefined) patch.tags = extracted.tags;
        if (extracted.hasPublishedAt) {
          patch.hasPublishedAt = true;
          patch.publishedAt = extracted.publishedAt ?? null;
        }
        if (extracted.bibliography !== undefined) {
          patch.bibliography = extracted.bibliography;
        }
        if (extracted.citationStyle !== undefined) {
          patch.citationStyle = extracted.citationStyle;
        }
        patch.body = extracted.body;
        sourceDir = path.dirname(mdPath);
      }

      if (typeof flags.title === "string") patch.title = flags.title;
      if (typeof flags.summary === "string") patch.summary = flags.summary;
      if (typeof flags.status === "string") patch.status = flags.status;
      const excludeFromRssFlag = readOptionalExcludeFromRssFlag(flags);
      if (excludeFromRssFlag !== undefined) {
        patch.excludeFromRss = excludeFromRssFlag;
      }

      const explicitTags = parseExplicitTagsFlag(flags);
      if (explicitTags !== undefined) patch.tags = explicitTags;
      if (Array.isArray(flags["add-tag"])) patch.addTags = flags["add-tag"];
      if (Array.isArray(flags["remove-tag"])) {
        patch.removeTags = flags["remove-tag"];
      }

      if (typeof flags["body-file"] === "string") {
        if (flags["body-file"] === "-") {
          if (usedStdin) {
            throw new ApiError(
              "USAGE_ERROR",
              "Cannot read both --stdin-json and --body-file - from stdin",
              400,
            );
          }
          patch.body = await readStdin();
        } else {
          const bodyPath = path.resolve(cwd, flags["body-file"]);
          patch.body = await readFile(bodyPath, "utf8").catch((err) => {
            throw new ApiError(
              "VALIDATION_ERROR",
              `Cannot read body file "${bodyPath}": ${err instanceof Error ? err.message : String(err)}`,
              400,
            );
          });
          sourceDir = path.dirname(bodyPath);
        }
      } else if (typeof flags.body === "string") {
        patch.body = flags.body;
      }

      if ("publishedAt" in patch && !("hasPublishedAt" in patch)) {
        patch.hasPublishedAt = true;
      }
      if (typeof flags["published-at"] === "string") {
        patch.hasPublishedAt = true;
        patch.publishedAt = flags["published-at"];
      }
      if (flags["clear-published-at"]) {
        patch.clearPublishedAt = true;
      }

      return { patch, sourceDir };
    };

    const buildWechatMetaFromFlags = (
      /** @type {Record<string, any>} */ baseMeta = {},
    ) => ({
      ...baseMeta,
      ...(typeof flags.author === "string"
        ? { author: flags.author.trim() }
        : {}),
      ...(typeof flags.theme === "string"
        ? { theme: normalizeWechatThemeId(flags.theme) }
        : {}),
      ...(typeof flags.cover === "string"
        ? { coverImage: flags.cover.trim() }
        : {}),
      ...(typeof flags["crop-235"] === "string"
        ? { coverCrop235_1: normalizeWechatCropSpec(flags["crop-235"]) }
        : {}),
      ...(typeof flags["crop-1"] === "string"
        ? { coverCrop1_1: normalizeWechatCropSpec(flags["crop-1"]) }
        : {}),
      ...(typeof flags["source-url"] === "string"
        ? { contentSourceUrl: flags["source-url"].trim() }
        : {}),
    });

    const prepareWechatCliPayload = async (
      /** @type {{ title?: string, summary?: string, body?: string, wechatMeta?: any }} */ articleInput,
      /** @type {string} */ sourceDir,
      /** @type {any} */ existingBinding = null,
    ) =>
      prepareWechatArticleForUpload({
        markdown: String(articleInput.body ?? ""),
        title: String(articleInput.title ?? ""),
        summary: String(articleInput.summary ?? ""),
        wechatMeta: buildWechatMetaFromFlags(articleInput.wechatMeta ?? {}),
        siteDefaults: conn.wechat ?? null,
        baseDir: sourceDir,
        client: /** @type {any} */ (client),
        fetchImpl,
        existingBinding,
        footnoteLinks: !flags["no-footnote-links"],
      });

    const requestedWechatPublishMode = flags["wechat-mass"]
      ? /** @type {const} */ ("mass")
      : flags["wechat-publish"]
        ? /** @type {const} */ ("freepublish")
        : null;

    const assertWechatMassConfirmedIfNeeded = (
      /** @type {"freepublish" | "mass" | null} */ mode,
    ) => {
      if (mode === "mass" && !flags.confirm) {
        throw new ApiError(
          "USAGE_ERROR",
          "微信公众号群发会向全部粉丝发送通知并消耗额度，请同时传入 --confirm 确认执行",
          400,
        );
      }
    };

    const executeWechatPublishAction = async (
      /** @type {string} */ mediaId,
      /** @type {"freepublish" | "mass"} */ mode,
    ) => {
      assertWechatMassConfirmedIfNeeded(mode);
      if (mode === "mass") {
        if (typeof (/** @type {any} */ (client).massSendDraft) !== "function") {
          throw new ApiError(
            "VALIDATION_ERROR",
            "扫码登录模式的微信公众号不支持命令行直接群发，文章已保存至草稿箱，请在 mp.weixin.qq.com 后台确认群发",
            400,
          );
        }
        const rawTagId =
          typeof flags["tag-id"] === "string" ? flags["tag-id"].trim() : "";
        return await /** @type {any} */ (client).massSendDraft(mediaId, {
          isToAll: !rawTagId,
          ...(rawTagId ? { tagId: Number(rawTagId) } : {}),
          sendIgnoreReprint: Boolean(flags["send-ignore-reprint"]),
          ...(typeof flags["client-msg-id"] === "string" &&
          flags["client-msg-id"].trim()
            ? { clientMsgId: flags["client-msg-id"].trim() }
            : {}),
        });
      }
      if (typeof (/** @type {any} */ (client).publishDraft) !== "function") {
        throw new ApiError(
          "VALIDATION_ERROR",
          "扫码登录模式的微信公众号不支持命令行直接发表，文章已保存至草稿箱，请在 mp.weixin.qq.com 后台确认发表",
          400,
        );
      }
      return await /** @type {any} */ (client).publishDraft(mediaId);
    };

    const applyWechatPublishToSavedPost = (
      /** @type {any} */ basePost,
      /** @type {any} */ wechatPublish,
    ) => {
      if (!wechatPublish) return basePost;
      const now = basePost.updatedAt || new Date().toISOString();
      if (wechatPublish.mode === "mass") {
        return {
          ...basePost,
          id: wechatPublish.msgId ? `mass:${wechatPublish.msgId}` : basePost.id,
          status: "published",
          publishedAt: now,
        };
      }
      return {
        ...basePost,
        ...(wechatPublish.articleId
          ? { id: `pub:${wechatPublish.articleId}` }
          : wechatPublish.publishId
            ? { id: `pub-pending:${wechatPublish.publishId}` }
            : {}),
        status: "published",
        publishedAt: now,
        ...(wechatPublish.articleUrl
          ? { publicPath: wechatPublish.articleUrl }
          : {}),
      };
    };

    const formatWechatPublishNote = (/** @type {any} */ wp) => {
      if (!wp) return "";
      if (wp.mode === "mass") {
        return ` [wechat-mass msgId=${wp.msgId || "-"}]`;
      }
      return ` [wechat-${wp.publishState || "pending"} publishId=${wp.publishId || "-"}${wp.articleUrl ? ` -> ${wp.articleUrl}` : ""}]`;
    };

    const resolvePatchImages = async (
      /** @type {Record<string, unknown>} */ patch,
      /** @type {string} */ sourceDir,
      /** @type {string | undefined} */ fallbackBody,
    ) => {
      if (conn.provider === "wechat" || !flags["upload-images"]) {
        return /** @type {{ rawPath: string, file: string, url: string }[]} */ ([]);
      }
      const targetBody =
        typeof patch.body === "string" ? patch.body : fallbackBody;
      if (typeof targetBody !== "string") return [];
      const processed = await processLocalImages(
        targetBody,
        sourceDir,
        client,
        { dryRun },
      );
      if (processed.uploads.length > 0 || typeof patch.body === "string") {
        patch.body = processed.body;
      }
      return processed.uploads;
    };

    const handleSetLiveStatus = async (
      /** @type {string} */ ref,
      /** @type {"published" | "hidden"} */ targetStatus,
    ) => {
      const isHide = targetStatus === "hidden";
      const verb = isHide ? "hide" : "publish";
      const pastVerb = isHide ? "Hidden" : "Published";
      const existing = await client.resolvePost(ref);
      await assertNoDirtyStudioConflict(existing.id ?? "");
      const staged = hasStagedDraft(existing);
      const base = overlayDraft(existing);
      const { patch, sourceDir } = await readInputPatch();
      if ("status" in patch && patch.status !== targetStatus) {
        throw new ApiError(
          "USAGE_ERROR",
          `Cannot override --status away from ${targetStatus} during ${verb}`,
          400,
        );
      }
      const uploads = await resolvePatchImages(patch, sourceDir, base.body);
      const payload = buildUpdatePayload(base, {
        ...patch,
        status: targetStatus,
      });
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: verb,
          id: existing.id,
          slug: existing.slug,
          appliedStagedDraft: staged,
          payload,
          uploads,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would ${verb} post ${existing.id} (${existing.slug}${staged ? ", promoting staged draft" : ""}).\n`,
          );
        }
        return 0;
      }

      let saved;
      let wechatPublish = null;
      if (conn.provider === "wechat") {
        if (targetStatus !== "published") {
          throw new ApiError(
            "USAGE_ERROR",
            "WeChat Official Account does not support hidden status",
            400,
          );
        }
        const wxPublishMode = flags["wechat-mass"] ? "mass" : "freepublish";
        assertWechatMassConfirmedIfNeeded(wxPublishMode);
        const hasContentPatch = Boolean(
          Object.keys(patch).some((k) => k !== "status") ||
            typeof flags.author === "string" ||
            typeof flags.theme === "string" ||
            typeof flags.cover === "string" ||
            typeof flags["source-url"] === "string",
        );
        let targetId = existing.id ?? "";
        if (hasContentPatch) {
          const prepared = await prepareWechatCliPayload(
            {
              title: payload.title,
              summary: payload.summary,
              body: payload.body,
              wechatMeta: /** @type {any} */ (existing).wechatMeta,
            },
            sourceDir,
            /** @type {any} */ (existing).wechatMeta,
          );
          saved = await client.updatePost(targetId, {
            ...payload,
            wechatArticle: prepared.article,
          });
          targetId = saved.id ?? targetId;
        } else {
          saved = existing;
        }
        wechatPublish = await executeWechatPublishAction(
          targetId,
          wxPublishMode,
        );
        saved = applyWechatPublishToSavedPost(saved, wechatPublish);
      } else {
        saved = await client.updatePost(existing.id ?? "", payload);
      }

      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) {
        emitJson({
          ok: true,
          post: enriched,
          appliedStagedDraft: staged,
          uploads,
          ...(wechatPublish ? { wechatPublish } : {}),
        });
      } else {
        stdout(
          `${pastVerb} post ${enriched.id} (${enriched.slug})${enriched.publicPath ? ` -> ${enriched.publicPath}` : ""}${formatWechatPublishNote(wechatPublish)}\n`,
        );
      }
      return 0;
    };

    const handlePublish = (/** @type {string} */ ref) =>
      handleSetLiveStatus(ref, "published");

    const handleSaveDraft = async (/** @type {PostRecord} */ existing) => {
      if (existing.status === "archived") {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Archived post ${existing.id} cannot hold a staged draft; run "${CLI_NAME} unpublish ${existing.id}" first.`,
          400,
        );
      }
      const { patch, sourceDir } = await readInputPatch();
      const base = overlayDraft(existing);
      assertIfUnmodifiedSince(base.updatedAt, existing.id ?? "");
      await assertNoDirtyStudioConflict(existing.id ?? "");
      const uploads = await resolvePatchImages(patch, sourceDir, base.body);

      if (isLivePostStatus(existing.status)) {
        const draftPayload = buildDraftPayload(existing, patch);
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "draft-save",
            staged: true,
            id: existing.id,
            slug: existing.slug,
            payload: draftPayload,
            uploads,
          };
          if (jsonMode) emitJson(preview);
          else {
            stdout(
              `[dry-run] Would stage draft changes on published post ${existing.id} (${existing.slug}).\n`,
            );
          }
          return 0;
        }
        const saved = await client.savePostDraft(
          existing.id ?? "",
          draftPayload,
        );
        const enriched = enrichPost(saved);
        await syncLocalMirrorAfterRemoteMutation({
          savedPost: enriched,
          previousRemotePost: existing,
        });
        if (jsonMode) {
          emitJson({
            ok: true,
            staged: true,
            post: enriched,
            uploads,
          });
        } else {
          stdout(
            enriched.hasDraft
              ? `Staged draft on published post ${enriched.id} (${enriched.slug}).\n`
              : `Draft matches live post ${enriched.id} (${enriched.slug}); staged draft cleared.\n`,
          );
        }
        return 0;
      }

      const payload = buildUpdatePayload(existing, {
        ...patch,
        status: "draft",
      });
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "draft-save",
          staged: false,
          id: existing.id,
          slug: existing.slug,
          payload,
          uploads,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would save draft post ${existing.id} (${existing.slug}).\n`,
          );
        }
        return 0;
      }
      const saved = await client.updatePost(existing.id ?? "", payload);
      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) {
        emitJson({
          ok: true,
          staged: false,
          post: enriched,
          uploads,
        });
      } else {
        stdout(`Saved draft post ${enriched.id} (${enriched.slug}).\n`);
      }
      return 0;
    };

    // ------------------------------------------------------------------
    // create
    // ------------------------------------------------------------------
    if (command === "create") {
      const { patch, sourceDir } = await readInputPatch();
      const uploads = await resolvePatchImages(patch, sourceDir, undefined);

      const payload = buildCreatePayload(patch);
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "create",
          payload,
          uploads,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would create ${payload.status} post "${payload.title || "(untitled)"}" (${uploads.length} image(s)).\n`,
          );
        }
        return 0;
      }

      let saved;
      let wechatPublish = null;
      if (conn.provider === "wechat") {
        assertWechatMassConfirmedIfNeeded(requestedWechatPublishMode);
        const prepared = await prepareWechatCliPayload(
          {
            title: payload.title,
            summary: payload.summary,
            body: payload.body,
          },
          sourceDir,
        );
        saved = await client.createPost({
          ...payload,
          wechatArticle: prepared.article,
        });
        if (requestedWechatPublishMode && saved.id) {
          wechatPublish = await executeWechatPublishAction(
            saved.id,
            requestedWechatPublishMode,
          );
          saved = applyWechatPublishToSavedPost(saved, wechatPublish);
        }
      } else {
        saved = await client.createPost(payload);
      }

      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        createMirrorIfMissing: true,
      });
      if (jsonMode) {
        emitJson({
          ok: true,
          post: enriched,
          uploads,
          ...(wechatPublish ? { wechatPublish } : {}),
        });
      } else {
        stdout(
          `Created ${enriched.status} post ${enriched.id} (${enriched.slug})${enriched.publicPath ? ` -> ${enriched.publicPath}` : ""}${formatWechatPublishNote(wechatPublish)}\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // update <ref>
    // ------------------------------------------------------------------
    if (command === "update") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} update <ref>`, 400);
      }
      if (flags.draft) {
        if (
          typeof flags.status === "string" &&
          flags.status.trim() !== "draft"
        ) {
          throw new ApiError(
            "USAGE_ERROR",
            'Cannot combine --draft with --status other than "draft"',
            400,
          );
        }
        const existing = await client.resolvePost(ref);
        return await handleSaveDraft(existing);
      }

      const existing = await client.resolvePost(ref);
      assertIfUnmodifiedSince(existing.updatedAt, existing.id ?? ref);
      await assertNoDirtyStudioConflict(existing.id ?? "");
      const { patch, sourceDir } = await readInputPatch();
      const uploads = await resolvePatchImages(patch, sourceDir, existing.body);

      const payload = buildUpdatePayload(existing, patch);
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "update",
          id: existing.id,
          slug: existing.slug,
          payload,
          uploads,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would update post ${existing.id} (${existing.slug}, status=${payload.status}).\n`,
          );
        }
        return 0;
      }

      let saved;
      let wechatPublish = null;
      if (conn.provider === "wechat") {
        assertWechatMassConfirmedIfNeeded(requestedWechatPublishMode);
        const prepared = await prepareWechatCliPayload(
          {
            title: payload.title,
            summary: payload.summary,
            body: payload.body,
            wechatMeta: /** @type {any} */ (existing).wechatMeta,
          },
          sourceDir,
          /** @type {any} */ (existing).wechatMeta,
        );
        saved = await client.updatePost(existing.id ?? "", {
          ...payload,
          wechatArticle: prepared.article,
        });
        if (requestedWechatPublishMode && saved.id) {
          wechatPublish = await executeWechatPublishAction(
            saved.id,
            requestedWechatPublishMode,
          );
          saved = applyWechatPublishToSavedPost(saved, wechatPublish);
        }
      } else {
        saved = await client.updatePost(existing.id ?? "", payload);
      }

      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) {
        emitJson({
          ok: true,
          post: enriched,
          uploads,
          ...(wechatPublish ? { wechatPublish } : {}),
        });
      } else {
        stdout(
          `Updated post ${enriched.id} (${enriched.slug}, status=${enriched.status})${formatWechatPublishNote(wechatPublish)}.\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // publish <ref>
    // ------------------------------------------------------------------
    if (command === "publish") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} publish <ref>`, 400);
      }
      return await handlePublish(ref);
    }

    // ------------------------------------------------------------------
    // hide <ref>
    // ------------------------------------------------------------------
    if (command === "hide") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} hide <ref>`, 400);
      }
      return await handleSetLiveStatus(ref, "hidden");
    }

    // ------------------------------------------------------------------
    // unpublish <ref>
    // ------------------------------------------------------------------
    if (command === "unpublish") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} unpublish <ref>`, 400);
      }
      const existing = await client.resolvePost(ref);
      await assertNoDirtyStudioConflict(existing.id ?? "");
      const staged = hasStagedDraft(existing);
      const base = overlayDraft(existing);
      const payload = buildUpdatePayload(base, { status: "draft" });
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "unpublish",
          id: existing.id,
          slug: existing.slug,
          appliedStagedDraft: staged,
          payload,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would revert post ${existing.id} (${existing.slug}) to draft.\n`,
          );
        }
        return 0;
      }
      const saved = await client.updatePost(existing.id ?? "", payload);
      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) {
        emitJson({
          ok: true,
          post: enriched,
          appliedStagedDraft: staged,
        });
      } else {
        stdout(`Reverted post ${enriched.id} (${enriched.slug}) to draft.\n`);
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // draft <show|save|publish|discard> <ref>
    // ------------------------------------------------------------------
    if (command === "draft") {
      const sub = positionals[0];
      const ref = positionals[1];
      if (!sub || !["show", "save", "publish", "discard"].includes(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} draft <show|save|publish|discard> <ref>`,
          400,
        );
      }
      if (!ref) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} draft ${sub} <ref>`,
          400,
        );
      }

      if (sub === "publish") {
        return await handlePublish(ref);
      }

      const existing = await client.resolvePost(ref);
      if (sub === "show") {
        const hasDraft = hasStagedDraft(existing);
        const working = overlayDraft(existing);
        const enriched = enrichPost(working);
        const bodyOnly = Boolean(flags["body-only"] || flags.body === true);
        if (jsonMode) {
          emitJson({
            ok: true,
            hasDraft,
            status: existing.status,
            post: enriched,
          });
        } else if (flags.raw) {
          stdout(formatPostMarkdown(enriched));
        } else if (bodyOnly) {
          const bodyText = enriched.body ?? "";
          stdout(bodyText.endsWith("\n") ? bodyText : `${bodyText}\n`);
        } else {
          stdout(formatPostDetailText(enriched));
        }
        return 0;
      }

      if (sub === "save") {
        return await handleSaveDraft(existing);
      }

      if (!isLivePostStatus(existing.status)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Post ${existing.id} is "${existing.status}"; staged draft discard applies only to published or hidden posts.`,
          400,
        );
      }
      await assertNoDirtyStudioConflict(existing.id ?? "");
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "draft-discard",
          id: existing.id,
          slug: existing.slug,
          hadDraft: hasStagedDraft(existing),
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would discard staged draft for ${existing.id} (${existing.slug}).\n`,
          );
        }
        return 0;
      }
      const saved = await client.discardPostDraft(existing.id ?? "");
      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) emitJson({ ok: true, post: enriched });
      else {
        stdout(
          `Discarded staged draft for ${enriched.id} (${enriched.slug}).\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // archive <ref>
    // ------------------------------------------------------------------
    if (command === "archive") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} archive <ref>`, 400);
      }
      const existing = await client.resolvePost(ref);
      await assertNoDirtyStudioConflict(existing.id ?? "");
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "archive",
          id: existing.id,
          slug: existing.slug,
          title: existing.title,
        };
        if (jsonMode) emitJson(preview);
        else
          stdout(
            `[dry-run] Would archive post ${existing.id} (${existing.slug}).\n`,
          );
        return 0;
      }
      const result = await client.archivePost(existing.id ?? "");
      await notifyStudioRefreshBestEffort();
      if (jsonMode) emitJson(result);
      else stdout(`Archived post ${result.id} (${existing.slug}).\n`);
      return 0;
    }

    // ------------------------------------------------------------------
    // translations <get|set> <ref>
    // ------------------------------------------------------------------
    if (command === "translations") {
      const sub = positionals[0];
      const ref = positionals[1];
      if (!sub || !ref || !["get", "set"].includes(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} translations <get|set> <ref>`,
          400,
        );
      }
      const existing = await client.resolvePost(ref);
      if (sub === "get") {
        const result = {
          ok: true,
          id: existing.id,
          slug: existing.slug,
          sourceLocale: existing.sourceLocale ?? null,
          summary: existing.summary ?? "",
          translations: existing.translations ?? null,
        };
        if (jsonMode) {
          emitJson(result);
        } else {
          stdout(
            `${existing.id} (${existing.slug}) sourceLocale=${result.sourceLocale ?? "-"}\n`,
          );
          if (result.summary) stdout(`summary: ${result.summary}\n`);
          const locs = Object.keys(existing.translations ?? {});
          stdout(
            `translations: ${locs.length > 0 ? locs.join(", ") : "(none)"}\n`,
          );
        }
        return 0;
      }

      if (!flags["stdin-json"] && typeof flags["json-file"] !== "string") {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} translations set <ref> --stdin-json | --json-file <path>`,
          400,
        );
      }
      const { patch } = await readInputPatch();
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "translations-set",
          id: existing.id,
          slug: existing.slug,
          payload: patch,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would update translations for post ${existing.id} (${existing.slug}).\n`,
          );
        }
        return 0;
      }
      const saved = await client.updatePostTranslations(
        existing.id ?? "",
        patch,
      );
      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) emitJson({ ok: true, post: enriched });
      else {
        stdout(
          `Updated translations for ${enriched.id} (${enriched.slug}).\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // upload <file...>
    // ------------------------------------------------------------------
    if (command === "upload") {
      const uploadTargets =
        positionals.length > 0
          ? positionals
          : typeof flags.cover === "string" && flags.cover.trim()
            ? [flags.cover.trim()]
            : [];
      if (uploadTargets.length === 0) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} upload <file...>`,
          400,
        );
      }
      const asWechatThumb =
        conn.provider === "wechat" &&
        Boolean(flags.thumb || typeof flags.cover === "string");
      /** @type {{ file: string, url: string, mediaId?: string, markdown: string }[]} */
      const uploads = [];
      for (const relFile of uploadTargets) {
        const absPath = path.resolve(cwd, relFile);
        const name = path.basename(absPath);
        if (dryRun) {
          let buf;
          try {
            buf = await readFile(absPath);
          } catch (err) {
            throw new ApiError(
              "VALIDATION_ERROR",
              `Cannot read image "${absPath}": ${err instanceof Error ? err.message : String(err)}`,
              400,
            );
          }
          if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
            throw new ApiError(
              "VALIDATION_ERROR",
              `Image "${absPath}" size (${buf.length} bytes) exceeds limits`,
              413,
            );
          }
          if (!detectImageMime(buf)) {
            throw new ApiError(
              "VALIDATION_ERROR",
              `Unsupported image format for "${absPath}"`,
              415,
            );
          }
          const url = `<pending-upload:${name}>`;
          uploads.push({ file: absPath, url, markdown: `![${name}](${url})` });
        } else if (asWechatThumb) {
          const res = await /** @type {any} */ (client).uploadThumbImage(
            absPath,
          );
          uploads.push({
            file: absPath,
            url: res.url || `wechat-media://${res.mediaId}`,
            mediaId: res.mediaId,
            markdown: `![${name}](${res.url || `wechat-media://${res.mediaId}`})`,
          });
        } else {
          const { url } = await client.uploadImage(absPath);
          uploads.push({ file: absPath, url, markdown: `![${name}](${url})` });
        }
      }
      if (jsonMode) {
        emitJson({ ok: true, ...(dryRun ? { dryRun: true } : {}), uploads });
      } else {
        for (const item of uploads) {
          stdout(
            `${item.mediaId ? `${item.mediaId}  ` : ""}${item.url}  ${item.markdown}\n`,
          );
        }
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // pull [ref]
    // ------------------------------------------------------------------
    if (command === "pull") {
      const ref = positionals[0];
      const pullAll = Boolean(flags.all);
      if (!pullAll && !ref) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} pull <ref> | ${CLI_NAME} pull --all`,
          400,
        );
      }
      const dir = await resolveCliPostDir(conn);
      const hasExplicitDir = Boolean(
        typeof flags.dir === "string" && flags.dir.trim(),
      );
      const hasWorkspaceOverride = Boolean(env.POST_CLI_WORKSPACE?.trim());
      const postLinksPath = resolvePostLinksPath();
      const statusSet = parsePostStatusFilter(
        typeof flags.status === "string" ? flags.status : undefined,
      );

      const targets = pullAll
        ? (await client.listPosts()).filter(
            (p) =>
              !statusSet || statusSet.has(/** @type {PostStatus} */ (p.status)),
          )
        : [await client.resolvePost(ref ?? "")];

      if (!dryRun) {
        await mkdir(dir, { recursive: true });
      }

      const linkedPathByPostId = await loadLinkedPostPathsForSite({
        postLinksPath,
        siteBaseUrl: conn.baseUrl,
        dir,
        allowOutsideDir: !hasExplicitDir && !hasWorkspaceOverride,
      });
      const { existingById, existingFileIdByName } =
        await scanExistingPullDir(dir);

      const usedNames = new Set();
      /** @type {{ id?: string, slug?: string, file: string, bibFile?: string }[]} */
      const written = [];
      /** @type {{ id?: string, slug?: string, file: string, reason: string }[]} */
      const skipped = [];

      const writePostWithSidecarBib = (
        /** @type {string} */ mdPath,
        /** @type {PostRecord} */ post,
      ) => writeSidecarPostFile(mdPath, post, { markSynced: true });

      /** @type {PostRecord[]} */
      const pulledPosts = [];

      for (const rawPost of targets) {
        const post =
          /** @type {any} */ (rawPost).metadataOnly && rawPost.id
            ? await client.getPost(rawPost.id)
            : rawPost;
        const effective = flags.draft ? overlayDraft(post) : unpackCitations(post);
        const postId =
          typeof effective.id === "string" && effective.id.trim()
            ? effective.id.trim()
            : null;
        const expectedSlugFilename = `${sanitizePullSlugBase(effective)}.md`;
        /** @type {string} */
        let filePath;
        if (postId && linkedPathByPostId.has(postId)) {
          filePath = /** @type {string} */ (linkedPathByPostId.get(postId));
          if (path.resolve(path.dirname(filePath)) === path.resolve(dir)) {
            usedNames.add(path.basename(filePath));
          }
        } else if (postId && existingById.has(postId)) {
          const matched = pickExistingMatchById(
            /** @type {Array<{ filePath: string, filename: string, mtimeMs: number }>} */ (
              existingById.get(postId)
            ),
            expectedSlugFilename,
          );
          filePath = matched.filePath;
          usedNames.add(matched.filename);
        } else {
          const reservedNames = new Set(usedNames);
          for (const [name, fileId] of existingFileIdByName.entries()) {
            if (!fileId || fileId !== postId) {
              reservedNames.add(name);
            }
          }
          const filename = pickPullFilename(effective, reservedNames);
          usedNames.add(filename);
          filePath = path.join(dir, filename);
        }
        const exists = await stat(filePath)
          .then(() => true)
          .catch(() => false);
        if (exists && !flags.force) {
          skipped.push({
            id: effective.id,
            slug: effective.slug,
            file: filePath,
            reason: "exists",
          });
          continue;
        }
        /** @type {string | undefined} */
        let bibFile;
        if (!dryRun) {
          await mkdir(path.dirname(filePath), { recursive: true });
          bibFile = await writePostWithSidecarBib(filePath, effective);
          pulledPosts.push(effective);
        } else if (
          typeof effective.bibliography === "string" &&
          effective.bibliography.trim()
        ) {
          bibFile = sidecarBibPathForMarkdown(filePath);
        }
        written.push({
          id: effective.id,
          slug: effective.slug,
          file: filePath,
          ...(bibFile ? { bibFile } : {}),
        });
      }

      if (!dryRun && written.length > 0) {
        if (canAutoSyncLocal()) {
          for (const pulledPost of pulledPosts) {
            if (!pulledPost.id) continue;
            await updateLinkedBindingForSite({
              postLinksPath,
              siteBaseUrl: conn.baseUrl,
              postId: String(pulledPost.id).trim(),
              working: pulledPost,
              savedPost: pulledPost,
            }).catch(() => {});
          }
        }
        await notifyStudioRefreshBestEffort();
      }

      if (jsonMode) {
        emitJson({
          ok: true,
          ...(dryRun ? { dryRun: true } : {}),
          dir,
          written,
          skipped,
        });
      } else {
        for (const item of written) {
          stdout(
            `${dryRun ? "[dry-run] Would pull" : "Pulled"} ${item.slug ?? item.id} -> ${item.file}\n`,
          );
        }
        for (const item of skipped) {
          stdout(`Skipped existing ${item.file} (use --force to overwrite)\n`);
        }
      }
      return 0;
    }

    // Helper shared by `push` and `new --push`
    const writePushedSidecarBundle = async (
      /** @type {string} */ mdPath,
      /** @type {PostRecord} */ post,
    ) => {
      await writeSidecarPostFile(mdPath, post, { markSynced: true });
    };

    const readPostWithSidecarBib = async (/** @type {string} */ absPath) => {
      const raw = await readFile(absPath, "utf8").catch((err) => {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Cannot read file "${absPath}": ${err instanceof Error ? err.message : String(err)}`,
          400,
        );
      });
      let extracted;
      try {
        extracted = extractPostFromMarkdown(raw);
      } catch (err) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `${absPath}: ${err instanceof Error ? err.message : String(err)}`,
          400,
        );
      }
      const bibPath = sidecarBibPathForMarkdown(absPath);
      let rawBib = extracted.bibliography;
      try {
        const sidecarRaw = await readFile(bibPath, "utf8");
        rawBib = sidecarRaw.replace(/\r\n?/g, "\n");
      } catch {
        // Sidecar .bib optional; legacy inline bibliography remains supported.
      }
      return { extracted, rawBib };
    };

    const pushSingleFile = async (/** @type {string} */ absPath) => {
      const { extracted, rawBib } = await readPostWithSidecarBib(absPath);

      let body = extracted.body;
      let uploads =
        /** @type {{ rawPath: string, file: string, url: string }[]} */ ([]);
      if (conn.provider !== "wechat" && flags["upload-images"]) {
        const processed = await processLocalImages(
          body,
          path.dirname(absPath),
          client,
          { dryRun },
        );
        body = processed.body;
        uploads = processed.uploads;
      }

      if (conn.provider === "wechat") {
        assertWechatMassConfirmedIfNeeded(requestedWechatPublishMode);
        const isUpdate = Boolean(extracted.id);
        if (dryRun) {
          return {
            action: isUpdate ? "update" : "create",
            file: absPath,
            ...(extracted.id ? { id: extracted.id } : {}),
            payload: {
              title: extracted.title,
              summary: extracted.summary,
              status: "draft",
              ...(requestedWechatPublishMode
                ? { wechatPublishMode: requestedWechatPublishMode }
                : {}),
            },
            uploads,
          };
        }
        const prepared = await prepareWechatCliPayload(
          {
            title: extracted.title,
            summary: extracted.summary,
            body,
          },
          path.dirname(absPath),
        );
        let saved = isUpdate
          ? await client.updatePost(extracted.id ?? "", {
              title: extracted.title,
              summary: extracted.summary,
              body,
              wechatArticle: prepared.article,
            })
          : await client.createPost({
              title: extracted.title,
              summary: extracted.summary,
              body,
              wechatArticle: prepared.article,
            });
        let wechatPublish = null;
        if (requestedWechatPublishMode && saved.id) {
          wechatPublish = await executeWechatPublishAction(
            saved.id,
            requestedWechatPublishMode,
          );
          saved = applyWechatPublishToSavedPost(saved, wechatPublish);
        }
        const writebackPost = { ...saved, body };
        if (readToggleFlag(flags, "writeback", "no-writeback", true)) {
          await writePushedSidecarBundle(absPath, writebackPost);
        }
        return {
          action: isUpdate ? "update" : "create",
          file: absPath,
          post: enrichPost(writebackPost),
          uploads,
          ...(wechatPublish ? { wechatPublish } : {}),
        };
      }

      if (extracted.id) {
        const existing = await client.getPost(extracted.id);
        await assertNoDirtyStudioConflict(existing.id ?? "");
        const working = flags.draft
          ? overlayDraft(existing)
          : unpackCitations(existing);
        if (
          !flags.force &&
          extracted.updatedAt &&
          working.updatedAt &&
          extracted.updatedAt !== working.updatedAt
        ) {
          throw new ApiError(
            "CONFLICT",
            `Remote post ${existing.id} changed at ${working.updatedAt} (local frontmatter has ${extracted.updatedAt}). Pull first or pass --force.`,
            409,
          );
        }

        const resolvedBib =
          rawBib !== undefined
            ? pruneBibtexForMarkdown(body, rawBib)
            : extractCitedKeysFromMarkdown(body).length === 0 &&
                working?.bibliography
              ? ""
              : undefined;

        if (flags.draft) {
          if (existing.status === "archived") {
            throw new ApiError(
              "VALIDATION_ERROR",
              `Archived post ${existing.id} cannot hold a staged draft; run "${CLI_NAME} unpublish ${existing.id}" first.`,
              400,
            );
          }
          if (isLivePostStatus(existing.status)) {
            const draftPayload = buildDraftPayload(existing, {
              title: extracted.title,
              ...(extracted.summary !== undefined
                ? { summary: extracted.summary }
                : {}),
              body,
              tags: extracted.tags,
              publishedAt: extracted.publishedAt,
              hasPublishedAt: extracted.hasPublishedAt,
              ...(resolvedBib !== undefined
                ? { bibliography: resolvedBib }
                : {}),
              ...(extracted.citationStyle !== undefined
                ? { citationStyle: extracted.citationStyle }
                : {}),
            });
            if (dryRun) {
              return {
                action: "stage-draft",
                file: absPath,
                id: existing.id,
                payload: draftPayload,
                uploads,
              };
            }
            const saved = await client.savePostDraft(
              existing.id ?? "",
              draftPayload,
            );
            const enriched = enrichPost(saved);
            if (readToggleFlag(flags, "writeback", "no-writeback", true)) {
              await writePushedSidecarBundle(absPath, overlayDraft(enriched));
            }
            return {
              action: "stage-draft",
              file: absPath,
              post: enriched,
              uploads,
            };
          }
        }

        const payload = buildUpdatePayload(existing, {
          title: extracted.title,
          summary: extracted.summary,
          body,
          status: flags.draft ? "draft" : extracted.status,
          ...(extracted.excludeFromRss !== undefined
            ? { excludeFromRss: extracted.excludeFromRss }
            : {}),
          tags: extracted.tags,
          publishedAt: extracted.publishedAt,
          hasPublishedAt: extracted.hasPublishedAt,
          ...(resolvedBib !== undefined ? { bibliography: resolvedBib } : {}),
          ...(extracted.citationStyle !== undefined
            ? { citationStyle: extracted.citationStyle }
            : {}),
        });
        if (dryRun) {
          return {
            action: "update",
            file: absPath,
            id: existing.id,
            payload,
            uploads,
          };
        }
        const saved = await client.updatePost(existing.id ?? "", payload);
        if (readToggleFlag(flags, "writeback", "no-writeback", true)) {
          await writePushedSidecarBundle(absPath, saved);
        }
        return {
          action: "update",
          file: absPath,
          post: enrichPost(saved),
          uploads,
        };
      }

      const createBib =
        rawBib !== undefined ? pruneBibtexForMarkdown(body, rawBib) : undefined;
      const payload = buildCreatePayload({
        title: extracted.title,
        summary: extracted.summary,
        body,
        status: flags.draft ? "draft" : (extracted.status ?? "draft"),
        ...(extracted.excludeFromRss !== undefined
          ? { excludeFromRss: extracted.excludeFromRss }
          : {}),
        tags: extracted.tags ?? [],
        publishedAt: extracted.publishedAt,
        ...(createBib ? { bibliography: createBib } : {}),
        ...(extracted.citationStyle !== undefined
          ? { citationStyle: extracted.citationStyle }
          : {}),
      });
      if (dryRun) {
        return {
          action: "create",
          file: absPath,
          payload,
          uploads,
        };
      }
      const saved = await client.createPost(payload);
      if (readToggleFlag(flags, "writeback", "no-writeback", true)) {
        await writePushedSidecarBundle(absPath, saved);
      }
      return {
        action: "create",
        file: absPath,
        post: enrichPost(saved),
        uploads,
      };
    };

    // ------------------------------------------------------------------
    // push <file...>
    // ------------------------------------------------------------------
    if (command === "push") {
      if (positionals.length === 0) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} push <file...>`, 400);
      }
      const results = [];
      for (const relFile of positionals) {
        results.push(await pushSingleFile(path.resolve(cwd, relFile)));
      }
      if (!dryRun) {
        for (const item of results) {
          if (item.post) {
            await syncLocalMirrorAfterRemoteMutation({
              savedPost: item.post,
              skipPath: item.file,
              skipNotify: true,
            });
          }
        }
        await notifyStudioRefreshBestEffort();
      }
      if (jsonMode) {
        emitJson({ ok: true, ...(dryRun ? { dryRun: true } : {}), results });
      } else {
        for (const item of results) {
          if (dryRun) {
            stdout(
              `[dry-run] Would ${item.action} from ${item.file} (${item.uploads.length} image(s)).\n`,
            );
          } else if (item.post) {
            stdout(
              `Pushed (${item.action}) ${item.post.id} (${item.post.slug}) <- ${item.file}${formatWechatPublishNote(item.wechatPublish)}\n`,
            );
          }
        }
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // edit <ref>
    // ------------------------------------------------------------------
    if (command === "edit") {
      const ref = positionals[0];
      if (!ref) {
        throw new ApiError("USAGE_ERROR", `Usage: ${CLI_NAME} edit <ref>`, 400);
      }
      const existing = await client.resolvePost(ref);
      const editorCmd =
        (typeof flags.editor === "string" && flags.editor.trim()) ||
        env.VISUAL?.trim() ||
        env.EDITOR?.trim() ||
        "vi";

      const tmpPath = path.join(
        os.tmpdir(),
        `${CLI_NAME}-post-${existing.id ?? "draft"}-${Date.now()}.md`,
      );
      const originalText = formatPostMarkdown(existing, {
        inlineBibliography: true,
      });
      await writeFile(tmpPath, originalText, "utf8");

      try {
        await openEditor(editorCmd, tmpPath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          errorExitCode(err) === 2 ? "USAGE_ERROR" : "VALIDATION_ERROR",
          `${msg} (draft kept at ${tmpPath})`,
          400,
        );
      }

      const editedText = await readFile(tmpPath, "utf8");
      if (editedText === originalText) {
        await unlink(tmpPath).catch(() => {});
        if (jsonMode) {
          emitJson({
            ok: true,
            changed: false,
            id: existing.id,
            slug: existing.slug,
          });
        } else {
          stdout("No changes made.\n");
        }
        return 0;
      }

      let extracted;
      try {
        extracted = extractPostFromMarkdown(editedText);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          "VALIDATION_ERROR",
          `${msg} (edited file kept at ${tmpPath})`,
          400,
        );
      }

      let body = extracted.body;
      let uploads =
        /** @type {{ rawPath: string, file: string, url: string }[]} */ ([]);
      if (flags["upload-images"]) {
        try {
          const processed = await processLocalImages(body, cwd, client, {
            dryRun,
          });
          body = processed.body;
          uploads = processed.uploads;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new ApiError(
            "VALIDATION_ERROR",
            `${msg} (edited file kept at ${tmpPath})`,
            err instanceof ApiError ? err.status : 400,
          );
        }
      }

      let payload;
      try {
        payload = buildUpdatePayload(existing, {
          title: extracted.title,
          summary: extracted.summary,
          body,
          status: extracted.status,
          tags: extracted.tags,
          publishedAt: extracted.publishedAt,
          hasPublishedAt: extracted.hasPublishedAt,
          ...(extracted.bibliography !== undefined
            ? { bibliography: extracted.bibliography }
            : {}),
          ...(extracted.citationStyle !== undefined
            ? { citationStyle: extracted.citationStyle }
            : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          "VALIDATION_ERROR",
          `${msg} (edited file kept at ${tmpPath})`,
          400,
        );
      }

      const existingUnpacked = unpackCitations(existing);
      const existingPackedBody = embedCitationFrontmatter(
        existingUnpacked.body ?? "",
        {
          bibliography: existingUnpacked.bibliography ?? null,
          citationStyle: existingUnpacked.citationStyle ?? null,
        },
      );
      const unchanged =
        uploads.length === 0 &&
        payload.title === existing.title &&
        payload.summary === (existing.summary ?? "") &&
        payload.body.trimEnd() === existingPackedBody.trimEnd() &&
        payload.status === existing.status &&
        JSON.stringify(payload.tags) === JSON.stringify(existing.tags ?? []) &&
        (payload.publishedAt ?? null) === (existing.publishedAt ?? null);

      if (unchanged) {
        await unlink(tmpPath).catch(() => {});
        if (jsonMode) {
          emitJson({
            ok: true,
            changed: false,
            id: existing.id,
            slug: existing.slug,
          });
        } else {
          stdout("No effective changes.\n");
        }
        return 0;
      }

      if (dryRun) {
        await unlink(tmpPath).catch(() => {});
        if (jsonMode) {
          emitJson({
            ok: true,
            dryRun: true,
            changed: true,
            id: existing.id,
            payload,
            uploads,
          });
        } else {
          stdout(
            `[dry-run] Would update post ${existing.id} (${existing.slug}) from editor.\n`,
          );
        }
        return 0;
      }

      const saved = await client.updatePost(existing.id ?? "", payload);
      await unlink(tmpPath).catch(() => {});

      const enriched = enrichPost(saved);
      await syncLocalMirrorAfterRemoteMutation({
        savedPost: enriched,
        previousRemotePost: existing,
      });
      if (jsonMode) {
        emitJson({ ok: true, changed: true, post: enriched, uploads });
      } else {
        stdout(`Saved edits to ${enriched.id} (${enriched.slug}).\n`);
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // new [file]
    // ------------------------------------------------------------------
    if (command === "new") {
      const title =
        typeof flags.title === "string" && flags.title.trim()
          ? flags.title.trim()
          : "Untitled draft";
      const summary =
        typeof flags.summary === "string" ? flags.summary.trim() : "";
      const status = /** @type {PostStatus} */ (
        typeof flags.status === "string" ? flags.status.trim() : "draft"
      );
      if (!POST_STATUSES.includes(status)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Invalid --status "${status}"; expected ${POST_STATUSES.join(", ")}`,
          400,
        );
      }
      const tags = parseExplicitTagsFlag(flags) ?? [];
      const body = typeof flags.body === "string" ? flags.body : `# ${title}\n`;

      const dir = await resolveCliPostDir(conn);
      const argFile = positionals[0];
      const targetPath = argFile
        ? !argFile.includes("/") && !argFile.includes("\\")
          ? path.join(dir, argFile)
          : path.resolve(cwd, argFile)
        : path.join(dir, `${postTitleSlug(title)}.md`);

      const exists = await stat(targetPath)
        .then(() => true)
        .catch(() => false);
      if (exists && !flags.force) {
        throw new ApiError(
          "CONFLICT",
          `File already exists: ${targetPath} (use --force to overwrite)`,
          409,
        );
      }

      const content = formatPostMarkdown({
        title,
        summary,
        status,
        tags,
        publishedAt: null,
        body,
      });

      if (dryRun) {
        if (jsonMode) {
          emitJson({
            ok: true,
            dryRun: true,
            file: targetPath,
            push: Boolean(flags.push),
            content,
          });
        } else {
          stdout(`[dry-run] Would create draft file ${targetPath}.\n`);
        }
        return 0;
      }

      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, content, "utf8");

      if (flags.edit) {
        const editorCmd =
          (typeof flags.editor === "string" && flags.editor.trim()) ||
          env.VISUAL?.trim() ||
          env.EDITOR?.trim() ||
          "vi";
        await openEditor(editorCmd, targetPath);
      }

      let pushedPost =
        /** @type {ReturnType<typeof enrichPost> | undefined} */ (undefined);
      if (flags.push) {
        const pushed = await pushSingleFile(targetPath);
        pushedPost = pushed.post;
        if (pushedPost) {
          await syncLocalMirrorAfterRemoteMutation({
            savedPost: pushedPost,
            skipPath: targetPath,
          });
        }
      }

      if (jsonMode) {
        emitJson({
          ok: true,
          file: targetPath,
          pushed: Boolean(flags.push),
          ...(pushedPost ? { post: pushedPost } : {}),
        });
      } else {
        stdout(
          `Created ${targetPath}${pushedPost ? ` and pushed as ${pushedPost.id} (${pushedPost.slug})` : ""}.\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // comments <list|approve|reject|spam|pending|rules> [id|subcmd]
    // ------------------------------------------------------------------
    if (command === "comments") {
      const sub = positionals[0];
      const actionMap = /** @type {const} */ ({
        approve: "approved",
        reject: "rejected",
        spam: "spam",
        pending: "pending",
      });
      if (!sub || (sub !== "list" && sub !== "rules" && !(sub in actionMap))) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} comments <list|approve|reject|spam|pending|rules> [id|subcmd]`,
          400,
        );
      }

      if (sub === "rules") {
        const ruleAction = positionals[1];
        if (!ruleAction || !["list", "add", "delete"].includes(ruleAction)) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} comments rules <list|add|delete>`,
            400,
          );
        }
        if (ruleAction === "list") {
          const items = await client.listCommentSpamRules();
          if (jsonMode) emitJson({ ok: true, items });
          else {
            if (items.length === 0) stdout("No comment spam rules found.\n");
            for (const item of items) {
              stdout(
                `${String(item.id ?? "-")}  ${String(item.kind ?? "").padEnd(6)}  ${String(item.value ?? "")}\n`,
              );
            }
          }
          return 0;
        }
        if (ruleAction === "add") {
          const kind = typeof flags.kind === "string" ? flags.kind.trim() : "";
          const value =
            typeof flags.value === "string" ? flags.value.trim() : "";
          if ((kind !== "email" && kind !== "domain") || !value) {
            throw new ApiError(
              "USAGE_ERROR",
              `Usage: ${CLI_NAME} comments rules add --kind <email|domain> --value <val> [--apply]`,
              400,
            );
          }
          const applyExisting = Boolean(flags.apply);
          if (dryRun) {
            const preview = {
              ok: true,
              dryRun: true,
              action: "comment-spam-rule-add",
              payload: { kind, value, applyExisting },
            };
            if (jsonMode) emitJson(preview);
            else {
              stdout(
                `[dry-run] Would add ${kind} spam rule "${value}"${applyExisting ? " and sweep unapproved comments" : ""}.\n`,
              );
            }
            return 0;
          }
          const res = await client.createCommentSpamRule({
            kind,
            value,
            applyExisting,
          });
          if (jsonMode) emitJson(res);
          else {
            const extra =
              res.cascadedCount > 0
                ? ` (${res.cascadedCount} comment(s) marked as spam)`
                : "";
            stdout(
              `Added spam rule ${String(res.rule?.kind ?? kind)}:${String(res.rule?.value ?? value)}${extra}.\n`,
            );
          }
          return 0;
        }
        const ruleId = positionals[2];
        if (!ruleId) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} comments rules delete <id>`,
            400,
          );
        }
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "comment-spam-rule-delete",
            id: ruleId,
          };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would delete comment spam rule ${ruleId}.\n`);
          return 0;
        }
        const res = await client.deleteCommentSpamRule(ruleId);
        if (jsonMode) emitJson(res);
        else stdout(`Deleted comment spam rule ${res.id}.\n`);
        return 0;
      }

      if (sub === "list") {
        let page = 1;
        if (typeof flags.page === "string") {
          const parsedPage = Number(flags.page);
          if (!Number.isFinite(parsedPage) || parsedPage < 1) {
            throw new ApiError(
              "USAGE_ERROR",
              "--page must be a positive integer",
              400,
            );
          }
          page = Math.trunc(parsedPage);
        }
        const status = parseCommentStatusFilter(
          typeof flags.status === "string" ? flags.status : undefined,
        );
        const data = await client.listComments({ page, status });
        if (jsonMode) emitJson({ ok: true, ...data });
        else {
          stdout(
            `Comments (${data.mode}, page ${data.page}/${data.totalPages}, total ${data.total}):\n`,
          );
          for (const item of data.items) {
            const postTitle =
              item.post && typeof item.post === "object" && "title" in item.post
                ? String(item.post.title ?? "")
                : "";
            stdout(
              `${String(item.id ?? "-")}  ${String(item.status ?? "").padEnd(8)}  ${String(item.author ?? "")}  ${postTitle ? `[${postTitle}] ` : ""}${String(item.body ?? "").slice(0, 80)}\n`,
            );
          }
        }
        return 0;
      }

      const id = positionals[1];
      if (!id) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} comments ${sub} <id> [--reply <text>]`,
          400,
        );
      }
      const nextStatus = actionMap[/** @type {keyof typeof actionMap} */ (sub)];
      const reply =
        typeof flags.reply === "string" ? flags.reply.trim() : undefined;
      const payload = { status: nextStatus, ...(reply ? { reply } : {}) };
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: `comment-${sub}`,
          id,
          payload,
        };
        if (jsonMode) emitJson(preview);
        else {
          stdout(
            `[dry-run] Would mark comment ${id} as ${nextStatus}${reply ? " with reply" : ""}.\n`,
          );
        }
        return 0;
      }
      const res = await client.moderateComment(id, payload);
      if (jsonMode) emitJson({ id, ...res });
      else {
        const cascaded =
          typeof res.cascadedCount === "number" && res.cascadedCount > 0
            ? `, cascaded ${res.cascadedCount} matching comment(s)`
            : "";
        const rulesAdded =
          Array.isArray(res.addedRules) && res.addedRules.length > 0
            ? `, saved ${res.addedRules.length} spam rule(s)`
            : "";
        stdout(
          `Updated comment ${id} -> ${res.status}${cascaded}${rulesAdded}.\n`,
        );
      }
      return 0;
    }

    // ------------------------------------------------------------------
    // links <list|create|update|delete> [id]
    // ------------------------------------------------------------------
    if (command === "links") {
      const sub = positionals[0];
      if (!sub || !["list", "create", "update", "delete"].includes(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} links <list|create|update|delete> [id]`,
          400,
        );
      }
      if (sub === "list") {
        const items = await client.listLinks();
        if (jsonMode) emitJson({ ok: true, items });
        else {
          if (items.length === 0) stdout("No friend links found.\n");
          for (const item of items) {
            stdout(
              `${String(item.id ?? "-")}  ${item.isActive === false ? "inactive" : "active  "}  sort=${String(item.sort ?? 0)}  ${String(item.name ?? "")}  ${String(item.url ?? "")}\n`,
            );
          }
        }
        return 0;
      }
      if (sub === "delete") {
        const id = positionals[1];
        if (!id) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} links delete <id>`,
            400,
          );
        }
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "link-delete",
            id,
          };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would delete link ${id}.\n`);
          return 0;
        }
        const res = await client.deleteLink(id);
        if (jsonMode) emitJson({ id, ...res });
        else stdout(`Deleted link ${id}.\n`);
        return 0;
      }

      const rawPatch = await readJsonPayloadFlags(flags, cwd, readStdin);
      /** @type {Record<string, unknown>} */
      const patch = { ...rawPatch };
      if (typeof flags.name === "string") patch.name = flags.name.trim();
      if (typeof flags["link-url"] === "string") {
        patch.url = flags["link-url"].trim();
      }
      if (typeof flags.description === "string") {
        patch.description = flags.description.trim() || null;
      }
      if (typeof flags.image === "string") {
        patch.image = flags.image.trim() || null;
      }
      if (typeof flags.sort === "string") {
        const parsedSort = Number(flags.sort);
        if (!Number.isFinite(parsedSort)) {
          throw new ApiError("USAGE_ERROR", "--sort must be a number", 400);
        }
        patch.sort = Math.trunc(parsedSort);
      }
      if (flags.inactive) {
        patch.isActive = false;
      } else if ("active" in flags || "no-active" in flags) {
        patch.isActive = readToggleFlag(flags, "active", "no-active", true);
      }

      if (sub === "create") {
        const name = typeof patch.name === "string" ? patch.name.trim() : "";
        const linkUrl = typeof patch.url === "string" ? patch.url.trim() : "";
        if (!name || !/^https?:\/\//i.test(linkUrl)) {
          throw new ApiError(
            "VALIDATION_ERROR",
            "Link creation requires --name and a valid http(s) --link-url (or JSON { name, url })",
            400,
          );
        }
        const payload = {
          name,
          url: linkUrl,
          description:
            typeof patch.description === "string"
              ? patch.description.trim() || null
              : null,
          image:
            typeof patch.image === "string" ? patch.image.trim() || null : null,
          sort: Number.isFinite(Number(patch.sort)) ? Number(patch.sort) : 0,
          isActive: patch.isActive !== false,
        };
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "link-create",
            payload,
          };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would create link "${payload.name}".\n`);
          return 0;
        }
        const link = await client.createLink(payload);
        if (jsonMode) emitJson({ ok: true, link });
        else stdout(`Created link ${String(link.id ?? "")} (${name}).\n`);
        return 0;
      }

      const id = positionals[1];
      if (!id) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} links update <id> [options]`,
          400,
        );
      }
      const existingList = await client.listLinks();
      const existing = existingList.find((item) => item.id === id);
      if (!existing) {
        throw new ApiError("NOT_FOUND", `Link "${id}" not found`, 404);
      }
      const merged = {
        name: existing.name ?? "",
        url: existing.url ?? "",
        description: existing.description ?? null,
        image: existing.image ?? null,
        sort: existing.sort ?? 0,
        isActive: existing.isActive !== false,
        ...patch,
      };
      const name = typeof merged.name === "string" ? merged.name.trim() : "";
      const linkUrl = typeof merged.url === "string" ? merged.url.trim() : "";
      if (!name || !/^https?:\/\//i.test(linkUrl)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "Updated link requires a non-empty name and valid http(s) url",
          400,
        );
      }
      if (dryRun) {
        const preview = {
          ok: true,
          dryRun: true,
          action: "link-update",
          id,
          payload: merged,
        };
        if (jsonMode) emitJson(preview);
        else stdout(`[dry-run] Would update link ${id} (${name}).\n`);
        return 0;
      }
      const link = await client.updateLink(id, merged);
      if (jsonMode) emitJson({ ok: true, link });
      else stdout(`Updated link ${id} (${name}).\n`);
      return 0;
    }

    // ------------------------------------------------------------------
    // backup <status|list|run|download|delete|restore> [name]
    // ------------------------------------------------------------------
    if (command === "backup" || command === "backups") {
      const sub = positionals[0];
      const allowedSubs = new Set([
        "status",
        "list",
        "ls",
        "run",
        "create",
        "download",
        "delete",
        "rm",
        "restore",
      ]);
      if (!sub || !allowedSubs.has(sub)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} backup <status|list|run|download|delete|restore> [name]`,
          400,
        );
      }

      if (sub === "status") {
        const overview = await client.listBackups();
        const items = Array.isArray(overview.items) ? overview.items : [];
        const latest = items[0] ?? null;
        if (jsonMode) {
          emitJson({ ok: true, ...overview, latest });
        } else {
          const scheduler =
            overview.scheduler && typeof overview.scheduler === "object"
              ? /** @type {Record<string, unknown>} */ (overview.scheduler)
              : {};
          stdout(
            `Configured:     ${overview.configured ? "yes" : "no"}\n` +
              `Bucket:         ${String(overview.bucket ?? "(none)")}\n` +
              `Prefix:         ${String(overview.prefix ?? "backups")}/\n` +
              `Enabled:        ${overview.enabled ? "yes" : "no"}\n` +
              `Cron (UTC):     ${String(overview.cron ?? "-")}\n` +
              `Retention:      ${String(overview.retentionCount ?? 0)}\n` +
              `Scheduler:      ${scheduler.active ? "active" : "inactive"} (${String(scheduler.reason ?? "-")})\n` +
              `Next run (UTC): ${String(scheduler.nextRunAt ?? "-")}\n` +
              `Last run:       ${String(scheduler.lastRunAt ?? "-")} (${String(scheduler.lastRunStatus ?? "-")})\n` +
              `Archives:       ${items.length}\n` +
              `Latest:         ${latest ? `${String(latest.name)} (${String(latest.size)} bytes)` : "(none)"}\n`,
          );
        }
        return 0;
      }

      if (sub === "list" || sub === "ls") {
        let limit;
        if (typeof flags.limit === "string") {
          const parsed = Number.parseInt(flags.limit, 10);
          if (!Number.isFinite(parsed) || parsed < 1) {
            throw new ApiError(
              "USAGE_ERROR",
              "--limit must be a positive integer",
              400,
            );
          }
          limit = parsed;
        }
        const overview = await client.listBackups();
        const allItems = Array.isArray(overview.items) ? overview.items : [];
        const items = limit !== undefined ? allItems.slice(0, limit) : allItems;
        if (jsonMode) {
          emitJson({
            ok: true,
            ...overview,
            items,
            total: allItems.length,
          });
        } else {
          if (!overview.configured) {
            stdout("S3 backup storage is not configured on the server.\n");
            return 0;
          }
          const scheduler =
            overview.scheduler && typeof overview.scheduler === "object"
              ? /** @type {Record<string, unknown>} */ (overview.scheduler)
              : {};
          stdout(
            `Bucket ${String(overview.bucket)} (${String(overview.prefix)}/), cron="${String(overview.cron)}", scheduler=${scheduler.active ? "active" : String(scheduler.reason ?? "inactive")}\n`,
          );
          if (items.length === 0) {
            stdout("No backups found.\n");
          } else {
            for (const item of items) {
              stdout(
                `${String(item.name)}  ${String(item.size)}B  ${String(item.lastModified ?? "-")}\n`,
              );
            }
          }
        }
        return 0;
      }

      if (sub === "run" || sub === "create") {
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "backup-run",
          };
          if (jsonMode) emitJson(preview);
          else stdout("[dry-run] Would trigger manual S3 backup snapshot.\n");
          return 0;
        }
        const res = await client.createBackup();
        if (jsonMode) {
          emitJson(res);
        } else {
          const b =
            res.backup && typeof res.backup === "object"
              ? /** @type {Record<string, unknown>} */ (res.backup)
              : {};
          const prunedCount = Array.isArray(b.pruned) ? b.pruned.length : 0;
          stdout(
            `Created backup ${String(b.name ?? "")} (${String(b.size ?? 0)} bytes, checksum=${String(b.checksum ?? "")}, pruned=${prunedCount}).\n`,
          );
        }
        return 0;
      }

      if (sub === "download") {
        const argName = positionals[1];
        const useLatest = Boolean(flags.latest) || argName === "latest";
        if (!useLatest && !argName) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} backup download <name> | ${CLI_NAME} backup download --latest`,
            400,
          );
        }
        let targetName = argName ?? "";
        if (useLatest) {
          const overview = await client.listBackups();
          const items = Array.isArray(overview.items) ? overview.items : [];
          const first = items[0];
          if (!first || typeof first.name !== "string") {
            throw new ApiError(
              "NOT_FOUND",
              "No backups available to download",
              404,
            );
          }
          targetName = first.name;
        }
        if (!BACKUP_NAME_PATTERN.test(targetName)) {
          throw new ApiError(
            "USAGE_ERROR",
            `Invalid backup archive name "${targetName}"`,
            400,
          );
        }

        const outFlag = typeof flags.out === "string" ? flags.out.trim() : "";
        const dirFlag = typeof flags.dir === "string" ? flags.dir.trim() : "";
        const destPath = outFlag
          ? path.resolve(cwd, outFlag)
          : dirFlag
            ? path.resolve(cwd, dirFlag, targetName)
            : path.resolve(cwd, targetName);

        const exists = await stat(destPath)
          .then(() => true)
          .catch(() => false);
        if (exists && !flags.force) {
          throw new ApiError(
            "CONFLICT",
            `Destination "${destPath}" already exists (pass --force to overwrite)`,
            409,
          );
        }

        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "backup-download",
            name: targetName,
            path: destPath,
          };
          if (jsonMode) emitJson(preview);
          else
            stdout(`[dry-run] Would download ${targetName} -> ${destPath}\n`);
          return 0;
        }

        const downloaded = await client.downloadBackup(targetName);
        const verified = verifyDownloadedBackupBuffer(downloaded.buffer);
        await mkdir(path.dirname(destPath), { recursive: true });
        await writeFile(destPath, downloaded.buffer, { mode: 0o600 });
        await chmod(destPath, 0o600).catch(() => {});

        const result = {
          ok: true,
          name: targetName,
          path: destPath,
          size: downloaded.buffer.length,
          checksum: verified.checksum,
          counts: verified.counts,
        };
        if (jsonMode) emitJson(result);
        else {
          stdout(
            `Downloaded ${targetName} (${downloaded.buffer.length} bytes, checksum=${verified.checksum}) -> ${destPath}\n`,
          );
        }
        return 0;
      }

      if (sub === "delete" || sub === "rm") {
        const name = positionals[1];
        if (!name) {
          throw new ApiError(
            "USAGE_ERROR",
            `Usage: ${CLI_NAME} backup delete <name>`,
            400,
          );
        }
        if (!BACKUP_NAME_PATTERN.test(name)) {
          throw new ApiError(
            "USAGE_ERROR",
            `Invalid backup archive name "${name}"`,
            400,
          );
        }
        if (dryRun) {
          const preview = {
            ok: true,
            dryRun: true,
            action: "backup-delete",
            name,
          };
          if (jsonMode) emitJson(preview);
          else stdout(`[dry-run] Would delete backup ${name}.\n`);
          return 0;
        }
        const res = await client.deleteBackup(name);
        if (jsonMode) emitJson(res);
        else stdout(`Deleted backup ${name} (${String(res.key ?? "")}).\n`);
        return 0;
      }

      const name = positionals[1];
      if (!name) {
        throw new ApiError(
          "USAGE_ERROR",
          `Usage: ${CLI_NAME} backup restore <name> (--confirm | --dry-run)`,
          400,
        );
      }
      if (!BACKUP_NAME_PATTERN.test(name)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Invalid backup archive name "${name}"`,
          400,
        );
      }
      const confirm = Boolean(flags.confirm);
      if (!dryRun && !confirm) {
        throw new ApiError(
          "USAGE_ERROR",
          "Refusing to restore backup without --confirm (pass --dry-run to verify without modifying data)",
          400,
        );
      }

      const res = await client.restoreBackup(
        name,
        dryRun ? { dryRun: true } : { confirm: true },
      );
      if (jsonMode) {
        emitJson(res);
      } else {
        const counts =
          res.counts && typeof res.counts === "object"
            ? /** @type {Record<string, unknown>} */ (res.counts)
            : {};
        const countSummary = `posts=${String(counts.posts ?? 0)}, comments=${String(counts.comments ?? 0)}, friendLinks=${String(counts.friendLinks ?? 0)}, taxonomyTerms=${String(counts.taxonomyTerms ?? 0)}, commentSpamRules=${String(counts.commentSpamRules ?? 0)}`;
        stdout(
          `${dryRun ? "[dry-run] Verified" : "Restored"} ${name} (${countSummary}, checksum=${String(res.checksum ?? "")}).\n`,
        );
      }
      return 0;
    }

    throw new ApiError(
      "USAGE_ERROR",
      `Unknown command "${command}". Run "${CLI_NAME} --help" for usage.`,
      400,
    );
  } catch (error) {
    const code = error instanceof ApiError ? error.code : "SERVER_ERROR";
    const message = error instanceof Error ? error.message : String(error);
    const exitCode = errorExitCode(error);
    if (wantsJsonHint) {
      stderr(
        `${JSON.stringify(
          {
            ok: false,
            error: {
              code,
              message,
              ...(error instanceof ApiError && error.status !== undefined
                ? { status: error.status }
                : {}),
              ...(error instanceof ApiError && error.details !== undefined
                ? { details: error.details }
                : {}),
            },
          },
          null,
          2,
        )}\n`,
      );
    } else {
      stderr(`Error: ${message}\n`);
    }
    return exitCode;
  }
}

export { normalizeBaseUrl };
