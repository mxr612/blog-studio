# Blog Studio Protocol v3 Specification

> Protocol Version: `3` · Min CLI Version: `3.0.0` · Source of truth: [`packages/cli/core/version.json`](../packages/cli/core/version.json)

This specification defines the wire contract implemented by `apps/studio`, `@mxr612/blog-cli`, `@mxr612/blog-sdk`, `@mxr612/blog-sdk/server`, and `mxr612/blog-php-sdk`.

## 1. Versioning & Compatibility Headers

All `/api/admin/*` responses (including `401` and `4xx` errors) emit `Cache-Control: no-store` and version headers:

- Primary headers:
  - `X-Blog-Studio-Cli-Version` (e.g. `3.x.y`)
  - `X-Blog-Studio-Min-Cli-Version` (`3.0.0`)
  - `X-Blog-Studio-Protocol-Version` (`3`)
- Legacy dual headers (when `emitLegacyHeaders` is enabled):
  - `X-Mxr612-Cli-Version`
  - `X-Mxr612-Min-Cli-Version`
  - `X-Mxr612-Protocol-Version`

Clients check both prefixes using `readProtocolHeader` (`@mxr612/blog-cli/brand`) or `readProtocolHeaders` (`@mxr612/blog-sdk`).

## 2. Authentication & Rate Limiting

- **Authentication & Optional Rate Limiting**:
  - **Static Bearer API Token**: `Authorization: Bearer <token>` verified via constant-time equality when configured.
  - **Long-Lived Signed Bearer Key**: `POST /api/admin/login` (`{ username, password }`) returns `Cache-Control: no-store` and a stateless, non-expiring HMAC-SHA256 signed Bearer key in JSON (`{ ok: true, token, tokenType: "Bearer", username, expiresAt: null }`). Format: `bsk1.<userB64Url>.<issuedAtSec>.<nonceHex16>.<sigHex64>` signed over `"bsk1.<userB64Url>.<issuedAtSec>.<nonceHex16>"` using the server's `sessionSecret` (domain-separated from cookies via the `bsk1.` prefix; valid until `sessionSecret` is rotated). Hosts may inject rate limiting via router hooks (`checkRateLimit` / `clearRateLimit`).
  - **Legacy Session Cookie Compatibility**: `POST /api/admin/login` also sets an HMAC-SHA256 signed `admin_session` cookie (7-day TTL, `Max-Age=604800`, `HttpOnly; Path=/`, `SameSite=Strict` in the TypeScript SDK or `SameSite=Lax` in the PHP SDK, and `Secure` over HTTPS) for older clients. Clients prefer JSON `token` when present and fall back to `admin_session` against legacy servers.
  - **Sliding Session Refresh**: When a valid `admin_session` cookie is at least 24 hours old (and still within the 7-day TTL), authenticated non-`401` `/api/admin/*` responses emit a refreshed `Set-Cookie` header (with `Cache-Control: no-store`), and clients persist the newer cookie.
  - **Logout**: `POST /api/admin/logout` clears `admin_session` (clients using stateless `bsk1.` keys remove the key locally; rotating `sessionSecret` revokes all signed keys server-side).

## 3. Site Features & Manifest

- `GET /api/admin/cli/manifest` returns:
  - `version`, `protocolVersion`, `minCliVersion`
  - `features`: `{ posts: boolean, comments: boolean, links: boolean }`
  - `capabilities`: feature-filtered capability identifiers (`posts.*`, `comments.*`, `links.*`, `cli.*`, plus host-optional `backups.*`)
  - `postCount` (optional number, present when `features.posts` is enabled; equals total admin post count so clients can verify connectivity and display counts without downloading `/api/admin/posts`)
  - `bundleSha256`, `skillSha256`, `files` (empty when CLI self-update bundles are not hosted)
- `GET /api/admin/cli/bundle` returns the signed bundle payload or `501` if unhosted (optional in the TypeScript SDK via `cliBundle.files`; always `501` in the PHP SDK).
- Disabled modules return `404`:
  ```json
  {
    "statusCode": 404,
    "statusMessage": "Feature disabled",
    "data": { "code": "FEATURE_DISABLED", "feature": "links" }
  }
  ```

## 4. Posts, Deferred Slugs, Staged Drafts & URLs

- **Statuses**: `draft`, `published`, `hidden` (direct-link only, excluded from public listings & RSS), `archived`.
- **RSS Exclusion (`excludeFromRss`)**: Optional boolean field on posts (default `false`). When `true` on a `published` post, the post stays in public listings, sitemaps, and direct links, while host RSS generators omit it; `hidden` posts remain excluded from listings, sitemaps, search indexing, and RSS regardless of `excludeFromRss`. On `POST /api/admin/posts`, omitted or `null` defaults to `false`; on `PUT /api/admin/posts/:id`, omitting `excludeFromRss` preserves the stored value, `null` resets it to `false`, and non-boolean values return `400`. Toggling `excludeFromRss` alone does not bump `contentUpdatedAt`.
- **Deferred Slugs**: `draft` posts start with `draft-<uuid>`. On first transition to a live status (`published` or `hidden`), the slug resolves to `<title-slug>-<8hex>`.
- **Canonical Public IDs**: 24-hex ObjectIds encode deterministically into 17-character Base58 prefixes via `/api/posts/<base58>-<title-slug>` (or `/api/posts/<slug>` fallback). `<title-slug>` prefers a ready English translation title (`translations.en.title`) before falling back to `title` and `"post"`, and public post responses include `publicSlug` (`<base58>-<title-slug>`) for consistent cross-locale URLs.
- **Public Endpoints** (`posts` feature):
  - `GET /api/posts` (`?page=&locale=`): paginated list of published posts.
  - `GET /api/posts/:slug` (`?locale=`): single live post with localized fields and host-rendered `body`.
- **Admin Endpoints** (`posts` feature):
  - `GET /api/admin/posts` (supports optional `?fields=summary` and conditional `ETag` / `If-None-Match`), `POST /api/admin/posts`
    - `?fields=summary`: omits `body`, `translations`, and `draft` bodies; returns metadata fields (`id`, `sourceId`, `slug`, `title`, `summary`, `status`, `excludeFromRss`, `tags`, `publishedAt`, `createdAt`, `updatedAt`, `contentUpdatedAt`, `sourceLocale`) plus server-computed `publicPath`, `translationStatus`, `hasDraft`, `draftUpdatedAt`, and `metadataOnly: true`.
    - `ETag` (`W/"<sha256-prefix>"`): emitted on both full and summary responses. When a request sends a matching `If-None-Match` header, the server returns `304 Not Modified` with an empty body while preserving `ETag`, `Cache-Control: no-store`, protocol headers, and sliding session cookie refresh.
  - `GET /api/admin/posts/:id`, `PUT /api/admin/posts/:id`, `DELETE /api/admin/posts/:id` (archives)
  - `PUT /api/admin/posts/:id/draft`: saves `draft` revision on live posts without modifying published content; automatically clears `draft` to `null` if normalized fields match published state.
  - `DELETE /api/admin/posts/:id/draft`: discards staged draft.
  - `PUT /api/admin/posts/:id/translations`: client-owned summary and opposite-locale translation sync. Accepts `{ expectedContentHash?, sourceLocale?, summary?, summarySource?, translations }`. Server performs zero LLM calls: if `expectedContentHash` does not match the current post (nor the post-enrichment hash or blank-to-AI retry hash) returns `409 Conflict`; preserves author-written summaries (`summarySource === "author"`) verbatim when incoming `summarySource === "ai"`; re-attaches source citation frontmatter to translated Markdown; and leaves `draft`, `status`, `tags`, and `publishedAt` untouched. `POST /api/admin/posts` and `PUT /api/admin/posts/:id` also accept optional `sourceLocale`, `summarySource`, and `translations` from clients (Desktop Studio or CLI agents), and the legacy `POST /api/admin/posts/:id/summary` and `POST /api/admin/posts/:id/translate` endpoints are removed in Protocol v3 (`404`).
  - `POST /api/admin/upload` + optional `GET|HEAD /uploads/:name`: PNG/JPEG/GIF/WebP magic-byte validated image uploads (5 MB max) using deterministic content-addressed SHA-256 filenames (`/uploads/<sha256>.<ext>`), ensuring identical images produce identical relative URLs across multi-site targets. Returns `501 Upload storage not configured` if the host has not configured an upload adapter; when using S3/CDN storage returning external URLs, hosts omit upload serving (`load()`).

## 5. Citations & YAML Frontmatter

- Citation metadata (`citationStyle` and tree-shaken BibTeX `bibliography`) is embedded directly inside post `body` YAML frontmatter on upload/draft saves rather than stored as separate server/DB columns:
  ```markdown
  ---
  citationStyle: apa
  bibliography: |-
    @article{smith2024, ...}
  ---

  Article markdown citing [@smith2024].
  ```
- When `bibliography` is empty and `citationStyle` is `"apa"`, YAML frontmatter is omitted. Hosts still accept legacy top-level `bibliography` / `citationStyle` write fields by folding them into `body` frontmatter if not already present, and require non-empty Markdown content after stripping citation frontmatter on live posts.
- Hosts supply their own Markdown renderer (`renderMarkdown` callback) to `renderMarkdownWithCitations` / `BibtexCitations::renderMarkdownWithCitations`, which supports Pandoc citation syntax (`[@key, p. 12]`, `[-@key]`) across `apa`, `ieee`, `gb-t-7714`, and `chicago` styles.

## 6. Comments, Host Anti-Spam Verification & Spam Rules

- Anti-spam challenges (such as PoW `/api/comments/challenge`, Turnstile, or rate limits) are host responsibilities. Hosts may pass a `verifyCommentSubmission` callback and `checkRateLimit` hook to the SDK router.
- `GET /api/posts/:slug/comments`: lists approved public comments for the post.
- `POST /api/posts/:slug/comments`: enforces honeypot (`subject`), email/URL format validation, optional host verification/rate limits, and stored spam rules.
- `GET /api/admin/comments`, `PATCH /api/admin/comments/:id` (`status`, optional `reply`), `GET|POST /api/admin/comment-spam-rules`, `DELETE /api/admin/comment-spam-rules/:id`. Marking `spam` extracts email & non-self domains and cascades across matching comments.

## 7. Friend Links

- Public: `GET /api/links` (active links sorted by `sort ASC, name ASC`).
- Admin (`links` feature): `GET|POST /api/admin/links`, `PUT|DELETE /api/admin/links/:id`. Duplicate URLs return `409`.

## 8. Optional Host Extensions (Backups)

- Sites that advertise the `backups.s3` capability expose:
  - `GET /api/admin/backups`, `POST /api/admin/backups`
  - `GET /api/admin/backups/:name`, `DELETE /api/admin/backups/:name`
  - `POST /api/admin/backups/:name/restore`
- These endpoints are supported by `@mxr612/blog-cli` (`blog-studio backup ...`) and implemented by host applications rather than the default storage-agnostic TypeScript and PHP SDK routers.
