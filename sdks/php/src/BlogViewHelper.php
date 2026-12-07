<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Instance-based view helper for server-rendered PHP websites integrating Protocol v2.
 */
final class BlogViewHelper
{
    public const SLUG_PATTERN = '/\A(?:draft-[0-9a-f-]+|[a-z0-9]+(?:-[a-z0-9]+)*|[1-9A-HJ-NP-Za-km-z]{17}(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?)\z/';

    public function __construct(
        private readonly BlogStore $store,
        private readonly ?BlogConfig $config = null,
    ) {}

    public function hasPosts(): bool
    {
        return $this->store->hasPublishedPosts();
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function posts(string $locale = 'zh'): array
    {
        $apiLocale = BlogHelper::toApiLocale($locale);
        $raw = $this->store->listPublishedPosts($apiLocale);

        return array_map(fn(array $post): array => $this->presentPost($post, $apiLocale, false), $raw);
    }

    /**
     * @return array{items:list<array<string,mixed>>,page:int,pageSize:int,totalPages:int,total:int,label:?string,pages:list<array{page:int,label:?string}>}
     */
    public function paginatedPosts(string $locale = 'zh', int $page = 1, int $pageSize = 10): array
    {
        $all = $this->posts($locale);
        $paged = BlogHelper::paginatePosts($all, $page, $pageSize);

        return [
            'items' => $paged['items'],
            'page' => $paged['page'],
            'pageSize' => $paged['pageSize'],
            'totalPages' => $paged['pageCount'],
            'total' => count($all),
            'label' => $paged['label'],
            'pages' => $paged['pages'],
        ];
    }

    /**
     * @return array<string,mixed>|null
     */
    public function find(string $slug, string $locale = 'zh', bool $includeScheduled = false): ?array
    {
        $apiLocale = BlogHelper::toApiLocale($locale);
        $raw = $this->store->findPublicPost($slug, $includeScheduled);
        if ($raw === null) {
            return null;
        }
        $localized = BlogHelper::localizePost($raw, $apiLocale);

        return $this->presentPost($localized, $apiLocale, true);
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function comments(string $postId): array
    {
        return $this->store->listPublicComments($postId);
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function links(): array
    {
        if ($this->config !== null && !$this->config->hasFeature('links')) {
            return [];
        }

        return $this->store->listPublicLinks();
    }

    public function formatDateTime(?string $iso, string $locale = 'zh'): string
    {
        if ($iso === null || trim($iso) === '') {
            return '';
        }
        $dt = BlogHelper::parseDateTime($iso);
        if ($dt === null) {
            return $iso;
        }
        if (BlogHelper::toApiLocale($locale) === 'zh') {
            return $dt->format('Y年n月j日');
        }

        return $dt->format('M j, Y');
    }

    public function slugFromPath(string $requestPath): ?string
    {
        if (preg_match('/\A\/blog\/([^\/?#]+)\z/', $requestPath, $m) !== 1) {
            return null;
        }
        $slug = rawurldecode($m[1]);

        return preg_match(self::SLUG_PATTERN, $slug) === 1 ? $slug : null;
    }

    /**
     * @param list<array<string,mixed>> $posts
     * @param callable(array<string,mixed>):string $urlForPost
     */
    public function rssXml(
        string $title,
        string $description,
        string $siteUrl,
        string $feedUrl,
        string $locale,
        array $posts,
        callable $urlForPost,
    ): string {
        $rssLang = BlogHelper::toApiLocale($locale) === 'zh' ? 'zh-cn' : 'en-us';
        $itemsXml = '';

        foreach (array_slice($posts, 0, 50) as $post) {
            $link = $urlForPost($post);
            $pubRaw = (string) ($post['publishedAt'] ?? $post['createdAt'] ?? '');
            $dt = $pubRaw !== '' ? BlogHelper::parseDateTime($pubRaw) : null;
            $pubDate = $dt !== null ? $dt->format(DATE_RSS) : gmdate(DATE_RSS);
            $bodyHtml = is_string($post['html'] ?? null)
                ? (string) $post['html']
                : BibtexCitations::renderMarkdownWithCitations((string) ($post['body'] ?? ''), [
                    'bibliography' => $post['bibliography'] ?? null,
                    'citationStyle' => $post['citationStyle'] ?? null,
                    'locale' => BlogHelper::toApiLocale($locale),
                    'math' => 'plain',
                ]);
            $descText = trim((string) ($post['summary'] ?? '')) !== ''
                ? (string) $post['summary']
                : substr(BlogHelper::plainText($bodyHtml), 0, 200);

            $categories = '';
            foreach (BlogHelper::normalizeTags($post['tags'] ?? []) as $tag) {
                $categories .= "\n      <category>" . self::xmlEscape($tag) . '</category>';
            }

            $itemsXml .= "\n    <item>"
                . "\n      <title>" . self::xmlEscape((string) ($post['title'] ?? '')) . '</title>'
                . "\n      <link>" . self::xmlEscape($link) . '</link>'
                . "\n      <guid isPermaLink=\"true\">" . self::xmlEscape($link) . '</guid>'
                . "\n      <pubDate>" . self::xmlEscape($pubDate) . '</pubDate>'
                . "\n      <description>" . self::xmlEscape($descText) . '</description>'
                . $categories
                . "\n    </item>";
        }

        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            . "<rss version=\"2.0\" xmlns:atom=\"http://www.w3.org/2005/Atom\">\n"
            . "  <channel>\n"
            . '    <title>' . self::xmlEscape($title) . "</title>\n"
            . '    <link>' . self::xmlEscape($siteUrl) . "</link>\n"
            . '    <description>' . self::xmlEscape($description) . "</description>\n"
            . '    <language>' . self::xmlEscape($rssLang) . "</language>\n"
            . '    <atom:link href="' . self::xmlEscape($feedUrl) . "\" rel=\"self\" type=\"application/rss+xml\" />"
            . $itemsXml . "\n"
            . "  </channel>\n"
            . "</rss>\n";
    }

    /**
     * @param array<string,mixed> $post
     * @return array<string,mixed>
     */
    private function presentPost(array $post, string $apiLocale, bool $renderBody): array
    {
        $publicSlug = PostUrl::publicSlug($post);
        $summary = (string) ($post['summary'] ?? '');
        $plainBody = trim(BlogHelper::plainText(MarkdownRenderer::render((string) ($post['body'] ?? ''), ['math' => 'plain'])));
        if ($summary === '' && $plainBody !== '') {
            $summary = mb_substr($plainBody, 0, 160, 'UTF-8');
        }

        $html = '';
        $hasMath = false;
        $hasMermaid = false;
        if ($renderBody) {
            $html = BibtexCitations::renderMarkdownWithCitations((string) ($post['body'] ?? ''), [
                'bibliography' => $post['bibliography'] ?? null,
                'citationStyle' => $post['citationStyle'] ?? null,
                'locale' => $apiLocale,
                'math' => 'html',
            ]);
            $hasMath = MarkdownRenderer::hasMath($html);
            $hasMermaid = MarkdownRenderer::hasMermaid($html);
        }

        return [
            'id' => (string) $post['id'],
            'slug' => $publicSlug,
            'rawSlug' => (string) $post['slug'],
            'title' => (string) ($post['title'] ?? ''),
            'summary' => $summary,
            'tags' => BlogHelper::normalizeTags($post['tags'] ?? []),
            'status' => (string) ($post['status'] ?? 'published'),
            'publishedAt' => $post['publishedAt'] ?? null,
            'createdAt' => (string) ($post['createdAt'] ?? ''),
            'updatedAt' => (string) ($post['updatedAt'] ?? ''),
            'html' => $html,
            'hasMath' => $hasMath,
            'hasMermaid' => $hasMermaid,
            'readingMinutes' => max(1, (int) ceil(max(1, mb_strlen($plainBody, 'UTF-8')) / 500)),
        ];
    }

    private static function xmlEscape(string $value): string
    {
        return htmlspecialchars($value, ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }
}
