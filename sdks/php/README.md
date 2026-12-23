# `mxr612/blog-php-sdk`

Zero-Node, storage-agnostic, renderer-agnostic PHP SDK implementing **Blog Studio Protocol v3** (`>= PHP 8.2`, `ext-json`, `ext-mbstring` — zero `PDO` or `DOMDocument` extensions required). See the [Blog Studio Protocol Specification](../../docs/protocol.md) for the full wire contract.

Provides:
- **`BlogApiRouter`**: Protocol v3 HTTP router (`/api/admin/*`, `/api/posts*`, `/api/links`, and optional `/uploads/*`) with static Bearer token, long-lived stateless signed Bearer key (`bsk1.`), and legacy HMAC `admin_session` cookie auth, host-pluggable rate limiting (`checkRateLimit` / `clearRateLimit`), host-pluggable comment verification (`verifyCommentSubmission`), host-pluggable public post rendering (`renderPostBody`), client-owned translation sync (`PUT /api/admin/posts/:id/translations`), deterministic SHA-256 uploads (`/uploads/<sha256>.<ext>`), spam rule auto-cascade, and dual `X-Blog-Studio-*` + legacy `X-Mxr612-*` compatibility headers.
- **`BlogStorageInterface`** & **`BlogUploadStorageInterface` / `BlogUploadReaderInterface`**: Storage contracts implemented by your database and object/local upload backend (returning `501 Upload storage not configured` when `$uploads === null`, and omitting `/uploads/*` serving when your adapter returns S3/CDN URLs via `BlogUploadStorageInterface` alone).
- **`BibtexCitations`** & **`CitationFrontmatter`**: Pure-PHP BibTeX parser, Pandoc citation tokenizer, YAML citation frontmatter codec (`citationStyle` + `bibliography` inside post `body`), and APA/IEEE/GB-T-7714/Chicago formatter taking a host `$options['renderMarkdown']` callback.
- [`assets/citations.js`](./assets/citations.js): Minimal zero-dependency vanilla JS helper for citation anchor scrolling and hover/click reference popovers.

## Installation

Distributed via both **Composer** (`mxr612/blog-php-sdk`) and **npm** (`@mxr612/blog-php-sdk`, shipping the PSR-4 `src/` files and `assets/citations.js`):

```bash
# Composer
composer require mxr612/blog-php-sdk

# or npm / pnpm (register `BlogStudio\Blog\` PSR-4 autoload pointing to staged `src/`)
pnpm add -D @mxr612/blog-php-sdk
```

## Quickstart

```php
<?php
require __DIR__ . '/vendor/autoload.php';

use BlogStudio\Blog\BibtexCitations;
use BlogStudio\Blog\BlogApiRouter;
use BlogStudio\Blog\BlogConfig;

$config = new BlogConfig(
    uploadUrlPrefix: '/uploads',
    siteUrl: 'https://example.com',
    siteTitle: 'My Blog',
    apiToken: getenv('BLOG_ADMIN_API_TOKEN') ?: '',
    adminUsername: 'admin',
    adminPasswordHash: password_hash('change-me', PASSWORD_BCRYPT),
);

$router = new BlogApiRouter(
    config: $config,
    store: $myStore,                 // implements BlogStudio\Blog\Storage\BlogStorageInterface
    uploads: $myUploads,             // optional BlogUploadStorageInterface / BlogUploadReaderInterface
    renderPostBody: fn(string $md, array $ctx): string => BibtexCitations::renderMarkdownWithCitations($md, [
        'renderMarkdown' => $myMarkdownRenderer,
        'locale' => $ctx['locale'] ?? 'en',
    ]),
);

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if ($router->isHandledPath($path)) {
    $router->handleFromGlobals()->emit();
    exit;
}
```

## License

[MITNC-1.0 (MIT + NO CLAUDE)](./LICENSE) (`LicenseRef-MITNC-1.0`)
