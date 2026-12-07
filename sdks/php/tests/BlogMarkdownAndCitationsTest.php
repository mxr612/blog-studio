<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\BibtexCitations;
use BlogStudio\Blog\HtmlSanitizer;
use BlogStudio\Blog\MarkdownRenderer;
use PHPUnit\Framework\TestCase;

final class BlogMarkdownAndCitationsTest extends TestCase
{
    public function testSanitizerStripsScriptsEventHandlersAndBadSchemes(): void
    {
        $dirty = '<p onclick="alert(1)">Ok</p>'
            . '<script>evil()</script>'
            . '<a href="JaVaScRiPt:alert(2)">Bad</a>'
            . '<a href="//cdn.example.com/file.js">Proto</a>'
            . '<img src="data:image/svg+xml;base64,abc" alt="x">'
            . '<img src="data:image/png;base64,iVBORw0=" alt="ok">';

        $clean = HtmlSanitizer::sanitizeProse($dirty);
        self::assertStringContainsString('<p>Ok</p>', $clean);
        self::assertStringNotContainsString('<script', $clean);
        self::assertStringNotContainsString('onclick', $clean);
        self::assertStringNotContainsString('javascript', strtolower($clean));
        self::assertStringContainsString('href="https://cdn.example.com/file.js"', $clean);
        self::assertStringNotContainsString('image/svg+xml', $clean);
        self::assertStringContainsString('data:image/png;base64,iVBORw0=', $clean);
    }

    public function testMarkdownRendersGfmTablesMathMermaidAndHtmlEmbed(): void
    {
        $md = <<<'MD'
## Architecture Overview

Formula $E = mc^2$ and `inline $not_math$` plus **bold** and ~~strike~~.

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

| Name | Score |
| :--- | ---: |
| Alpha | 95 |

```mermaid
graph TD
  A --> B
```

```html-embed
<figure style="text-align:center"><img src="/uploads/demo.png"><script>bad()</script></figure>
```
MD;

        $html = MarkdownRenderer::render($md);
        self::assertTrue(MarkdownRenderer::hasMath($html));
        self::assertTrue(MarkdownRenderer::hasMermaid($html));
        self::assertStringContainsString('<h2 id="architecture-overview">Architecture Overview</h2>', $html);
        self::assertStringContainsString('<span class="math-inline" data-math-display="false">$E = mc^2$</span>', $html);
        self::assertStringContainsString('<div class="math-block" data-math-display="true">', $html);
        self::assertStringContainsString('<code>inline $not_math$</code>', $html);
        self::assertStringContainsString('<table><thead><tr><th align="left">Name</th><th align="right">Score</th></tr></thead>', $html);
        self::assertStringContainsString('<div class="mermaid-block"><pre class="mermaid-source"><code class="language-mermaid">', $html);
        self::assertStringContainsString('<div class="html-embed"><figure', $html);
        self::assertStringNotContainsString('<script>', $html);
    }

    public function testBibtexParserAndPandocCitationRenderingAcrossStyles(): void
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

        $apa = BibtexCitations::renderMarkdownWithCitations($md, [
            'bibliography' => $bib,
            'citationStyle' => 'apa',
            'locale' => 'en',
        ]);
        self::assertStringContainsString('Smith &amp; Doe, 2024, p. 12', $apa);
        self::assertStringContainsString('(2024)', $apa);
        self::assertStringContainsString('citation-missing', $apa);
        self::assertStringContainsString('references-hanging', $apa);
        self::assertStringContainsString('https://doi.org/10.1000/test.1', $apa);
        self::assertStringContainsString('reference-backlink', $apa);

        $ieee = BibtexCitations::renderMarkdownWithCitations($md, [
            'bibliography' => $bib,
            'citationStyle' => 'ieee',
            'locale' => 'en',
        ]);
        self::assertStringContainsString('[1, p. 12], [2]', $ieee);
        self::assertStringContainsString('references-numeric', $ieee);

        $gb = BibtexCitations::renderMarkdownWithCitations($md, [
            'bibliography' => $bib,
            'citationStyle' => 'gb-t-7714',
            'locale' => 'zh',
        ]);
        self::assertStringContainsString('参考文献', $gb);
        self::assertStringContainsString('references-numeric', $gb);

        $chicago = BibtexCitations::renderMarkdownWithCitations($md, [
            'bibliography' => $bib,
            'citationStyle' => 'chicago',
            'locale' => 'en',
        ]);
        self::assertStringContainsString('Smith and Doe 2024, p. 12', $chicago);
    }
}
