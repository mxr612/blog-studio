# `@mxr612/blog-sdk`

Unified TypeScript SDK for **Blog Studio Protocol v2** with subpath exports for browser/isomorphic code, Node/Web Standard servers, and Nuxt/H3 backends.

## Installation

```bash
pnpm add @mxr612/blog-sdk
```

> Server adapters require **Node >= 22.5.0** (uses built-in `node:sqlite`).

## Entry Points

- **`@mxr612/blog-sdk`** (`./protocol`): Zero-Node isomorphic protocol types, Base58 ObjectId URL codec, SHA-256 PoW solver, typed public API client (`createPublicBlogClient`), pagination & draft comparison helpers.
- **`@mxr612/blog-sdk/server`**: Web Standard + Node HTTP router (`createBlogServer`), `SqliteBlogStore`, `MemoryBlogStore`, `createLocalFileUploadStore`, GFM/KaTeX/Mermaid/BibTeX Markdown renderer & HTML sanitizer, OpenAI-compatible AI enrichment, RSS generator, CLI manifest/bundle builder.
- **`@mxr612/blog-sdk/nuxt`**: H3/Nitro event handler wrapper (`toH3BlogHandler`) and Nuxt runtime config resolver (`resolveNuxtBlogOptions`).

## Quickstart

```ts
import { createServer } from "node:http";
import {
  createBlogServer,
  createLocalFileUploadStore,
  SqliteBlogStore,
} from "@mxr612/blog-sdk/server";

const blog = createBlogServer({
  store: new SqliteBlogStore("./data/blog.sqlite"),
  uploads: createLocalFileUploadStore("./data/uploads"),
  auth: {
    apiToken: process.env.BLOG_ADMIN_API_TOKEN,
    adminUsername: "admin",
    adminPassword: process.env.BLOG_ADMIN_PASSWORD,
  },
});

createServer(blog.toNodeHandler()).listen(3000);
```

## License

MIT
