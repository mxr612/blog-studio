<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\BlogConfig;
use BlogStudio\Blog\BlogDatabase;
use BlogStudio\Blog\BlogStore;
use BlogStudio\Blog\BlogViewHelper;
use BlogStudio\Blog\PostUrl;
use PHPUnit\Framework\TestCase;

final class BlogViewHelperTest extends TestCase
{
    private BlogStore $store;
    private BlogViewHelper $view;

    protected function setUp(): void
    {
        $pdo = BlogDatabase::open(':memory:');
        $config = new BlogConfig(siteUrl: 'https://example.test', siteTitle: 'Demo');
        $this->store = new BlogStore($pdo, $config->siteKey);
        $this->view = new BlogViewHelper($this->store, $config);
    }

    /**
     * @param array<string,mixed> $overrides
     * @return array<string,mixed>
     */
    private function seedPost(array $overrides = []): array
    {
        $title = (string) ($overrides['title'] ?? '发布 <新版>');
        $summary = (string) ($overrides['summary'] ?? '摘要 & 说明');
        $body = (string) ($overrides['body'] ?? "# 标题\n\n正文段落，含 \$x^2\$ 公式。");

        return $this->store->createPost(array_merge([
            'title' => $title,
            'summary' => $summary,
            'body' => $body,
            'status' => 'published',
            'tags' => ['release', 'a&b'],
            'slug' => 'post-' . bin2hex(random_bytes(4)),
            'sourceLocale' => 'zh',
            'translations' => [
                'zh' => [
                    'title' => $title,
                    'summary' => $summary,
                    'body' => $body,
                    'source' => 'author',
                    'status' => 'ready',
                    'contentHash' => 'hash-zh',
                    'updatedAt' => '2026-11-20T08:00:00.000Z',
                ],
                'en' => [
                    'title' => 'Launch Release',
                    'summary' => 'Summary text',
                    'body' => "# Heading\n\nEnglish body paragraph.",
                    'source' => 'ai',
                    'status' => 'ready',
                    'contentHash' => 'hash-zh',
                    'updatedAt' => '2026-11-20T08:05:00.000Z',
                ],
            ],
            'publishedAt' => '2026-11-20T08:00:00.000Z',
            'now' => '2026-11-20T08:00:00.000Z',
        ], $overrides));
    }

    public function testLocalizationHiddenAndScheduledPosts(): void
    {
        self::assertFalse($this->view->hasPosts());

        $pub = $this->seedPost(['title' => 'Hello World', 'slug' => 'launch-1234abcd']);
        self::assertTrue($this->view->hasPosts());
        $slug = PostUrl::publicSlug($pub);

        $enPost = $this->view->find($slug, 'en');
        self::assertNotNull($enPost);
        self::assertSame('Launch Release', $enPost['title']);
        self::assertStringContainsString('English body paragraph', $enPost['html']);

        $zhPost = $this->view->find($slug, 'zh-CN');
        self::assertNotNull($zhPost);
        self::assertTrue($zhPost['hasMath']);

        $hidden = $this->seedPost([
            'title' => 'Hidden Note',
            'status' => 'hidden',
            'slug' => 'hidden-note-1234abcd',
            'publishedAt' => '2026-11-21T00:00:00.000Z',
        ]);
        self::assertNotNull($this->view->find(PostUrl::publicSlug($hidden), 'zh-CN'));
        self::assertCount(1, $this->view->posts('zh-CN'));

        $scheduled = $this->seedPost([
            'title' => 'Future Note',
            'status' => 'published',
            'slug' => 'future-note-1234abcd',
            'publishedAt' => '2099-01-01T00:00:00.000Z',
        ]);
        $schedSlug = PostUrl::publicSlug($scheduled);
        self::assertNull($this->view->find($schedSlug, 'en', false));
        self::assertNotNull($this->view->find($schedSlug, 'en', true));
    }

    public function testPaginationLinksAndRssXmlEscaping(): void
    {
        for ($i = 1; $i <= 12; $i++) {
            $day = str_pad((string) $i, 2, '0', STR_PAD_LEFT);
            $this->seedPost([
                'title' => 'Post & <#' . $i . '>',
                'summary' => 'Summary <' . $i . '> & detail',
                'slug' => "post-{$i}-abcd1234",
                'publishedAt' => "2026-11-{$day}T10:00:00.000Z",
            ]);
        }

        $page1 = $this->view->paginatedPosts('zh-CN', 1, 10);
        $page2 = $this->view->paginatedPosts('zh-CN', 2, 10);
        self::assertSame(12, $page1['total']);
        self::assertSame(2, $page1['totalPages']);
        self::assertCount(10, $page1['items']);
        self::assertCount(2, $page2['items']);

        $this->store->createLink([
            'name' => 'Visible',
            'url' => 'https://visible.example',
            'description' => 'desc',
            'image' => null,
            'sort' => 1,
            'isActive' => true,
        ]);
        $this->store->createLink([
            'name' => 'Inactive',
            'url' => 'https://inactive.example',
            'description' => null,
            'image' => null,
            'sort' => 2,
            'isActive' => false,
        ]);
        self::assertCount(1, $this->view->links());

        $posts = $this->view->posts('zh-CN');
        $xml = $this->view->rssXml(
            '博客',
            '描述',
            'https://x.test/blog',
            'https://x.test/blog/feed.xml',
            'zh-CN',
            $posts,
            static fn(array $p): string => 'https://x.test/blog/' . $p['slug']
        );
        $doc = simplexml_load_string($xml);
        self::assertNotFalse($doc);
        self::assertCount(12, $doc->channel->item);
        self::assertSame('Post & <#12>', (string) $doc->channel->item[0]->title);
    }
}
