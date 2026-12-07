# `@mxr612/blog-vue`

Vue 3 composables (`useBlogClient`, `useBlogPosts`, `useBlogPost`, `useBlogComments`, `useCitationPopover`, `useMermaid`), UI components (`BlogArticleContent`, `BlogCommentSection`, `BlogImageLightbox`, `BlogLocalDateTime`), and default prose/citation/lightbox stylesheet (`@mxr612/blog-vue/styles.css`).

## Installation

```bash
pnpm add @mxr612/blog-vue @mxr612/blog-sdk
```

Optional peer dependency for Mermaid diagrams:

```bash
pnpm add mermaid
```

## Quickstart

```ts
import "@mxr612/blog-vue/styles.css";
import {
  BlogArticleContent,
  BlogCommentSection,
  BlogImageLightbox,
  provideBlogClient,
} from "@mxr612/blog-vue";
import { createPublicBlogClient } from "@mxr612/blog-sdk";
```

## License

MIT
