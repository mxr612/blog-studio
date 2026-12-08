<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\BibtexCitations;
use BlogStudio\Blog\CitationFrontmatter;
use BlogStudio\Blog\Tests\Fixtures\SimpleMarkdown;
use PHPUnit\Framework\TestCase;

final class BlogMarkdownAndCitationsTest extends TestCase
{
    public function testRenderRequiresRenderMarkdownCallback(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        BibtexCitations::renderMarkdownWithCitations('Hello [@smith2024].', []);
    }

    public function testCitationFrontmatterCodecPreservesHorizontalRules(): void
    {
        $bib = "@article{smith2024,\n  author = {Smith, Alice},\n  year = {2024}\n}";
        $embedded = CitationFrontmatter::embed('Body citing [@smith2024].', $bib, 'ieee');
        self::assertStringContainsString("citationStyle: ieee", $embedded);
        self::assertStringContainsString("bibliography: |-", $embedded);

        $extracted = CitationFrontmatter::extract($embedded);
        self::assertSame('ieee', $extracted['citationStyle']);
        self::assertSame($bib, $extracted['bibliography']);
        self::assertSame('Body citing [@smith2024].', $extracted['body']);
        self::assertNotNull($extracted['frontmatter']);

        self::assertSame('Plain body', CitationFrontmatter::embed('Plain body', null, 'apa'));

        $hrDoc = "---\n\nSection 1\n\n---\n\nSection 2";
        $hrExtracted = CitationFrontmatter::extract($hrDoc);
        self::assertNull($hrExtracted['frontmatter']);
        self::assertSame($hrDoc, $hrExtracted['body']);

        $otherYaml = "---\ntitle: Custom\n---\n\nBody";
        self::assertNull(CitationFrontmatter::extract($otherYaml)['frontmatter']);
    }

    public function testBibtexParserAndPandocCitationRenderingAcrossStylesAndXssProtection(): void
    {
        $bib = <<<'BIB'
@article{smith2024,
  author = {Smith, Alice and Doe, Bob},
  title = {Scale Psychometrics in Practice},
  journal = {Journal of Testing},
  volume = {12},
  number = {3},
  pages = {10--25},
  year = {2024},
  doi = {10.1000/test.1}
}

@book{chen2023,
  author = {Chen, Wei},
  title = {Modern Survey Methods},
  publisher = {Academic Press},
  year = {2023},
  url = {https://example.org/book}
}
BIB;

        $md = 'Evidence shows [@smith2024, p. 12; @chen2023] and unknown [@missing2020]. Re-citing [@smith2024].';
        $embeddedMd = CitationFrontmatter::embed($md, $bib, 'apa');

        $apa = BibtexCitations::renderMarkdownWithCitations($embeddedMd, [
            'renderMarkdown' => [SimpleMarkdown::class, 'render'],
            'locale' => 'en',
        ]);
        self::assertStringContainsString('Smith &amp; Doe, 2024, p. 12', $apa);
        self::assertStringContainsString('(2024)', $apa);
        self::assertStringContainsString('citation-missing', $apa);
        self::assertStringContainsString('references-hanging', $apa);
        self::assertStringContainsString('https://doi.org/10.1000/test.1', $apa);
        self::assertStringContainsString('reference-backlink', $apa);
        self::assertStringNotContainsString('citationStyle:', $apa);

        $ieee = BibtexCitations::renderMarkdownWithCitations($md, [
            'renderMarkdown' => [SimpleMarkdown::class, 'render'],
            'bibliography' => $bib,
            'citationStyle' => 'ieee',
            'locale' => 'en',
        ]);
        self::assertStringContainsString('[1, p. 12], [2]', $ieee);
        self::assertStringContainsString('references-numeric', $ieee);

        $gb = BibtexCitations::renderMarkdownWithCitations($md, [
            'renderMarkdown' => [SimpleMarkdown::class, 'render'],
            'bibliography' => $bib,
            'citationStyle' => 'gb-t-7714',
            'locale' => 'zh',
        ]);
        self::assertStringContainsString('参考文献', $gb);
        self::assertStringContainsString('references-numeric', $gb);

        $chicago = BibtexCitations::renderMarkdownWithCitations($md, [
            'renderMarkdown' => [SimpleMarkdown::class, 'render'],
            'bibliography' => $bib,
            'citationStyle' => 'chicago',
            'locale' => 'en',
        ]);
        self::assertStringContainsString('Smith and Doe 2024, p. 12', $chicago);

        // Pure-PHP citeproc sanitization strips XSS vectors while keeping safe inline tags
        $evilBib = <<<'BIB'
@article{evil2024,
  title = {<script>alert(1)</script><img src=x onerror=alert(2)>Safe Title},
  author = {Doe, <b onclick="alert(3)">Jane</b>},
  year = {2024},
  url = {javascript:alert(4)}
}
BIB;
        $safe = BibtexCitations::renderMarkdownWithCitations('Test [@evil2024].', [
            'renderMarkdown' => [SimpleMarkdown::class, 'render'],
            'bibliography' => $evilBib,
            'citationStyle' => 'apa',
            'locale' => 'en',
        ]);
        self::assertStringNotContainsString('<script', $safe);
        self::assertStringNotContainsString('<img', $safe);
        self::assertDoesNotMatchRegularExpression('/<[^>]*\bon\w+\s*=/i', $safe);
        self::assertDoesNotMatchRegularExpression('/href\s*=\s*["\']?javascript:/i', $safe);
        self::assertStringContainsString('&lt;script&gt;alert(1)&lt;/script&gt;', $safe);
        self::assertStringContainsString('Safe Title', $safe);
    }
}
