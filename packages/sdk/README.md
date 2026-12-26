# `@mxr612/blog-sdk`

Storage-agnostic and renderer-agnostic TypeScript SDK for **Blog Studio Protocol v3**.

> **Protocol v3 Scope**: Database/SQLite persistence, local upload storage, PoW challenges, rate limiters, RSS generators, Nuxt/H3 adapters, and third-party Markdown/KaTeX/Mermaid rendering live in the host application. Servers never call an LLM; summaries and opposite-locale translations are client-owned and synced via `PUT /api/admin/posts/:id/translations`, and uploads use deterministic SHA-256 filenames (`/uploads/<sha256>.<ext>`).

## Installation

```bash
pnpm add @mxr612/blog-sdk
```

> Server adapters target **Node >= 22.5.0** and Web Standard `Request`/`Response`. See the [Blog Studio Protocol Specification](../../docs/protocol.md) for the full wire contract.

## Entry Points

- **`@mxr612/blog-sdk`** (`./protocol`): Isomorphic protocol types, Base58 ObjectId URL codec, citation frontmatter codec (`extractCitationFrontmatter`, `stripCitationFrontmatter`, `embedCitationFrontmatter`), pagination, typed public API client (`createPublicBlogClient`), and draft comparison helpers.
- **`@mxr612/blog-sdk/citations`**: BibTeX parser, Pandoc citation cluster parser/tokenizer, CSL citation renderer (`renderMarkdownWithCitations` requiring a host `renderMarkdown` callback), and YAML citation frontmatter helpers.
- **`@mxr612/blog-sdk/server`**: Web Standard + Node HTTP router (`createBlogServer` using `BlogStorageAdapter` and optional `BlogUploadAdapter` whose `load?` method is optional for S3/CDN backends), static Bearer token, long-lived stateless signed Bearer key (`bsk1.`), and legacy HMAC `admin_session` cookie auth, client-owned translation sync (`PUT /api/admin/posts/:id/translations`), SHA-256 upload validation, spam/moderation filters, CLI manifest/bundle helper, and re-exported citation helpers.

## Quickstart

```ts
import { createServer } from "node:http";
import {
  createBlogServer,
  renderMarkdownWithCitations,
} from "@mxr612/blog-sdk/server";
import { myStore, myUploads, renderHostMarkdown } from "./host-adapters.js";

const blog = createBlogServer({
  store: myStore,
  // Optional: omit if uploads are not configured (returns 501 on POST /api/admin/upload)
  // For S3/CDN uploads, implement store() only and omit load().
  uploads: myUploads,
  renderPostBody: (markdown, { locale }) =>
    renderMarkdownWithCitations(markdown, {
      locale,
      renderMarkdown: renderHostMarkdown,
    }),
  auth: {
    apiToken: process.env.BLOG_ADMIN_API_TOKEN,
    username: "admin",
    password: process.env.BLOG_ADMIN_PASSWORD,
  },
});

createServer(blog.toNodeHandler()).listen(3000);
```

## License

[MITNC-1.0 (MIT + NO CLAUDE)](./LICENSE) (`LicenseRef-MITNC-1.0`)
