---
name: blog-studio
description: Manage articles, comments, and links on Blog Studio Protocol v2 sites (Desktop Studio + CLI). Use when creating, editing, translating, summarizing, or publishing blog posts, live-patching an open draft in Desktop Studio, moderating comments, or managing friend links via the blog-studio CLI.
---

# Blog Studio (Agent-First CLI + Desktop Studio)

`blog-studio` (`@mxr612/blog-cli`) is the unified CLI and Desktop Studio package for managing any blog backend implementing Blog Studio Protocol v2 (such as `@mxr612/blog-sdk/server` or `mxr612/blog-php-sdk`). Citations (`citationStyle` + BibTeX `bibliography`) are embedded into `body` YAML frontmatter on push/draft sync rather than stored as separate server fields. Both the `blog-studio` CLI (also invocable via `npx @mxr612/blog-cli` or `npm i -g @mxr612/blog-cli` + `blog-studio skill install`) and `Blog Studio.app` share `~/.config/blog-studio/config.json` (`0600`) and communicate over a local loopback Studio Bridge (`~/.config/blog-studio/studio-bridge.json`).

## Essential Rules for Agents

1. **Always invoke `blog-studio ... --json` directly**.
2. **Prefer explicit declarative configuration (`--stdin-json` / `--json-file` / explicit flags)** over multi-step UI-style sequences: state the target `status`, `tags`, `publishedAt`, `--draft`, and `summary` directly so every mutation is single-shot and inspectable.
3. **Target the right site explicitly in multi-site setups**: pass `--site <alias|url>` (`-s <alias|url>`) or `POST_CLI_SITE` whenever working against a non-default site, and verify the active target with `blog-studio sites current --json` or `blog-studio whoami --json`.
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

## Multi-Site Management

Both `blog-studio` and Desktop Studio support multiple independent blog instances with shared `~/.config/blog-studio/config.json`, optional short aliases, and per-site isolated local workspaces under `~/.config/blog-studio/posts/<site-account-key>/`:

```bash
# Add sites with aliases (pass --no-default to avoid changing the active default site)
blog-studio login --url https://blog.example.com --alias prod --token "<token>" --json
blog-studio login --url http://127.0.0.1:3000 --alias local --no-default --json

# Inspect & manage saved sites
blog-studio sites list --json
blog-studio sites list --verify --json
blog-studio sites current --json
blog-studio sites use local --json
blog-studio sites alias local dev --json
blog-studio sites alias dev --clear --json
blog-studio sites features local --json
blog-studio sites features local --disable comments,links --json
blog-studio sites features local --reset --json
blog-studio sites remove dev --json

# Target a specific site for any command without changing defaultUrl
blog-studio list --site prod --json
blog-studio -s local pull --all --json
POST_CLI_SITE=prod blog-studio whoami --json
```

When collaborating with **Desktop Studio** across multiple sites:
- `blog-studio studio switch <site> --json` (or `blog-studio studio open --site <site> --json`) switches the running Studio window to a saved site cleanly (flushing active edits first).
- Passing `--site` / `--url` to `blog-studio studio patch` or `blog-studio studio refresh` verifies that Desktop Studio is currently open on that exact site and exits with `CONFLICT` (`2`) instead of patching the wrong site's buffer.

## Explicit State & Field Contract

| Intent                        | Primary Command / Endpoint                                                     | Explicit Fields / Flags                                                                   | Behavior                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create / update draft         | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "draft"` (title/body optional)                                                 | Stores draft with internal `draft-<uuid>` placeholder `slug` and `publicPath: ""` until first publish                                                                                                 |
| Publish immediately           | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "published"`, `"publishedAt": null` (or omitted on `create`)                   | Stamps current UTC time (unless an existing `publishedAt` is preserved on partial `update`), stabilizes permanent Base58+slug URL, and auto-schedules bilingual summary + opposite-locale translation |
| Hide (unlisted link-only)     | `blog-studio hide <ref>` / `blog-studio create` / `blog-studio update <ref>`   | `"status": "hidden"`                                                                      | Accessible directly via `/blog/<id>-<slug>` (rendered with `robots: noindex`) and auto-enriched, but omitted from public lists, RSS feeds, and sitemaps |
| Scheduled publish             | `blog-studio create` / `blog-studio update <ref>`                              | `"status": "published"` + future ISO-8601 `"publishedAt"` (e.g. `"2026-12-10T09:00:00Z"`) | Marks status `published` with future `publishedAt`; hidden from public readers until that timestamp                                                                                                   |
| Stage draft on live post      | `blog-studio update <ref> --draft` / `blog-studio draft save <ref>`            | Targets `PUT /api/admin/posts/:id/draft` (`title`, `body`, `tags`, `publishedAt`)         | Saves isolated unpublished edits on a `published` or `hidden` post without changing live content until promoted                                                                                       |
| Soft-delete / Archive         | `blog-studio update <ref>` or `blog-studio archive <ref>`                      | `"status": "archived"`                                                                    | Soft-deletes (`publishedAt: null`): hidden in Desktop Studio and public routes, while remaining readable and restorable (`unpublish`/`publish`/`hide`) via CLI                                         |
| State shortcuts               | `blog-studio publish <ref>`, `blog-studio hide <ref>`, `blog-studio unpublish <ref>`, `blog-studio draft discard <ref>` | `publish`/`hide` accept `--published-at` or `--clear-published-at`            | Concise aliases for explicit state transitions and staged draft promotion                                                                                                                             |

## Workflow 1: Explicit Post Creation & Updates (`--stdin-json` First)

```bash
# 1. Scheduled publish in one declarative call (published status + future ISO-8601 timestamp)
blog-studio create --stdin-json --json <<'EOF'
{
  "title": "Zero-Downtime Migrations",
  "status": "published",
  "tags": ["postgres", "ops"],
  "publishedAt": "2026-12-20T09:00:00Z",
  "body": "# Zero-Downtime Migrations\n\nContent here..."
}
EOF

# 2. Partial update (preserves omitted fields such as publishedAt)
blog-studio update <id-or-slug> --stdin-json --json <<'EOF'
{
  "tags": ["postgres", "ops", "architecture"],
  "publishedAt": "2026-12-21T12:00:00Z"
}
EOF

# 3. Explicitly stage edits on an already-published post without changing live visitors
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
# 1. Inspect installed CLI & Skill version vs active target site (/api/admin/cli/manifest)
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

```bash
blog-studio studio current --json
blog-studio studio open
blog-studio studio switch prod --json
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
blog-studio get <id-or-slug-or-url> --json
blog-studio get <id-or-slug> --draft --json
blog-studio get <id-or-slug> --body-only

blog-studio new my-post.md --title "My Post" --status draft --tags "vue,sqlite" --json
blog-studio pull <id-or-slug> --draft --json
blog-studio pull --all --status draft,published --json
blog-studio push ~/.config/blog-studio/posts/my-post.md --draft --upload-images --json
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
