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

        $draftSlug = PostUrl::resolvePostSlug(null, 'draft', 'My Draft', '12345678-1234-4234-8234-123456789abc');
        self::assertSame('draft-12345678-1234-4234-8234-123456789abc', $draftSlug);

        $pubSlug = PostUrl::resolvePostSlug($draftSlug, 'published', 'First Post!', '12345678-1234-4234-8234-123456789abc');
        self::assertSame('first-post-12345678', $pubSlug);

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
        $publicSlug = PostUrl::publicSlug(['id' => $id, 'title' => 'Renamed Post', 'slug' => $pubSlug]);
        self::assertSame(PostUrl::encodePostId($id) . '-renamed-post', $publicSlug);
        self::assertSame('/blog/' . $publicSlug, PostUrl::publicPath(['id' => $id, 'title' => 'Renamed Post']));
    }
}
