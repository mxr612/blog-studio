<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Pure-PHP GFM Markdown renderer with html-embed, mermaid, and LaTeX math hoisting.
 */
final class MarkdownRenderer
{
    public const HTML_EMBED_LANGUAGE = 'html-embed';
    public const MERMAID_LANGUAGE = 'mermaid';

    /** @var array<string,string> */
    private array $linkDefs = [];

    /** @var array<string,int> */
    private array $usedHeadingIds = [];

    /**
     * @param array{math?:'html'|'plain'} $options
     */
    public static function render(string $markdown, array $options = []): string
    {
        $renderer = new self();

        return $renderer->renderDocument($markdown, $options['math'] ?? 'html');
    }

    public static function hasMath(string $html): bool
    {
        return str_contains($html, 'class="math-block"') || str_contains($html, 'class="math-inline"');
    }

    public static function hasMermaid(string $html): bool
    {
        return str_contains($html, 'class="mermaid-block"');
    }

    private function renderDocument(string $markdown, string $mathMode): string
    {
        $normalized = str_replace(["\r\n", "\r"], "\n", $markdown);
        $embedded = $this->hoistEmbeds($normalized);
        $diagrams = $this->hoistMermaid($embedded['markdown'], $normalized);
        $hoistedMath = $this->hoistMath($diagrams['markdown'], $mathMode, $normalized);

        $rawHtml = $this->parseMarkdownToHtml($hoistedMath['markdown']);
        $sanitized = HtmlSanitizer::sanitizeProse($rawHtml);

        foreach ($embedded['embeds'] as $index => $embedHtml) {
            $block = '<div class="html-embed">' . trim(HtmlSanitizer::sanitizeProse($embedHtml)) . '</div>';
            $token = ($embedded['token'])($index);
            $sanitized = str_replace('<p>' . $token . '</p>', $block, $sanitized);
            $sanitized = str_replace($token, $block, $sanitized);
        }

        foreach ($hoistedMath['formulas'] as $index => $formulaHtml) {
            $token = ($hoistedMath['token'])($index);
            $sanitized = str_replace('<p>' . $token . '</p>', $formulaHtml, $sanitized);
            $sanitized = str_replace($token, $formulaHtml, $sanitized);
        }

        foreach ($diagrams['diagrams'] as $index => $source) {
            $block = '<div class="mermaid-block"><pre class="mermaid-source"><code class="language-mermaid">'
                . self::escapeHtml($source) . '</code></pre></div>';
            $token = ($diagrams['token'])($index);
            $sanitized = str_replace('<p>' . $token . '</p>', $block, $sanitized);
            $sanitized = str_replace($token, $block, $sanitized);
        }

        return $sanitized;
    }

    private function saltFor(string $source): string
    {
        do {
            $salt = bin2hex(random_bytes(4));
        } while (str_contains($source, $salt));

        return $salt;
    }

    /**
     * @return array{markdown:string,token:callable(int):string,embeds:list<string>}
     */
    private function hoistEmbeds(string $markdown): array
    {
        $embeds = [];
        $salt = $this->saltFor($markdown);
        $token = static fn(int $index): string => "HTMLEMBED-{$salt}-{$index}-END";

        $out = preg_replace_callback(
            '/^(`{3,}|~{3,})[ \t]*html-embed[ \t]*\n([\s\S]*?)(?:\n)?^\1[ \t]*$/m',
            static function (array $m) use (&$embeds, $token): string {
                $embeds[] = $m[2];

                return "\n" . $token(count($embeds) - 1) . "\n";
            },
            $markdown
        );

        return [
            'markdown' => $out ?? $markdown,
            'token' => $token,
            'embeds' => $embeds,
        ];
    }

    /**
     * @return array{markdown:string,token:callable(int):string,diagrams:list<string>}
     */
    private function hoistMermaid(string $markdown, string $saltSource): array
    {
        $diagrams = [];
        $salt = $this->saltFor($saltSource);
        $token = static fn(int $index): string => "MERMAID-{$salt}-{$index}-END";
        $lines = explode("\n", $markdown);
        $out = [];
        $count = count($lines);
        $i = 0;

        while ($i < $count) {
            $line = $lines[$i];
            if (preg_match('/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/', $line, $open) !== 1) {
                $out[] = $line;
                $i++;
                continue;
            }
            $fence = $open[1];
            $char = $fence[0];
            $fenceLen = strlen($fence);
            $rawInfo = $open[2];
            $info = trim($rawInfo);

            if ($char === '`' && str_contains($rawInfo, '`')) {
                $out[] = $line;
                $i++;
                continue;
            }

            $closeIndex = -1;
            for ($j = $i + 1; $j < $count; $j++) {
                if (preg_match('/^ {0,3}(`{3,}|~{3,})[ \t]*$/', $lines[$j], $close) === 1) {
                    $closeFence = $close[1];
                    if ($closeFence[0] === $char && strlen($closeFence) >= $fenceLen) {
                        $closeIndex = $j;
                        break;
                    }
                }
            }

            if ($closeIndex < 0) {
                for ($k = $i; $k < $count; $k++) {
                    $out[] = $lines[$k];
                }
                break;
            }

            if (strtolower($info) === self::MERMAID_LANGUAGE) {
                $body = implode("\n", array_slice($lines, $i + 1, $closeIndex - $i - 1));
                if (trim($body) !== '') {
                    $diagrams[] = $body;
                    $out[] = '';
                    $out[] = $token(count($diagrams) - 1);
                    $out[] = '';
                    $i = $closeIndex + 1;
                    continue;
                }
            }

            for ($k = $i; $k <= $closeIndex; $k++) {
                $out[] = $lines[$k];
            }
            $i = $closeIndex + 1;
        }

        return [
            'markdown' => implode("\n", $out),
            'token' => $token,
            'diagrams' => $diagrams,
        ];
    }

    /**
     * @return array{markdown:string,token:callable(int):string,formulas:list<string>}
     */
    private function hoistMath(string $markdown, string $mathMode, string $saltSource): array
    {
        $formulas = [];
        $salt = $this->saltFor($saltSource);
        $token = static fn(int $index): string => "KATEX-{$salt}-{$index}-END";

        $renderFormula = static function (string $expr, bool $display) use ($mathMode): string {
            $trimmed = trim($expr);
            if ($mathMode === 'plain') {
                return self::escapeHtml($trimmed);
            }
            if ($display) {
                return '<div class="math-block" data-math-display="true">$$' . self::escapeHtml($trimmed) . '$$</div>';
            }

            return '<span class="math-inline" data-math-display="false">$' . self::escapeHtml($trimmed) . '$</span>';
        };

        $lines = explode("\n", $markdown);
        $segments = [];
        $buf = [];
        $inFence = null;
        foreach ($lines as $line) {
            if (preg_match('/^ {0,3}(`{3,}|~{3,})([^\n]*)$/', $line, $fm) === 1) {
                $marker = $fm[1];
                $char = $marker[0];
                $len = strlen($marker);
                $tail = trim($fm[2]);
                if ($inFence === null && !($char === '`' && str_contains($fm[2], '`'))) {
                    if ($buf !== []) {
                        $segments[] = ['code' => false, 'text' => implode("\n", $buf)];
                        $buf = [];
                    }
                    $inFence = ['char' => $char, 'len' => $len];
                    $buf[] = $line;
                    continue;
                }
                if ($inFence !== null && $inFence['char'] === $char && $len >= $inFence['len'] && $tail === '') {
                    $buf[] = $line;
                    $segments[] = ['code' => true, 'text' => implode("\n", $buf)];
                    $buf = [];
                    $inFence = null;
                    continue;
                }
            }
            $buf[] = $line;
        }
        if ($buf !== []) {
            $segments[] = ['code' => $inFence !== null, 'text' => implode("\n", $buf)];
        }

        $processed = [];
        foreach ($segments as $seg) {
            if ($seg['code']) {
                $processed[] = $seg['text'];
                continue;
            }
            $codeSpans = [];
            $text = preg_replace_callback('/(`+)([\s\S]*?)\1/', static function (array $m) use (&$codeSpans, $salt): string {
                $idx = count($codeSpans);
                $codeSpans[] = $m[0];

                return "INLINECODE-{$salt}-{$idx}-END";
            }, $seg['text']) ?? $seg['text'];

            $text = preg_replace_callback('/\$\$([\s\S]+?)\$\$/', static function (array $m) use (&$formulas, $token, $renderFormula): string {
                $formulas[] = $renderFormula($m[1], true);

                return $token(count($formulas) - 1);
            }, $text) ?? $text;

            $text = preg_replace_callback('/\\\\\[([\s\S]+?)\\\\\]/', static function (array $m) use (&$formulas, $token, $renderFormula): string {
                $formulas[] = $renderFormula($m[1], true);

                return $token(count($formulas) - 1);
            }, $text) ?? $text;

            $text = preg_replace_callback('/(?<!\\\\)\$(?!\$)(?!\s)([^\n$]*?\S)(?<!\s)\$/', static function (array $m) use (&$formulas, $token, $renderFormula): string {
                $formulas[] = $renderFormula($m[1], false);

                return $token(count($formulas) - 1);
            }, $text) ?? $text;

            foreach ($codeSpans as $idx => $codeRaw) {
                $text = str_replace("INLINECODE-{$salt}-{$idx}-END", $codeRaw, $text);
            }
            $processed[] = $text;
        }

        return [
            'markdown' => implode("\n", $processed),
            'token' => $token,
            'formulas' => $formulas,
        ];
    }

    private function parseMarkdownToHtml(string $markdown): string
    {
        $lines = explode("\n", $markdown);
        $this->linkDefs = [];
        $this->usedHeadingIds = [];

        $filtered = [];
        $inFence = null;
        foreach ($lines as $line) {
            if (preg_match('/^ {0,3}(`{3,}|~{3,})(.*)$/', $line, $fm) === 1) {
                $char = $fm[1][0];
                $len = strlen($fm[1]);
                if ($inFence === null && !($char === '`' && str_contains($fm[2], '`'))) {
                    $inFence = ['char' => $char, 'len' => $len];
                } elseif ($inFence !== null && $inFence['char'] === $char && $len >= $inFence['len'] && trim($fm[2]) === '') {
                    $inFence = null;
                }
                $filtered[] = $line;
                continue;
            }
            if ($inFence === null && preg_match('/^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"([^"]*)"|\'([^\']*)\'|\(([^)]*)\)))?\s*$/', $line, $dm) === 1) {
                $id = strtolower(trim($dm[1]));
                $this->linkDefs[$id] = $dm[2];
                continue;
            }
            $filtered[] = $line;
        }

        return $this->parseBlocks($filtered);
    }

    /**
     * @param list<string> $lines
     */
    private function parseBlocks(array $lines): string
    {
        $html = [];
        $n = count($lines);
        $i = 0;

        while ($i < $n) {
            $line = $lines[$i];
            if (trim($line) === '') {
                $i++;
                continue;
            }

            if (preg_match('/^ {0,3}(`{3,}|~{3,})([^\n]*)$/', $line, $fm) === 1) {
                $char = $fm[1][0];
                $len = strlen($fm[1]);
                $info = trim($fm[2]);
                if (!($char === '`' && str_contains($fm[2], '`'))) {
                    $codeLines = [];
                    $i++;
                    while ($i < $n) {
                        if (preg_match('/^ {0,3}(`{3,}|~{3,})[ \t]*$/', $lines[$i], $cm) === 1 && $cm[1][0] === $char && strlen($cm[1]) >= $len) {
                            $i++;
                            break;
                        }
                        $codeLines[] = $lines[$i];
                        $i++;
                    }
                    $lang = $info !== '' ? preg_split('/\s+/', $info)[0] : '';
                    $langAttr = $lang !== '' ? ' class="language-' . self::escapeHtml($lang) . '"' : '';
                    $codeText = self::escapeHtml(implode("\n", $codeLines));
                    if ($codeText !== '') {
                        $codeText .= "\n";
                    }
                    $html[] = '<pre><code' . $langAttr . '>' . $codeText . '</code></pre>';
                    continue;
                }
            }

            if (preg_match('/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/', $line, $hm) === 1) {
                $level = strlen($hm[1]);
                $rawText = trim((string) ($hm[2] ?? ''));
                $tag = 'h' . $level;
                $idAttr = '';
                if ($level === 2 || $level === 3) {
                    $idAttr = ' id="' . self::escapeHtml($this->uniqueHeadingId($rawText)) . '"';
                }
                $html[] = "<{$tag}{$idAttr}>" . $this->parseInline($rawText) . "</{$tag}>";
                $i++;
                continue;
            }

            if (preg_match('/^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/', $line) === 1) {
                $html[] = '<hr>';
                $i++;
                continue;
            }

            if (preg_match('/^ {0,3}> ?(.*)$/', $line) === 1) {
                $quoteLines = [];
                while ($i < $n) {
                    if (preg_match('/^ {0,3}> ?(.*)$/', $lines[$i], $qm) === 1) {
                        $quoteLines[] = $qm[1];
                        $i++;
                    } elseif (trim($lines[$i]) !== '' && $quoteLines !== [] && !$this->startsBlock($lines[$i])) {
                        $quoteLines[] = $lines[$i];
                        $i++;
                    } else {
                        break;
                    }
                }
                $html[] = '<blockquote>' . $this->parseBlocks($quoteLines) . '</blockquote>';
                continue;
            }

            if ($i + 1 < $n && str_contains($line, '|') && preg_match('/^ {0,3}\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$|^ {0,3}\|\s*:?-{3,}:?\s*\|?\s*$/', $lines[$i + 1]) === 1) {
                $headers = $this->splitTableRow($line);
                $alignSpecs = $this->splitTableRow($lines[$i + 1]);
                $alignments = array_map(static function (string $cell): string {
                    $c = trim($cell);
                    $left = str_starts_with($c, ':');
                    $right = str_ends_with($c, ':');
                    if ($left && $right) {
                        return 'center';
                    }
                    if ($right) {
                        return 'right';
                    }
                    if ($left) {
                        return 'left';
                    }

                    return '';
                }, $alignSpecs);
                $i += 2;
                $rows = [];
                while ($i < $n && trim($lines[$i]) !== '' && str_contains($lines[$i], '|') && !$this->startsBlock($lines[$i])) {
                    $rows[] = $this->splitTableRow($lines[$i]);
                    $i++;
                }
                $table = '<table><thead><tr>';
                foreach ($headers as $idx => $cell) {
                    $align = $alignments[$idx] ?? '';
                    $attr = $align !== '' ? ' align="' . $align . '"' : '';
                    $table .= "<th{$attr}>" . $this->parseInline(trim($cell)) . '</th>';
                }
                $table .= '</tr></thead>';
                if ($rows !== []) {
                    $table .= '<tbody>';
                    foreach ($rows as $row) {
                        $table .= '<tr>';
                        foreach ($headers as $idx => $_) {
                            $cell = $row[$idx] ?? '';
                            $align = $alignments[$idx] ?? '';
                            $attr = $align !== '' ? ' align="' . $align . '"' : '';
                            $table .= "<td{$attr}>" . $this->parseInline(trim($cell)) . '</td>';
                        }
                        $table .= '</tr>';
                    }
                    $table .= '</tbody>';
                }
                $table .= '</table>';
                $html[] = $table;
                continue;
            }

            if (preg_match('/^( {0,3})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/', $line) === 1) {
                [$listHtml, $nextIndex] = $this->parseList($lines, $i);
                $html[] = $listHtml;
                $i = $nextIndex;
                continue;
            }

            if (preg_match('/^ {0,3}<(?:div|p|section|article|aside|header|footer|figure|figcaption|details|summary|iframe|video|audio|table|blockquote|pre|hr|br|ul|ol|dl|img|a)\b/i', $line) === 1) {
                $htmlLines = [$line];
                $i++;
                while ($i < $n && trim($lines[$i]) !== '') {
                    $htmlLines[] = $lines[$i];
                    $i++;
                }
                $html[] = implode("\n", $htmlLines);
                continue;
            }

            $paraLines = [$line];
            $i++;
            while ($i < $n) {
                $next = $lines[$i];
                if (trim($next) === '') {
                    break;
                }
                if (count($paraLines) === 1 && preg_match('/^ {0,3}(=+|-+)[ \t]*$/', $next, $sm) === 1) {
                    $tag = $sm[1][0] === '=' ? 'h1' : 'h2';
                    $rawText = trim($paraLines[0]);
                    $idAttr = $tag === 'h2' ? ' id="' . self::escapeHtml($this->uniqueHeadingId($rawText)) . '"' : '';
                    $html[] = "<{$tag}{$idAttr}>" . $this->parseInline($rawText) . "</{$tag}>";
                    $paraLines = [];
                    $i++;
                    break;
                }
                if ($this->startsBlock($next)) {
                    break;
                }
                $paraLines[] = $next;
                $i++;
            }
            if ($paraLines !== []) {
                $joined = $this->joinParagraphLines($paraLines);
                $html[] = '<p>' . $this->parseInline($joined) . '</p>';
            }
        }

        return implode("\n", $html);
    }

    /**
     * @param list<string> $lines
     * @return array{0:string,1:int}
     */
    private function parseList(array $lines, int $start): array
    {
        $n = count($lines);
        preg_match('/^( {0,3})([-*+]|\d{1,9}[.)])[ \t]+(.*)$/', $lines[$start], $firstMatch);
        $baseIndent = strlen($firstMatch[1]);
        $isOrdered = preg_match('/^\d/', $firstMatch[2]) === 1;
        $startAttr = '';
        if ($isOrdered) {
            $startNum = (int) $firstMatch[2];
            if ($startNum !== 1) {
                $startAttr = ' start="' . $startNum . '"';
            }
        }
        $tag = $isOrdered ? 'ol' : 'ul';
        $items = [];
        $i = $start;
        $loose = false;

        while ($i < $n) {
            $line = $lines[$i];
            if (trim($line) === '') {
                $j = $i;
                while ($j < $n && trim($lines[$j]) === '') {
                    $j++;
                }
                if ($j < $n && preg_match('/^( *)' . ($isOrdered ? '\d{1,9}[.)]' : '[-*+]') . '[ \t]+/', $lines[$j], $nm) === 1 && strlen($nm[1]) <= $baseIndent + 3) {
                    $loose = true;
                    $i = $j;
                    continue;
                }
                break;
            }
            if (preg_match('/^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/', $line, $m) !== 1) {
                break;
            }
            $indent = strlen($m[1]);
            $itemOrdered = preg_match('/^\d/', $m[2]) === 1;
            if ($indent < $baseIndent || $indent > $baseIndent + 3 || $itemOrdered !== $isOrdered) {
                break;
            }

            $itemLines = [$m[3]];
            $contentIndent = $indent + strlen($m[2]) + 1;
            $i++;
            while ($i < $n) {
                $sub = $lines[$i];
                if (trim($sub) === '') {
                    $k = $i;
                    while ($k < $n && trim($lines[$k]) === '') {
                        $k++;
                    }
                    if ($k < $n && preg_match('/^( +)/', $lines[$k], $im) === 1 && strlen($im[1]) >= $contentIndent) {
                        $itemLines[] = '';
                        $loose = true;
                        $i++;
                        continue;
                    }
                    break;
                }
                if (preg_match('/^( {0,' . ($baseIndent + 3) . '})([-*+]|\d{1,9}[.)])[ \t]+/', $sub) === 1) {
                    break;
                }
                if (preg_match('/^( +)(.*)$/', $sub, $sm) === 1 && strlen($sm[1]) >= 2) {
                    $strip = min(strlen($sm[1]), $contentIndent);
                    $itemLines[] = substr($sub, $strip);
                    $i++;
                    continue;
                }
                if (!$this->startsBlock($sub)) {
                    $itemLines[] = trim($sub);
                    $i++;
                    continue;
                }
                break;
            }
            $items[] = $itemLines;
        }

        $out = "<{$tag}{$startAttr}>";
        foreach ($items as $itemLines) {
            $first = $itemLines[0];
            $checkboxHtml = '';
            if (preg_match('/^\[([ xX])\][ \t]+(.*)$/', $first, $tm) === 1) {
                $checked = strtolower($tm[1]) === 'x' ? ' checked=""' : '';
                $checkboxHtml = '<input type="checkbox" disabled=""' . $checked . '> ';
                $itemLines[0] = $tm[2];
            }
            $inner = $this->parseBlocks($itemLines);
            if (!$loose && str_starts_with($inner, '<p>') && substr_count($inner, '<p>') === 1 && str_ends_with($inner, '</p>')) {
                $inner = substr($inner, 3, -4);
                $out .= '<li>' . $checkboxHtml . $inner . '</li>';
            } elseif ($checkboxHtml !== '' && str_starts_with($inner, '<p>')) {
                $out .= '<li><p>' . $checkboxHtml . substr($inner, 3) . '</li>';
            } else {
                $out .= '<li>' . $checkboxHtml . $inner . '</li>';
            }
        }
        $out .= "</{$tag}>";

        return [$out, $i];
    }

    private function startsBlock(string $line): bool
    {
        return preg_match('/^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|(?:[-*+]|\d{1,9}[.)])[ \t]+|(?:\*[ \t]*){3,}$|(?:-[ \t]*){3,}$|(?:_[ \t]*){3,}$)/', $line) === 1;
    }

    /**
     * @param list<string> $lines
     */
    private function joinParagraphLines(array $lines): string
    {
        $out = '';
        $count = count($lines);
        foreach ($lines as $idx => $line) {
            if ($idx === $count - 1) {
                $out .= trim($line);
            } elseif (str_ends_with($line, '  ')) {
                $out .= rtrim($line) . "<br>\n";
            } elseif (str_ends_with($line, '\\')) {
                $out .= substr($line, 0, -1) . "<br>\n";
            } else {
                $out .= trim($line) . "\n";
            }
        }

        return $out;
    }

    /**
     * @return list<string>
     */
    private function splitTableRow(string $line): array
    {
        $trimmed = trim($line);
        if (str_starts_with($trimmed, '|')) {
            $trimmed = substr($trimmed, 1);
        }
        if (str_ends_with($trimmed, '|') && !str_ends_with($trimmed, '\\|')) {
            $trimmed = substr($trimmed, 0, -1);
        }

        $cells = preg_split('/(?<!\\\\)\|/', $trimmed);
        if (!is_array($cells)) {
            return [$trimmed];
        }

        return array_map(static fn(string $c): string => str_replace('\\|', '|', $c), $cells);
    }

    private function uniqueHeadingId(string $rawText): string
    {
        $plain = trim(strip_tags($this->parseInline($rawText)));
        $id = strtolower($plain);
        $id = preg_replace('/[^\p{L}\p{N}]+/u', '-', $id) ?? '';
        $id = trim($id, '-');
        if ($id === '') {
            $id = 'section';
        }
        $base = $id;
        $n = 2;
        while (isset($this->usedHeadingIds[$id])) {
            $id = $base . '-' . $n++;
        }
        $this->usedHeadingIds[$id] = 1;

        return $id;
    }

    private function parseInline(string $text): string
    {
        $out = '';
        $len = strlen($text);
        $i = 0;

        while ($i < $len) {
            $ch = $text[$i];

            if (substr($text, $i, 5) === "<br>\n") {
                $out .= "<br>\n";
                $i += 5;
                continue;
            }

            if ($ch === '\\' && $i + 1 < $len && preg_match('/[!"#$%&\'()*+,\-.\/:;<=>?@\[\\\\\]^_`{|}~]/', $text[$i + 1]) === 1) {
                $out .= self::escapeHtml($text[$i + 1]);
                $i += 2;
                continue;
            }

            if ($ch === '`') {
                $tickLen = 0;
                while ($i + $tickLen < $len && $text[$i + $tickLen] === '`') {
                    $tickLen++;
                }
                $closePattern = '/(?<!`)' . str_repeat('`', $tickLen) . '(?!`)/';
                if (preg_match($closePattern, $text, $cm, PREG_OFFSET_CAPTURE, $i + $tickLen) === 1) {
                    $closePos = (int) $cm[0][1];
                    $inner = substr($text, $i + $tickLen, $closePos - ($i + $tickLen));
                    $inner = str_replace("\n", ' ', $inner);
                    if (strlen($inner) >= 2 && $inner[0] === ' ' && $inner[strlen($inner) - 1] === ' ' && trim($inner) !== '') {
                        $inner = substr($inner, 1, -1);
                    }
                    $out .= '<code>' . self::escapeHtml($inner) . '</code>';
                    $i = $closePos + $tickLen;
                    continue;
                }
                $out .= str_repeat('`', $tickLen);
                $i += $tickLen;
                continue;
            }

            if ($ch === '<' && preg_match('/\A<(?:\/?[a-zA-Z][a-zA-Z0-9-]*\b[^>]*|!--[\s\S]*?--)>/', substr($text, $i), $htmlMatch) === 1) {
                $out .= $htmlMatch[0];
                $i += strlen($htmlMatch[0]);
                continue;
            }

            if ($ch === '<' && preg_match('/\A<((?:https?:\/\/|mailto:)[^\s>]+)>/i', substr($text, $i), $am) === 1) {
                $href = $am[1];
                $attrs = preg_match('/^https?:\/\//i', $href) === 1 ? ' target="_blank" rel="noopener"' : '';
                $out .= '<a href="' . self::escapeHtml($href) . '"' . $attrs . '>' . self::escapeHtml($href) . '</a>';
                $i += strlen($am[0]);
                continue;
            }

            if ($ch === '!' && $i + 1 < $len && $text[$i + 1] === '[') {
                $parsed = $this->tryParseLinkOrImage($text, $i + 1);
                if ($parsed !== null) {
                    $alt = self::escapeHtml($parsed['label']);
                    $src = self::escapeHtml($parsed['href']);
                    $titleAttr = $parsed['title'] !== '' ? ' title="' . self::escapeHtml($parsed['title']) . '"' : '';
                    $out .= '<img src="' . $src . '" alt="' . $alt . '"' . $titleAttr . ' loading="lazy">';
                    $i = $parsed['next'];
                    continue;
                }
            }

            if ($ch === '[') {
                $parsed = $this->tryParseLinkOrImage($text, $i);
                if ($parsed !== null) {
                    $href = $parsed['href'];
                    $extra = preg_match('/^https?:\/\//i', $href) === 1 ? ' target="_blank" rel="noopener"' : '';
                    $titleAttr = $parsed['title'] !== '' ? ' title="' . self::escapeHtml($parsed['title']) . '"' : '';
                    $out .= '<a href="' . self::escapeHtml($href) . '"' . $titleAttr . $extra . '>' . $this->parseInline($parsed['label']) . '</a>';
                    $i = $parsed['next'];
                    continue;
                }
            }

            if ($ch === '~' && $i + 1 < $len && $text[$i + 1] === '~') {
                if (preg_match('/\A~~(?!\s)([\s\S]+?)(?<!\s)~~/', substr($text, $i), $dm) === 1) {
                    $out .= '<del>' . $this->parseInline($dm[1]) . '</del>';
                    $i += strlen($dm[0]);
                    continue;
                }
            }

            if ($ch === '*' || $ch === '_') {
                if (substr($text, $i, 3) === $ch . $ch . $ch) {
                    $q = preg_quote($ch . $ch . $ch, '/');
                    if (preg_match('/\A' . $q . '(?!\s)([\s\S]+?)(?<!\s)' . $q . '/', substr($text, $i), $em) === 1) {
                        $out .= '<strong><em>' . $this->parseInline($em[1]) . '</em></strong>';
                        $i += strlen($em[0]);
                        continue;
                    }
                }
                if ($i + 1 < $len && $text[$i + 1] === $ch) {
                    $q = preg_quote($ch . $ch, '/');
                    if (preg_match('/\A' . $q . '(?!\s)([\s\S]+?)(?<!\s)' . $q . '/', substr($text, $i), $em) === 1) {
                        $out .= '<strong>' . $this->parseInline($em[1]) . '</strong>';
                        $i += strlen($em[0]);
                        continue;
                    }
                }
                if (
                    ($ch === '*' || $i === 0 || !ctype_alnum($text[$i - 1]))
                    && preg_match('/\A' . preg_quote($ch, '/') . '(?!\s)([^\n]+?)(?<!\s)' . preg_quote($ch, '/') . ($ch === '_' ? '(?![a-zA-Z0-9])' : '') . '/', substr($text, $i), $em) === 1
                ) {
                    $out .= '<em>' . $this->parseInline($em[1]) . '</em>';
                    $i += strlen($em[0]);
                    continue;
                }
            }

            if (($ch === 'h' || $ch === 'H') && ($i === 0 || preg_match('/[\s(>]/', $text[$i - 1]) === 1)
                && preg_match('/\Ahttps?:\/\/[^\s<>"\'\x60)\]]+/i', substr($text, $i), $um) === 1
            ) {
                $url = rtrim($um[0], '.,;:!?');
                $out .= '<a href="' . self::escapeHtml($url) . '" target="_blank" rel="noopener">' . self::escapeHtml($url) . '</a>';
                $i += strlen($url);
                continue;
            }

            if (ord($ch) >= 0x80) {
                $chunkLen = 1;
                while ($i + $chunkLen < $len && ord($text[$i + $chunkLen]) >= 0x80) {
                    $chunkLen++;
                }
                $out .= self::escapeHtml(substr($text, $i, $chunkLen));
                $i += $chunkLen;
                continue;
            }

            $out .= self::escapeHtml($ch);
            $i++;
        }

        return $out;
    }

    /**
     * @return array{label:string,href:string,title:string,next:int}|null
     */
    private function tryParseLinkOrImage(string $text, int $openBracket): ?array
    {
        $len = strlen($text);
        $depth = 0;
        $pos = $openBracket;
        $closeBracket = -1;

        while ($pos < $len) {
            $c = $text[$pos];
            if ($c === '\\') {
                $pos += 2;
                continue;
            }
            if ($c === '[') {
                $depth++;
            } elseif ($c === ']') {
                $depth--;
                if ($depth === 0) {
                    $closeBracket = $pos;
                    break;
                }
            }
            $pos++;
        }
        if ($closeBracket < 0) {
            return null;
        }
        $label = substr($text, $openBracket + 1, $closeBracket - $openBracket - 1);
        $after = $closeBracket + 1;

        if ($after < $len && $text[$after] === '(') {
            $rest = substr($text, $after + 1);
            if (preg_match('/\A\s*(?:<([^>\n]+)>|([^\s)]+(?:\([^\s)]*\)[^\s)]*)*))\s*(?:(?:"([^"]*)"|\'([^\']*)\'))?\s*\)/', $rest, $m) === 1) {
                $href = $m[1] !== '' ? $m[1] : $m[2];
                $title = $m[3] ?? ($m[4] ?? '');

                return [
                    'label' => $label,
                    'href' => $href,
                    'title' => $title,
                    'next' => $after + 1 + strlen($m[0]),
                ];
            }
        }

        if ($after < $len && $text[$after] === '[') {
            $endRef = strpos($text, ']', $after + 1);
            if ($endRef !== false) {
                $refId = strtolower(trim(substr($text, $after + 1, $endRef - $after - 1)));
                if ($refId === '') {
                    $refId = strtolower(trim($label));
                }
                if (isset($this->linkDefs[$refId])) {
                    return [
                        'label' => $label,
                        'href' => $this->linkDefs[$refId],
                        'title' => '',
                        'next' => $endRef + 1,
                    ];
                }
            }
        }

        $shortId = strtolower(trim($label));
        if (isset($this->linkDefs[$shortId])) {
            return [
                'label' => $label,
                'href' => $this->linkDefs[$shortId],
                'title' => '',
                'next' => $after,
            ];
        }

        return null;
    }

    private static function escapeHtml(string $text): string
    {
        return htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }
}
