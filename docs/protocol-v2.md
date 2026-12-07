# Blog Studio Protocol v2 Specification

This specification defines the wire contract implemented by `apps/studio`, `@mxr612/blog-cli`, `@mxr612/blog-sdk`, `@mxr612/blog-sdk/server`, and `mxr612/blog-php-sdk`.

## 1. Versioning & Compatibility Headers

All `/api/admin/*` responses (including `401` and `4xx` errors) emit version headers:

- Primary headers:
  - `X-Blog-Studio-Cli-Version` (e.g. `1.2.0`)
  - `X-Blog-Studio-Min-Cli-Version` (e.g. `1.0.0`)
  - `X-Blog-Studio-Protocol-Version` (`2`)
- Legacy dual headers (when `emitLegacyHeaders` is enabled):
  - `X-Mxr612-Cli-Version`
  - `X-Mxr612-Min-Cli-Version`
  - `X-Mxr612-Protocol-Version`

Clients check both prefixes using `readProtocolHeader`.

## 2. Authentication & Rate Limiting

- **Bearer API Token**: `Authorization: Bearer <token>` verified via constant-time equality.
- **Session Cookie**: `POST /api/admin/login` (`{ username, password }`) sets an HMAC-SHA256 signed `HttpOnly; SameSite=Lax; Path=/` cookie named `admin_session` (7-day TTL). Failed logins are rate-limited (10 attempts per 15 minutes per client IP).
- **Logout**: `POST /api/admin/logout` clears `admin_session`.

## 3. Site Features & Manifest

- `GET /api/admin/cli/manifest` returns:
  - `version`, `protocolVersion`, `minCliVersion`
  - `features`: `{ posts: boolean, comments: boolean, links: boolean }`
  - `capabilities`: feature-filtered capability identifiers (`posts.*`, `comments.*`, `links.*`, `cli.*`)
  - `bundleSha256`, `skillSha256`, `files` (empty when CLI self-update bundles are not hosted)
- `GET /api/admin/cli/bundle` returns the signed bundle payload or `501` if unhosted.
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
- **Deferred Slugs**: `draft` posts start with `draft-<uuid>`. On first transition to a live status (`published` or `hidden`), the slug resolves to `<title-slug>-<8hex>`.
- **Canonical Public IDs**: 24-hex ObjectIds encode deterministically into 17-character Base58 prefixes via `/api/posts/<base58>-<title-slug>` (or `/api/posts/<slug>` fallback).
- **Admin Endpoints** (`posts` feature):
  - `GET /api/admin/posts`, `POST /api/admin/posts`
  - `GET /api/admin/posts/:id`, `PUT /api/admin/posts/:id`, `DELETE /api/admin/posts/:id` (archives)
  - `PUT /api/admin/posts/:id/draft`: saves `draft` revision on live posts without modifying published content; automatically clears `draft` to `null` if normalized fields match published state.
  - `DELETE /api/admin/posts/:id/draft`: discards staged draft.
  - `POST /api/admin/posts/:id/summary` & `POST /api/admin/posts/:id/translate`: synchronous OpenAI-compatible enrichment.
  - `POST /api/admin/upload` + `GET|HEAD /uploads/:name`: PNG/JPEG/GIF/WebP magic-byte validated image uploads (5 MB max).

## 5. Markdown, Math, Mermaid, HTML Embeds & Citations

- Fenced `mermaid` blocks compile to `<div class="mermaid-block"><pre class="mermaid-source"><code class="language-mermaid">...</code></pre></div>`.
- Fenced `html-embed` blocks are sanitized and wrapped in `<div class="html-embed">...</div>`.
- Protected code fences & inline code spans are exempt from math hoisting.
- Citations support BibTeX (`bibliography`) + Pandoc syntax (`[@key, p. 12]`, `[-@key]`) across `apa`, `ieee`, `gb-t-7714`, and `chicago` styles.

## 6. Proof-of-Work Comments & Spam Rules

- `GET /api/comments/challenge?slug=...`: issues `{ algorithm: "SHA-256", challenge, salt, maxNumber, expiresAt, signature }`.
- Client searches `number` in `0..maxNumber` where `sha256("${salt}:${number}") === challenge`.
- `POST /api/posts/:slug/comments`: enforces honeypot (`subject`), rate limits, one-time replay protection (`blog_pow_replays`), and existing spam rules (`blog_comment_spam_rules`). Replay/invalid PoW returns `400` with `data.code = "POW_INVALID"`.
- `GET /api/admin/comments`, `PATCH /api/admin/comments/:id` (`status`, optional `reply`), `GET|POST /api/admin/comment-spam-rules`, `DELETE /api/admin/comment-spam-rules/:id`. Marking `spam` extracts email & non-self domains and cascades across matching `pending`/`rejected` comments.

## 7. Friend Links

- Public: `GET /api/links` (active links sorted by `sort ASC, name ASC`).
- Admin (`links` feature): `GET|POST /api/admin/links`, `PUT|DELETE /api/admin/links/:id`. Duplicate URLs return `409`.
