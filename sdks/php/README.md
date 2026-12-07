# `mxr612/blog-php-sdk`

Zero-Node standalone PHP SDK implementing **Blog Studio Protocol v2** (`>= PHP 8.2`, `pdo_sqlite`, `dom`, `mbstring`, `json`).

Provides:
- **`BlogApiRouter`**: Full Protocol v2 HTTP router (`/api/admin/*`, `/api/posts*`, `/api/comments/challenge`, `/api/links`, `/uploads/*`) with Bearer token + HMAC `admin_session` cookie auth, SQLite rate limiting, SHA-256 Proof-of-Work anti-spam, spam rule auto-cascade, OpenAI-compatible background enrichment hooks, and dual `X-Blog-Studio-*` + legacy `X-Mxr612-*` compatibility headers.
- **`BlogStore`** & **`BlogDatabase`**: SQLite WAL storage adapter with automatic 7-table schema initialization (`blog_meta`, `blog_posts`, `blog_comments`, `blog_comment_spam_rules`, `blog_friend_links`, `blog_pow_replays`, `blog_rate_limits`).
- **`MarkdownRenderer`** & **`BibtexCitations`**: Pure-PHP GFM Markdown, LaTeX math hoisting (`math-block` / `math-inline`), Mermaid fences, sanitized `html-embed`, and BibTeX/Pandoc citations (`apa`, `ieee`, `gb-t-7714`, `chicago`).
- **`BlogViewHelper`** + [`assets/blog-post.js`](./assets/blog-post.js): Template rendering helpers + vanilla JS enhancer for PoW comments, citation hover popovers, image lightbox, KaTeX, and Mermaid.

## Installation

Distributed via both **Composer** (`mxr612/blog-php-sdk`) and **npm** (`@mxr612/blog-php-sdk`, shipping the zero-dependency `src/` PSR-4 files and `assets/blog-post.js` for projects that stage assets via `pnpm` / Node without running Composer in production):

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

use BlogStudio\Blog\BlogApiRouter;
use BlogStudio\Blog\BlogConfig;

$config = new BlogConfig(
    sqlitePath: __DIR__ . '/data/blog.sqlite',
    uploadDir: __DIR__ . '/data/uploads',
    siteUrl: 'https://example.com',
    siteTitle: 'My Blog',
    apiToken: getenv('BLOG_ADMIN_API_TOKEN') ?: '',
    adminUsername: 'admin',
    adminPasswordHash: password_hash('change-me', PASSWORD_BCRYPT),
    ai: [
        'apiKey' => getenv('AI_API_KEY') ?: '',
        'baseUrl' => 'https://api.openai.com/v1',
        'model' => 'gpt-4o-mini',
    ],
);

$router = new BlogApiRouter($config);
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if ($router->isHandledPath($path)) {
    $router->handleFromGlobals()->emit();
    exit;
}

// Render HTML templates using the same store:
$view = $router->getViewHelper();
$paged = $view->paginatedPosts('en', page: 1);
```
