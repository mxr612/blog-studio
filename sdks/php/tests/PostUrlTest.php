<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\PostUrl;
use PHPUnit\Framework\TestCase;

final class PostUrlTest extends TestCase
{
    public function testEncodeAndDecodeObjectIdRoundTripsAndValidates(): void
    {
        $samples = [
            '000000000000000000000000',
            '000000000000000000000001',
            '65f1b2c3d4e5f60708090a0b',
            'ffffffffffffffffffffffff',
        ];
        foreach ($samples as $id) {
            $encoded = PostUrl::encodePostId($id);
            self::assertSame($id, PostUrl::decodePostId($encoded));
            self::assertSame($id, PostUrl::decodePostId($id));
        }

        self::assertNull(PostUrl::decodePostId('0OIl'));
        self::assertNull(PostUrl::decodePostId('abc'));
        self::assertNull(PostUrl::decodePostId('not-an-id'));
        self::assertTrue(PostUrl::isObjectId(PostUrl::generateObjectId()));
    }

    public function testTitleSlugAndResolvePostSlugBehavior(): void
    {
        self::assertSame('hello-world-2026', PostUrl::postTitleSlug('Hello, World! 2026'));
        self::assertSame('post', PostUrl::postTitleSlug('纯中文标题没有英文'));
        self::assertSame(str_repeat('a', 59), PostUrl::postTitleSlug(str_repeat('a', 59) . '-word'));

        self::assertSame('pure-chinese-title', PostUrl::resolveTitleSlug([
            'title' => '纯中文标题',
            'translations' => [
                'en' => ['title' => 'Pure Chinese Title', 'status' => 'ready'],
            ],
        ]));
        self::assertSame('talking-about-ai-writing-in-2026', PostUrl::resolveTitleSlug([
            'title' => '2026年聊聊 AI 写作',
            'translations' => [
                'en' => ['title' => 'Talking About AI Writing in 2026', 'status' => 'ready'],
            ],
        ]));
        self::assertSame('post', PostUrl::resolveTitleSlug([
            'title' => '纯中文标题',
            'translations' => [
                'en' => ['title' => 'Failed Translation', 'status' => 'failed'],
            ],
        ]));
        self::assertSame('2026-ai', PostUrl::resolveTitleSlug([
            'title' => '2026年聊聊 AI 写作',
            'translations' => [
                'en' => ['title' => 'Missing Translation', 'status' => 'missing'],
            ],
        ]));
        self::assertSame('2026-ai', PostUrl::resolveTitleSlug([
            'title' => '2026年聊聊 AI 写作',
            'translations' => [
                'en' => ['title' => '还是纯中文', 'status' => 'ready'],
            ],
        ]));

        $draftSlug = PostUrl::resolvePostSlug(null, 'draft', 'My Draft', '12345678-1234-4234-8234-123456789abc');
        self::assertSame('draft-12345678-1234-4234-8234-123456789abc', $draftSlug);

        $pubSlug = PostUrl::resolvePostSlug($draftSlug, 'published', 'First Post!', '12345678-1234-4234-8234-123456789abc');
        self::assertSame('first-post-12345678', $pubSlug);

        self::assertSame(
            'english-title-from-translation-12345678',
            PostUrl::resolvePostSlug(
                $draftSlug,
                'published',
                '纯中文标题',
                '12345678-1234-4234-8234-123456789abc',
                null,
                ['en' => ['title' => 'English Title From Translation', 'status' => 'ready']]
            )
        );

        self::assertSame($pubSlug, PostUrl::resolvePostSlug($pubSlug, 'published', 'Renamed Post'));

        self::assertSame(
            'shared-cross-site-abcd1234',
            PostUrl::resolvePostSlug($draftSlug, 'draft', 'My Draft', '12345678-1234-4234-8234-123456789abc', 'Shared-Cross-Site-ABCD1234')
        );
        self::assertSame(
            'first-post-12345678',
            PostUrl::resolvePostSlug(null, 'published', 'First Post!', '12345678-1234-4234-8234-123456789abc', $draftSlug)
        );
        self::assertTrue(PostUrl::isValidSlug('shared-post-1'));
        self::assertFalse(PostUrl::isValidSlug('invalid slug!'));

        $id = '6751a2b3c4d5e6f708090a0b';
        $encodedId = PostUrl::encodePostId($id);
        $publicSlug = PostUrl::publicSlug(['id' => $id, 'title' => 'Renamed Post', 'slug' => $pubSlug]);
        self::assertSame($encodedId . '-renamed-post', $publicSlug);
        self::assertSame('/blog/' . $publicSlug, PostUrl::publicPath(['id' => $id, 'title' => 'Renamed Post']));

        self::assertSame(
            $encodedId . '-english-semantic-slug',
            PostUrl::publicSlug([
                'id' => $id,
                'title' => '纯中文标题',
                'slug' => 'post-12345678',
                'translations' => [
                    'en' => ['title' => 'English Semantic Slug', 'status' => 'ready'],
                ],
            ])
        );
        self::assertSame(
            '/blog/' . $encodedId . '-english-semantic-slug',
            PostUrl::publicPath([
                'id' => $id,
                'title' => '纯中文标题',
                'slug' => 'post-12345678',
                'publicSlug' => $encodedId . '-english-semantic-slug',
            ])
        );
        self::assertSame(
            $encodedId . '-hello-ascii-fallback',
            PostUrl::publicSlug([
                'id' => $id,
                'title' => 'Hello ASCII Fallback',
                'slug' => 'post-12345678',
                'publicSlug' => PostUrl::encodePostId('000000000000000000000001') . '-wrong-id',
            ])
        );
        self::assertSame(
            $encodedId . '-hello-ascii-fallback',
            PostUrl::publicSlug([
                'id' => $id,
                'title' => 'Hello ASCII Fallback',
                'slug' => 'post-12345678',
                'publicSlug' => $encodedId . '-post',
            ])
        );
    }
}
