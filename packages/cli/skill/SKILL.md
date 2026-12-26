---
name: blog-studio
description: Manage articles, comments, and links on Blog Studio Protocol v3 sites (Desktop Studio + CLI). Use when creating, editing, translating, summarizing, or publishing blog posts, live-patching an open draft in Desktop Studio, moderating comments, or managing friend links via the blog-studio CLI.
---

# Blog Studio (Agent-First CLI + Desktop Studio)

`blog-studio` (`@mxr612/blog-cli`) is the unified CLI and Desktop Studio package for managing any blog backend implementing Blog Studio Protocol v3 (such as `@mxr612/blog-sdk/server` or `mxr612/blog-php-sdk`). Citations (`citationStyle` + BibTeX `bibliography`) are embedded into `body` YAML frontmatter on push/draft sync rather than stored as separate server fields, uploaded images use deterministic content-addressed relative paths (`/uploads/<sha256>.<ext>`), and servers never run AI enrichment. Both the `blog-studio` CLI (also invocable via `npx @mxr612/blog-cli` or `npm i -g @mxr612/blog-cli` + `blog-studio skill install`) and `Blog Studio.app` share `~/.config/blog-studio/config.json` (`0600`) and communicate over a local loopback Studio Bridge (`~/.config/blog-studio/studio-bridge.json`).

## Essential Rules for Agents

1. **Always invoke `blog-studio ... --json` directly**.
2. **Prefer explicit declarative configuration (`--stdin-json` / `--json-file` / explicit flags)** over multi-step UI-style sequences: state the target `status`, `tags`, `publishedAt`, `--draft`, and `summary` directly so every mutation is single-shot and inspectable.
3. **Target the right site explicitly in multi-site setups**: when 2+ sites are configured, pass `--site <alias|url>` (`-s <alias|url>`), `--url <url>`, or `POST_CLI_SITE` (single-site configs auto-target that sole site), and verify the resolved target with `blog-studio sites current --site <alias|url> --json` or `blog-studio whoami --json`.
4. **Inspect capabilities dynamically when unsure**:
   ```bash
   blog-studio --version --json
   blog-studio schema
   ```
5. **Verify auth and server version compatibility before mutating**:
   ```bash
   blog-studio whoami --json
   ```
   - Exit `0`: returns `baseUrl`, `authType`, `postCount`, `cliVersion`, and (when headers are present) `serverVersion`, `compatible`, `updateAvailable`.
   - Exit `3`: missing or expired credentials. Ask the user to sign in via Desktop Studio or pass `POST_CLI_TOKEN` / `blog-studio login --url <url> --token <token>`. Never echo raw secrets or cookies.
6. **Preview destructive or publish mutations with `--dry-run --json`** whenever uncertain.
7. **Exit codes**:
   - `0`: Success
   - `1`: Runtime, network, checksum verification, or server error
   - `2`: Usage, validation, frontmatter, image, conflict (`409`), or ambiguous reference error
   - `3`: Authentication missing or unauthorized (`401` / `403`)
   - `4`: Post or resource not found (`404`)
8. **Live-Draft-First & Partial Updates**: Before modifying an existing post, inspect `blog-studio studio current --json`:
   - If Desktop Studio has the target post open as `activeDraft`, prefer `blog-studio studio patch --stdin-json --json` (patching only changed fields, or using targeted `edits` + `bibliographyMode: "upsert"`) so Desktop Studio remains the single source of truth for the live editor, local `.md/.bib` mirror, user-edited `tags`, and multi-site bindings.
   - If the post is not open in Studio (or Studio is closed), use `blog-studio update <ref> --stdin-json --json` with **partial fields only** (omit unchanged `tags`/`publishedAt` so user edits in Studio are never clobbered), optionally guarded with `--if-unmodified-since <updatedAt>`.
   - Remote mutating commands (`update`, `draft save`/`discard`, `publish`, `hide`, `unpublish`, `archive`, `push`) return `CONFLICT` (exit `2`) if Desktop Studio reports the target post open with unsaved edits (`dirty: true`), unless `--force` is passed.

## Multi-Site Management

Both `blog-studio` and Desktop Studio support multiple independent blog instances with shared `~/.config/blog-studio/config.json`, optional short aliases, and per-site isolated local workspaces under `~/.config/blog-studio/posts/<site-account-key>/`:

```bash
# Add sites with aliases (there is no default site; all saved sites are equal peers)
blog-studio login --url https://blog.example.com --alias prod --token "<token>" --json
blog-studio login --url http://127.0.0.1:3000 --alias local --json

# Inspect & manage saved sites
blog-studio sites list --json
blog-studio sites list --verify --json
blog-studio sites current --site prod --json
blog-studio sites alias local dev --json
blog-studio sites alias dev --clear --json
blog-studio sites features local --json
blog-studio sites features local --disable comments,links --json
blog-studio sites features local --reset --json
blog-studio sites remove dev --json

# Target a specific site for any command via --site / -s / POST_CLI_SITE
blog-studio list --site prod --json
blog-studio -s local pull --all --json
POST_CLI_SITE=prod blog-studio whoami --json
```

When collaborating with **Desktop Studio** across multiple sites:
- Desktop Studio opens a unified multi-site workspace with all saved sites connected together (`blog-studio studio open` focuses or launches it without switching any config state).
- Passing `--site` / `--url` to `blog-studio studio patch` verifies that Studio's open draft belongs to that site (and `studio refresh --site` verifies that site is connected), exiting with `CONFLICT` (`2`) otherwise.

## Agent-Managed Summaries & Translations (Protocol v3)

In Protocol v3, blog servers do **not** call any AI provider on save or publish, and the `blog-studio` CLI performs zero automatic LLM calls. Desktop Studio runs local background enrichment automatically; when publishing or updating a **`published`** or **`hidden`** post via CLI, **you (the Agent) are responsible for generating the bilingual summary and opposite-locale translation** as part of your command sequence:

1. **Images first**: Run `blog-studio upload <file...>` (or pass `--upload-images` to `create`/`update`/`push`). Uploads return content-addressed site-relative URLs (`/uploads/<sha256>.<ext>`), which are identical across every site — reuse those exact `/uploads/...` relative paths inside both the source article and its translation.
2. **Respect `summarySource` & write bilingual excerpts**:
   - If the author already supplied a `summary`, **keep it verbatim** (`"summarySource": "author"`) and translate that summary into the opposite locale.
   - If the author left `summary` empty, generate concise plain-text excerpts in both `"zh"` and `"en"` (`"summarySource": "ai"`, 1–2 complete sentences, ~65–100 Chinese characters / ~30–50 English words, no first-person pronouns like `我`/`我们`/`I`/`we`, no meta-framing like `本文`/`作者`/`this post`/`the author`, no Markdown/LaTeX/URLs).
3. **Translate the opposite locale cleanly (`zh` <-> `en`)**:
   - Translate `title`, `summary`, and `body` into the opposite locale with `"source": "ai"` and `"status": "ready"`.
   - Preserve Markdown structure, code blocks, URLs, `/uploads/...` image links, product names, and Pandoc citation markers (`[@key]`, `[@a; @b, p. 12]`) verbatim.
4. **Submit declaratively & keep multi-site clones identical**:
   - Include `sourceLocale`, `summary`, `summarySource`, and `translations` directly in `create` / `update` `--stdin-json`, OR publish first and apply via `blog-studio translations set <ref> --stdin-json`.
   - When publishing one article to multiple sites (`--site siteA`, `--site siteB`), generate **one** canonical bilingual summary + translation payload and send the exact same content (and relative `/uploads/<sha256>.<ext>` image paths) to every site so titles, excerpts, translations, and English-derived `publicSlug` values stay 100% consistent.

## Explicit State & Field Contract

| Intent                        | Primary Command / Endpoint                                                     | Explicit Fields / Flags                                                                   | Behavior                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create / update draft         | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "draft"` (title/body optional)                                                 | Stores draft with internal `draft-<uuid>` placeholder `slug` and `publicPath: ""` until first publish                                                                                                 |
| Publish immediately           | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "published"`, `"publishedAt": null` (or omitted on `create`), optional `sourceLocale` + `translations` | Stamps current UTC time (unless an existing `publishedAt` is preserved on partial `update`), stabilizes permanent Base58+slug URL (preferring `translations.en.title` when ready), and stores client translations |
| Publish without RSS           | `blog-studio publish <ref> --exclude-from-rss` / `create` / `update <ref>`     | `"status": "published"`, `"excludeFromRss": true` (flags: `--exclude-from-rss` / `--no-exclude-from-rss`) | Remains in public lists, sitemaps, and direct links, while host RSS feeds omit it                                                                                                                     |
| Hide (unlisted link-only)     | `blog-studio hide <ref>` / `blog-studio create` / `blog-studio update <ref>`   | `"status": "hidden"`                                                                      | Accessible directly via `/blog/<id>-<slug>` (rendered with `robots: noindex`), excluded from public lists, RSS feeds, and sitemaps |
| Scheduled publish             | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "published"` + future ISO-8601 `"publishedAt"` (e.g. `"2026-12-10T09:00:00Z"`) | Marks status `published` with future `publishedAt`; hidden from public readers until that timestamp                                                                                                   |
| Update translations only      | `blog-studio translations <get\|set> <ref>`                                     | Targets `PUT /api/admin/posts/:id/translations` (`expectedContentHash?`, `sourceLocale?`, `summary?`, `summarySource?`, `translations`) | Updates `translations` (and AI summary backfill without overwriting `summarySource: "author"`) while preserving staged `draft`, `status`, `tags`, and `publishedAt` |
| Stage draft on live post      | `blog-studio update <ref> --draft` / `blog-studio draft save <ref>`            | Targets `PUT /api/admin/posts/:id/draft` (`title`, `summary?`, `body`, `tags`, `publishedAt`) | Saves isolated unpublished edits on a `published` or `hidden` post without changing live content until promoted                                                                                       |
| Soft-delete / Archive         | `blog-studio update <ref>` or `blog-studio archive <ref>`                      | `"status": "archived"`                                                                    | Soft-deletes (`publishedAt: null`): hidden in Desktop Studio and public routes, while remaining readable and restorable (`unpublish`/`publish`/`hide`) via CLI                                         |
| State shortcuts               | `blog-studio publish <ref>`, `blog-studio hide <ref>`, `blog-studio unpublish <ref>`, `blog-studio draft discard <ref>` | `publish`/`hide` accept `--published-at` or `--clear-published-at`            | Concise aliases for explicit state transitions and staged draft promotion                                                                                                                             |

## Workflow 1: Explicit Post Creation, Translations & Updates (`--stdin-json` First)

```bash
# 1. Scheduled publish with Agent-generated bilingual summary & translation
blog-studio create --stdin-json --json <<'EOF'
{
  "title": "Zero-Downtime Migrations",
  "summary": "Practical schema migration steps using expand-and-contract phases to avoid table locks.",
  "summarySource": "ai",
  "sourceLocale": "en",
  "status": "published",
  "tags": ["postgres", "ops"],
  "publishedAt": "2026-12-20T09:00:00Z",
  "body": "# Zero-Downtime Migrations\n\nContent here...",
  "translations": {
    "zh": {
      "title": "零停机数据库迁移",
      "summary": "通过扩展与收缩两阶段推进模式变更，在线上库避免锁表。",
      "summarySource": "ai",
      "source": "ai",
      "status": "ready",
      "body": "# 零停机数据库迁移\n\n正文内容..."
    }
  }
}
EOF

# 2. Inspect or patch translations independently without touching a staged draft
blog-studio translations get <id-or-slug> --json
blog-studio translations set <id-or-slug> --stdin-json --json <<'EOF'
{
  "summary": "Compact summary when no author summary exists.",
  "summarySource": "ai",
  "translations": {
    "zh": {
      "title": "零停机数据库迁移",
      "summary": "通过扩展与收缩两阶段推进模式变更，在线上库避免锁表。",
      "summarySource": "ai",
      "source": "ai",
      "status": "ready",
      "body": "# 零停机数据库迁移\n\n正文内容..."
    }
  }
}
EOF

# 3. Partial update (preserves omitted fields such as tags and publishedAt; optional optimistic lock)
blog-studio update <id-or-slug> --if-unmodified-since 2026-12-20T09:00:00Z --stdin-json --json <<'EOF'
{
  "tags": ["postgres", "ops", "architecture"],
  "publishedAt": "2026-12-21T12:00:00Z"
}
EOF

# 4. Explicitly stage edits on an already-published post without changing live visitors
blog-studio update <id-or-slug> --draft --stdin-json --json <<'EOF'
{
  "title": "Zero-Downtime Migrations (2nd Ed.)",
  "body": "# Zero-Downtime Migrations\n\nUpdated body...",
  "tags": ["postgres", "architecture"]
}
EOF
```

Concise lifecycle commands:

```bash
blog-studio draft show <id-or-slug> --json
blog-studio publish <id-or-slug> --published-at 2026-12-22T09:00:00Z --json
blog-studio publish <id-or-slug> --json          # publishes draft or promotes staged draft now
blog-studio draft discard <id-or-slug> --json    # abandons staged draft on published/hidden post
blog-studio hide <id-or-slug> --json             # unlisted (link-accessible, excluded from lists/RSS/sitemap)
blog-studio unpublish <id-or-slug> --json        # reverts published/hidden/archived post back to draft
blog-studio archive <id-or-slug> --json          # soft-deletes (hidden in Studio, readable via CLI)
```

## Workflow 2: Version Self-Check & Upgrade (Follow the Site)

```bash
# 1. Inspect installed CLI & Skill version vs target site (/api/admin/cli/manifest)
blog-studio cli check --json
blog-studio cli check --offline --json

# 2. Preview or execute atomic SHA-256-verified upgrade from the site
blog-studio upgrade --dry-run --json
blog-studio upgrade --json

# 3. Inspect or manually reinstall symlinks / SKILL.md copies
blog-studio cli status --json
blog-studio cli install --json
blog-studio skill install --json
```

## Workflow 3: Live Collaboration with Desktop Studio

Check `studio current --json` first whenever editing an existing post: route changes through `studio patch` whenever the target matches `activeDraft` (preserving user-edited `tags`, citations, and multi-site bindings).

```bash
blog-studio studio current --json
blog-studio studio open
blog-studio studio patch --stdin-json --json <<'EOF'
{
  "title": "Refined Title",
  "tags": ["nuxt", "typescript"]
}
EOF
blog-studio studio patch --body-file /path/to/body.md --json
blog-studio studio patch --body "## Conclusion\n..." --append --json
# Targeted in-place paragraph replacement + incremental .bib upsert (preserves user edits & existing citations)
blog-studio studio patch --stdin-json --json <<'EOF'
{
  "edits": [
    {
      "targetText": "Transformer scaled well in practice.",
      "replacement": "Transformer scaled well in practice [@vaswani2017]."
    }
  ],
  "bibliographyMode": "upsert",
  "bibliography": "@inproceedings{vaswani2017,\n  title={Attention Is All You Need},\n  author={Vaswani, Ashish},\n  year={2017}\n}"
}
EOF
blog-studio studio patch --target "Old sentence." --replacement "New sentence [@key]." --bib-file ./new-ref.bib --bib-upsert --json
blog-studio studio refresh --json
```

## Workflow 4: Local Markdown Sync, Queries & Media Upload

```bash
blog-studio list --status draft,published,hidden --has-draft --limit 20 --json
blog-studio list --exclude-from-rss --json
blog-studio publish <id-or-slug> --exclude-from-rss --json
blog-studio update <id-or-slug> --no-exclude-from-rss --json
blog-studio get <id-or-slug-or-url> --json
blog-studio get <id-or-slug> --draft --json
blog-studio get <id-or-slug> --body-only

blog-studio new my-post.md --title "My Post" --status draft --tags "vue,sqlite" --json
blog-studio pull <id-or-slug> --draft --json
blog-studio pull --all --status draft,published --json
blog-studio push ~/.config/blog-studio/posts/<site-account-key>/my-post.md --draft --upload-images --json
blog-studio upload ./screenshot.png --json
```

## Workflow 5: Comments & Links Administration

```bash
blog-studio comments list --status pending,approved --page 1 --json
blog-studio comments list --status all --page 1 --json
blog-studio comments approve <commentId> --reply "Thanks!" --json
blog-studio comments reject <commentId> --json
blog-studio comments spam <commentId> --json
blog-studio comments pending <commentId> --json
blog-studio comments rules list --json
blog-studio comments rules add --kind domain --value spam.example --apply --json
blog-studio comments rules delete <ruleId> --json

blog-studio links list --json
blog-studio links create --stdin-json --json <<'EOF'
{
  "name": "Alice",
  "url": "https://alice.dev",
  "description": "Systems blog",
  "sort": 10,
  "isActive": true
}
EOF
blog-studio links update <id> --inactive --json
blog-studio links delete <id> --json
```

## Workflow 6: Scheduled Backups & Restore

```bash
blog-studio backup status --json
blog-studio backup list --limit 10 --json
blog-studio backup run --dry-run --json
blog-studio backup run --json
blog-studio backup download --latest --dir ./backups --json
blog-studio backup restore <name> --dry-run --json
blog-studio backup restore <name> --confirm --json
blog-studio backup delete <name> --json
```

## Workflow 7: WeChat Official Account (微信公众号)

WeChat Official Accounts (`wechat://<id>`) live alongside Blog Studio sites in the shared multi-site config. Both **Official OpenAPI** (certified enterprise accounts) and **Desktop Studio QR-code Web Login** (personal uncertified subscription accounts & enterprise accounts) are supported; CLI commands target saved OpenAPI or Desktop Studio-authenticated WeChat sites seamlessly:

```bash
# 1. Connect an Official OpenAPI account (optionally with an HTTPS IP-whitelist relay)
blog-studio login --provider wechat --app-id "<app-id>" --app-secret "<secret>" --alias wxpub --proxy-url https://relay.example.com --author "Author" --theme lapis --json

# 2. Render Markdown to WeChat inline-styled HTML offline (themes: classic, lapis, warm, minimal, academic)
blog-studio wechat render ./post.md --theme lapis --out ./post-wechat.html --json

# 3. Push/update a Markdown post (uploads local images & cover automatically into WeChat Draft Box)
blog-studio --site wxpub push ./post.md --theme classic --cover ./cover.png --author "Alice" --json

# 4. Direct free-publish (OpenAPI certified accounts; publishes without pushing notifications to followers)
blog-studio --site wxpub push ./post.md --wechat-publish --json
blog-studio --site wxpub publish <draft_media_id> --json
blog-studio --site wxpub wechat publish-status <publish_id> --json
blog-studio --site wxpub wechat quota --json

# 5. Mass-send to all followers or a tag (OpenAPI certified accounts; consumes quota & notifies followers, requires --confirm)
blog-studio --site wxpub push ./post.md --wechat-mass --confirm [--tag-id <id>] [--client-msg-id <key>] [--send-ignore-reprint] --json

# 6. Multi-article bundles (1-8 articles in one draft/send — uses only 1 mass-send quota!)
blog-studio --site wxpub wechat bundle create ./a.md ./b.md ./c.md [--crop-235 x1_y1_x2_y2] [--crop-1 x1_y1_x2_y2] --json
blog-studio --site wxpub wechat bundle create ./a.md ./b.md --preview-wx <wxid> --json
blog-studio --site wxpub wechat bundle create ./a.md ./b.md --wechat-mass --confirm [--tag-id <id>] [--send-ignore-reprint] --json
blog-studio --site wxpub wechat bundle get <media_id> --json
blog-studio --site wxpub wechat bundle update <media_id> --index 1 ./b-fixed.md --json
blog-studio --site wxpub wechat bundle replace <media_id> ./b.md ./a.md ./c.md --json
blog-studio --site wxpub wechat bundle list --json

# 7. Preview, tags, mass status/delete, published delete, materials & DataCube stats (OpenAPI)
blog-studio --site wxpub wechat preview <media_id> --wx <wxid> --json
blog-studio --site wxpub wechat tags --json
blog-studio --site wxpub wechat mass-status <msg_id> --json
blog-studio --site wxpub wechat mass-delete <msg_id> [--index <0..7>] --confirm --json
blog-studio --site wxpub wechat publish-delete <article_id> [--index <0..7>] --confirm --json
blog-studio --site wxpub wechat materials [--offset 0] [--limit 20] --json
blog-studio --site wxpub wechat stats --begin-date 2026-12-01 [--end-date 2026-12-01] [--stats-kind total|summary|read|share] --json

# 8. List, pull, and upload permanent cover images
blog-studio --site wxpub list --json
blog-studio --site wxpub pull --all --json
blog-studio --site wxpub upload ./cover.png --thumb --json
```
