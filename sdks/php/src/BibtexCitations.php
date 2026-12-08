<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Pure-PHP BibTeX parser, Pandoc citation tokenizer, and APA/IEEE/GB-T-7714/Chicago formatter.
 */
final class BibtexCitations
{
    private const KEY_SEGMENT_PATTERN = '/\A(?<prefix>[\s\S]*?)(?<![A-Za-z0-9_])(?<suppress>-?)@(?<rawKey>[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~\/-]*)(?<after>[\s\S]*)\z/';

    /** @var list<array{0:string,1:string}> */
    private const LOCATOR_ALIASES = [
        ['/^(?:pp?\.?|pages?)\s+(.+)$/i', 'page'],
        ['/^(?:chap(?:ter)?s?\.?|ch\.?)\s+(.+)$/i', 'chapter'],
        ['/^(?:sect?(?:ion)?s?\.?|§)\s*(.+)$/i', 'section'],
        ['/^(?:fig(?:ure)?s?\.?)\s+(.+)$/i', 'figure'],
        ['/^(?:eq(?:uation)?s?\.?)\s+(.+)$/i', 'equation'],
        ['/^(?:vol(?:ume)?s?\.?)\s+(.+)$/i', 'volume'],
        ['/^(?:no\.?|issue)\s+(.+)$/i', 'issue'],
        ['/^(?:para(?:graph)?s?\.?|¶)\s*(.+)$/i', 'paragraph'],
        ['/^(?:lines?|ll?\.?)\s+(.+)$/i', 'line'],
        ['/^(?:notes?|n\.?)\s+(.+)$/i', 'note'],
        ['/^(?:part|pt\.?)\s+(.+)$/i', 'part'],
        ['/^(?:table|tbl\.?)\s+(.+)$/i', 'table'],
    ];

    public static function refDomId(string $key): string
    {
        if (preg_match('/\A[A-Za-z0-9_-]+\z/', $key) === 1) {
            return 'ref-' . $key;
        }
        $slug = trim((string) preg_replace('/[^A-Za-z0-9_-]+/', '-', $key), '-');
        $slug = substr($slug, 0, 32);
        if ($slug === '') {
            $slug = 'item';
        }
        $hash = substr(hash('sha256', $key), 0, 8);

        return "ref-{$slug}-{$hash}";
    }

    /**
     * @return array<string,array<string,mixed>>
     */
    public static function parseBibtex(string $bibtex): array
    {
        $text = str_replace(["\r\n", "\r"], "\n", trim($bibtex));
        if ($text === '') {
            return [];
        }

        $strings = [];
        $entries = [];
        $len = strlen($text);
        $i = 0;

        while ($i < $len) {
            $at = strpos($text, '@', $i);
            if ($at === false) {
                break;
            }
            if (preg_match('/\A@([A-Za-z]+)\s*([{(])/', substr($text, $at), $hm) !== 1) {
                $i = $at + 1;
                continue;
            }
            $type = strtolower($hm[1]);
            $open = $hm[2];
            $close = $open === '{' ? '}' : ')';
            $bodyStart = $at + strlen($hm[0]);

            $pos = $bodyStart;
            $depth = 1;
            $inQuote = false;
            while ($pos < $len && $depth > 0) {
                $ch = $text[$pos];
                if ($ch === '\\' && $pos + 1 < $len) {
                    $pos += 2;
                    continue;
                }
                if ($depth === 1 && $ch === '"') {
                    $inQuote = !$inQuote;
                    $pos++;
                    continue;
                }
                if (!$inQuote) {
                    if ($ch === $open || ($open === '{' && $ch === '{')) {
                        $depth++;
                    } elseif ($ch === $close) {
                        $depth--;
                        if ($depth === 0) {
                            $pos++;
                            break;
                        }
                    }
                }
                $pos++;
            }
            if ($depth !== 0) {
                $i = $at + 1;
                continue;
            }

            $inner = substr($text, $bodyStart, $pos - $bodyStart - 1);
            $i = $pos;

            if ($type === 'comment' || $type === 'preamble') {
                continue;
            }
            if ($type === 'string') {
                if (preg_match('/\A\s*([A-Za-z0-9_:-]+)\s*=\s*([\s\S]+)\z/', $inner, $sm) === 1) {
                    $strings[strtolower($sm[1])] = self::cleanBibValue($sm[2], $strings);
                }
                continue;
            }

            $fields = self::parseEntryFields($inner, $strings);
            if ($fields !== null) {
                $fields['_type'] = $type;
                $entries[$fields['_key']] = $fields;
            }
        }

        return $entries;
    }

    /**
     * @return list<array{key:string,suppressAuthor:bool,prefix:?string,locator:?string,label:?string,suffix:?string}>|null
     */
    public static function parseCitationCluster(string $raw): ?array
    {
        $trimmed = trim($raw);
        if ($trimmed === '' || str_starts_with($trimmed, '^') || !str_contains($trimmed, '@')) {
            return null;
        }

        $segments = explode(';', $trimmed);
        $items = [];
        foreach ($segments as $seg) {
            $segment = trim($seg);
            if ($segment === '') {
                return null;
            }
            if (preg_match(self::KEY_SEGMENT_PATTERN, $segment, $m) !== 1) {
                return null;
            }
            $rawPrefix = $m['prefix'] ?? '';
            $suppress = ($m['suppress'] ?? '') === '-';
            $rawKey = $m['rawKey'] ?? '';
            $rawAfter = $m['after'] ?? '';

            $cleanKey = rtrim($rawKey, '.,;:');
            if ($cleanKey === '') {
                return null;
            }
            $keyTail = substr($rawKey, strlen($cleanKey));
            $afterText = $keyTail . $rawAfter;
            if (preg_match('/(?<![A-Za-z0-9_])-?@[A-Za-z0-9_]/', $afterText) === 1) {
                return null;
            }

            $prefix = trim($rawPrefix) !== '' ? trim($rawPrefix) . ' ' : null;
            $loc = self::splitLocatorAndSuffix($afterText);
            $items[] = [
                'key' => $cleanKey,
                'suppressAuthor' => $suppress,
                'prefix' => $prefix,
                'locator' => $loc['locator'],
                'label' => $loc['label'],
                'suffix' => $loc['suffix'],
            ];
        }

        return $items !== [] ? $items : null;
    }

    /**
     * @return array{markdown:string,clusters:list<array{raw:string,items:list<array<string,mixed>>}>,tokenFor:callable(int):string}
     */
    public static function tokenizeMarkdownCitations(string $markdown): array
    {
        $normalized = str_replace(["\r\n", "\r"], "\n", $markdown);
        do {
            $salt = bin2hex(random_bytes(4));
        } while (str_contains($normalized, $salt));
        $tokenFor = static fn(int $index): string => "CITE-{$salt}-{$index}-END";

        $clusters = [];
        $out = '';
        $len = strlen($normalized);
        $i = 0;
        $atLineStart = true;
        $fence = null;
        $inlineBackticks = 0;

        while ($i < $len) {
            if ($atLineStart) {
                $rest = substr($normalized, $i);
                if (preg_match('/\A {0,3}(`{3,}|~{3,})([^\n]*)/', $rest, $fm) === 1) {
                    $marker = $fm[1];
                    $char = $marker[0];
                    $fLen = strlen($marker);
                    $tail = trim($fm[2]);
                    if ($fence === null && !($char === '`' && str_contains($tail, '`'))) {
                        $fence = ['char' => $char, 'len' => $fLen];
                    } elseif ($fence !== null && $fence['char'] === $char && $fLen >= $fence['len'] && $tail === '') {
                        $fence = null;
                    }
                    $nl = strpos($normalized, "\n", $i);
                    if ($nl === false) {
                        $out .= substr($normalized, $i);
                        break;
                    }
                    $out .= substr($normalized, $i, $nl + 1 - $i);
                    $i = $nl + 1;
                    $atLineStart = true;
                    continue;
                }
                if ($fence === null && preg_match('/\A {0,3}\[[^\]\n]+\]:/', $rest) === 1) {
                    $nl = strpos($normalized, "\n", $i);
                    if ($nl === false) {
                        $out .= substr($normalized, $i);
                        break;
                    }
                    $out .= substr($normalized, $i, $nl + 1 - $i);
                    $i = $nl + 1;
                    $atLineStart = true;
                    continue;
                }
            }

            $ch = $normalized[$i];
            if ($fence !== null) {
                $out .= $ch;
                $atLineStart = $ch === "\n";
                $i++;
                continue;
            }
            if ($ch === '`') {
                $c = 0;
                while ($i + $c < $len && $normalized[$i + $c] === '`') {
                    $c++;
                }
                if ($inlineBackticks === 0) {
                    $inlineBackticks = $c;
                } elseif ($inlineBackticks === $c) {
                    $inlineBackticks = 0;
                }
                $out .= substr($normalized, $i, $c);
                $i += $c;
                $atLineStart = false;
                continue;
            }
            if ($inlineBackticks > 0) {
                if ($ch === "\n" && $i + 1 < $len && $normalized[$i + 1] === "\n") {
                    $inlineBackticks = 0;
                }
                $out .= $ch;
                $atLineStart = $ch === "\n";
                $i++;
                continue;
            }
            if ($ch === '\\' && $i + 1 < $len) {
                if ($normalized[$i + 1] === '[') {
                    $closeMath = strpos($normalized, '\\]', $i + 2);
                    if ($closeMath !== false) {
                        $out .= substr($normalized, $i, $closeMath + 2 - $i);
                        $atLineStart = false;
                        $i = $closeMath + 2;
                        continue;
                    }
                }
                $out .= substr($normalized, $i, 2);
                $atLineStart = false;
                $i += 2;
                continue;
            }
            if ($ch === '$') {
                if ($i + 1 < $len && $normalized[$i + 1] === '$') {
                    $closeDisp = strpos($normalized, '$$', $i + 2);
                    if ($closeDisp !== false) {
                        $slice = substr($normalized, $i, $closeDisp + 2 - $i);
                        $out .= $slice;
                        $atLineStart = str_ends_with($slice, "\n");
                        $i = $closeDisp + 2;
                        continue;
                    }
                } else {
                    $nl = strpos($normalized, "\n", $i + 1);
                    $closeInl = strpos($normalized, '$', $i + 1);
                    if ($closeInl !== false && ($nl === false || $closeInl < $nl)) {
                        $out .= substr($normalized, $i, $closeInl + 1 - $i);
                        $atLineStart = false;
                        $i = $closeInl + 1;
                        continue;
                    }
                }
            }
            if ($ch === '!' && $i + 1 < $len && $normalized[$i + 1] === '[') {
                $out .= '![';
                $atLineStart = false;
                $i += 2;
                continue;
            }
            if ($ch === '[') {
                $close = $i + 1;
                $validEnd = -1;
                while ($close < $len) {
                    $c = $normalized[$close];
                    if ($c === '\\') {
                        $close += 2;
                        continue;
                    }
                    if ($c === "\n" && $close + 1 < $len && $normalized[$close + 1] === "\n") {
                        break;
                    }
                    if ($c === '[') {
                        break;
                    }
                    if ($c === ']') {
                        $validEnd = $close;
                        break;
                    }
                    $close++;
                }
                if ($validEnd > $i + 1) {
                    $afterBracket = $normalized[$validEnd + 1] ?? '';
                    if ($afterBracket !== '(' && $afterBracket !== '[') {
                        $inner = substr($normalized, $i + 1, $validEnd - $i - 1);
                        $parsed = self::parseCitationCluster($inner);
                        if ($parsed !== null) {
                            $idx = count($clusters);
                            $clusters[] = ['raw' => $inner, 'items' => $parsed];
                            $out .= $tokenFor($idx);
                            $i = $validEnd + 1;
                            $atLineStart = false;
                            continue;
                        }
                    }
                }
            }

            $out .= $ch;
            $atLineStart = $ch === "\n";
            $i++;
        }

        return ['markdown' => $out, 'clusters' => $clusters, 'tokenFor' => $tokenFor];
    }

    /**
     * @param array{
     *   renderMarkdown:callable(string, array<string,mixed>=):string,
     *   bibliography?:?string,
     *   citationStyle?:?string,
     *   locale?:string,
     *   math?:'html'|'plain'
     * } $options
     */
    public static function renderMarkdownWithCitations(string $markdown, array $options = []): string
    {
        $renderMarkdown = $options['renderMarkdown'] ?? null;
        if (!is_callable($renderMarkdown)) {
            throw new \InvalidArgumentException('options.renderMarkdown callable is required');
        }

        $extracted = CitationFrontmatter::extract($markdown);
        $bodyMarkdown = $extracted['body'];
        $rawBib = $extracted['bibliography'] ?? ($options['bibliography'] ?? null);
        $bibText = trim((string) $rawBib);
        if ($bibText === '') {
            return (string) $renderMarkdown($bodyMarkdown, $options);
        }

        $bibMap = self::parseBibtex($bibText);
        $tokenized = self::tokenizeMarkdownCitations($bodyMarkdown);
        if ($tokenized['clusters'] === []) {
            return (string) $renderMarkdown($bodyMarkdown, $options);
        }

        $style = BlogHelper::effectiveCitationStyle($extracted['citationStyle'] ?? ($options['citationStyle'] ?? null));
        $locale = ($options['locale'] ?? 'zh') === 'zh' ? 'zh' : 'en';
        $isNumeric = $style === 'ieee' || $style === 'gb-t-7714';

        $citedOrder = [];
        $numMap = [];
        $backlinksByKey = [];
        foreach ($tokenized['clusters'] as $idx => $cluster) {
            $citeDomId = 'cite-' . ($idx + 1);
            foreach ($cluster['items'] as $item) {
                $k = (string) $item['key'];
                if (!isset($bibMap[$k])) {
                    continue;
                }
                if (!isset($numMap[$k])) {
                    $citedOrder[] = $k;
                    $numMap[$k] = count($citedOrder);
                }
                $backlinksByKey[$k][] = $citeDomId;
            }
        }

        $html = (string) $renderMarkdown($tokenized['markdown'], $options);

        foreach ($tokenized['clusters'] as $idx => $cluster) {
            $token = ($tokenized['tokenFor'])($idx);
            $knownItems = array_values(array_filter($cluster['items'], static fn(array $it): bool => isset($bibMap[$it['key']])));
            if ($knownItems === []) {
                $allKeys = implode(',', array_map(static fn(array $it): string => (string) $it['key'], $cluster['items']));
                $rep = '<span class="citation citation-missing" data-cite-keys="' . self::esc($allKeys) . '">[' . self::esc($cluster['raw']) . ']</span>';
            } else {
                $inlineText = self::formatInlineCluster($knownItems, $bibMap, $numMap, $style);
                $firstKey = (string) $knownItems[0]['key'];
                $joinedKeys = implode(',', array_map(static fn(array $it): string => (string) $it['key'], $knownItems));
                $rep = '<span class="citation" id="cite-' . ($idx + 1) . '" data-cite-keys="' . self::esc($joinedKeys) . '">'
                    . '<a class="citation-link" href="#' . self::refDomId($firstKey) . '" data-cite-key="' . self::esc($joinedKeys) . '">'
                    . self::sanitizeCiteprocHtml($inlineText) . '</a></span>';
            }
            $html = str_replace($token, $rep, $html);
        }

        if ($citedOrder !== []) {
            if (!$isNumeric) {
                usort($citedOrder, static fn(string $a, string $b): int => strcmp(self::sortKey($bibMap[$a]), self::sortKey($bibMap[$b])));
            }
            $headingText = $locale === 'zh' ? '参考文献' : 'References';
            $listClass = $isNumeric ? 'references-list references-numeric' : 'references-list references-hanging';
            $itemsHtml = '';
            foreach ($citedOrder as $key) {
                $entry = $bibMap[$key];
                $num = $numMap[$key];
                $domId = self::refDomId($key);
                $entryHtml = self::formatBibliographyEntry($entry, $num, $style);
                $linked = self::autoLinkBibliographyHtml(self::sanitizeCiteprocHtml($entryHtml));
                $backlinks = self::buildBacklinksHtml($backlinksByKey[$key] ?? [], $locale);
                $itemsHtml .= '<li id="' . $domId . '" class="reference-item" data-cite-key="' . self::esc($key) . '">'
                    . '<div class="reference-body">' . $linked . '</div>' . $backlinks . '</li>';
            }
            $html .= '<section class="references" aria-label="' . $headingText . '"><h2 class="references-heading">'
                . $headingText . '</h2><ol class="' . $listClass . '">' . $itemsHtml . '</ol></section>';
        }

        return $html;
    }

    /**
     * @param list<array<string,mixed>> $items
     * @param array<string,array<string,mixed>> $bibMap
     * @param array<string,int> $numMap
     */
    private static function formatInlineCluster(array $items, array $bibMap, array $numMap, string $style): string
    {
        if ($style === 'ieee' || $style === 'gb-t-7714') {
            $parts = [];
            foreach ($items as $item) {
                $k = (string) $item['key'];
                $num = $numMap[$k];
                $text = "[{$num}]";
                if (!empty($item['locator'])) {
                    $text = "[{$num}, " . self::formatLocator((string) ($item['label'] ?? 'page'), (string) $item['locator']) . ']';
                }
                if (!empty($item['prefix'])) {
                    $text = $item['prefix'] . $text;
                }
                if (!empty($item['suffix'])) {
                    $text .= $item['suffix'];
                }
                $parts[] = self::esc($text);
            }

            return $style === 'ieee' ? implode(', ', $parts) : implode('', $parts);
        }

        $parts = [];
        foreach ($items as $item) {
            $entry = $bibMap[$item['key']];
            $authorShort = self::shortAuthors($entry, $style);
            $year = self::entryYear($entry) ?: 'n.d.';
            $core = !empty($item['suppressAuthor'])
                ? $year
                : ($style === 'apa' ? "{$authorShort}, {$year}" : "{$authorShort} {$year}");
            if (!empty($item['locator'])) {
                $core .= ', ' . self::formatLocator((string) ($item['label'] ?? 'page'), (string) $item['locator']);
            }
            $part = ($item['prefix'] ?? '') . $core . ($item['suffix'] ?? '');
            $parts[] = $part;
        }

        return '(' . self::esc(implode('; ', $parts)) . ')';
    }

    /**
     * @param array<string,mixed> $entry
     */
    private static function formatBibliographyEntry(array $entry, int $num, string $style): string
    {
        $authors = self::parseAuthors((string) ($entry['author'] ?? $entry['editor'] ?? ''));
        $authorStr = self::formatAuthorsLong($authors, $style);
        $year = self::entryYear($entry) ?: 'n.d.';
        $title = self::esc((string) ($entry['title'] ?? $entry['booktitle'] ?? $entry['_key'] ?? ''));
        $container = self::esc((string) ($entry['journal'] ?? $entry['booktitle'] ?? $entry['publisher'] ?? ''));
        $volume = self::esc((string) ($entry['volume'] ?? ''));
        $number = self::esc((string) ($entry['number'] ?? ''));
        $pages = self::esc(str_replace('--', '–', (string) ($entry['pages'] ?? '')));
        $doi = trim((string) ($entry['doi'] ?? ''));
        $url = trim((string) ($entry['url'] ?? ''));

        if ($style === 'ieee') {
            $body = ($authorStr !== '' ? self::esc($authorStr) . ', ' : '') . '"' . $title . '," ';
            if ($container !== '') {
                $body .= '<i>' . $container . '</i>';
            }
            if ($volume !== '') {
                $body .= ', vol. ' . $volume;
            }
            if ($number !== '') {
                $body .= ', no. ' . $number;
            }
            if ($pages !== '') {
                $body .= ', pp. ' . $pages;
            }
            if ($year !== 'n.d.') {
                $body .= ', ' . $year;
            }
            $body = rtrim($body, ', ') . '.';
            if ($doi !== '') {
                $body .= ' doi: ' . self::esc($doi);
            } elseif ($url !== '') {
                $body .= ' ' . self::esc($url);
            }

            return '<div class="csl-entry"><div class="csl-left-margin">[' . $num . ']</div><div class="csl-right-inline">' . $body . '</div></div>';
        }

        if ($style === 'gb-t-7714') {
            $typeCode = match ($entry['_type'] ?? 'misc') {
                'article' => 'J',
                'inproceedings', 'conference' => 'C',
                'book', 'incollection' => 'M',
                'phdthesis', 'mastersthesis' => 'D',
                'techreport' => 'R',
                default => 'EB/OL',
            };
            $body = ($authorStr !== '' ? self::esc($authorStr) . '. ' : '') . $title . '[' . $typeCode . ']. ';
            if ($container !== '') {
                $body .= $container . ', ';
            }
            $body .= $year;
            if ($volume !== '') {
                $body .= ', ' . $volume . ($number !== '' ? "({$number})" : '');
            }
            if ($pages !== '') {
                $body .= ': ' . $pages;
            }
            $body .= '.';
            if ($doi !== '') {
                $body .= ' doi: ' . self::esc($doi);
            } elseif ($url !== '') {
                $body .= ' ' . self::esc($url);
            }

            return '<div class="csl-entry"><div class="csl-left-margin">[' . $num . ']</div><div class="csl-right-inline">' . $body . '</div></div>';
        }

        if ($style === 'chicago') {
            $body = ($authorStr !== '' ? self::esc($authorStr) . '. ' : '') . $year . '. "' . $title . '." ';
            if ($container !== '') {
                $body .= '<i>' . $container . '</i>';
                if ($volume !== '') {
                    $body .= ' ' . $volume . ($number !== '' ? ', no. ' . $number : '');
                }
                if ($pages !== '') {
                    $body .= ': ' . $pages;
                }
                $body .= '.';
            }
            if ($doi !== '') {
                $body .= ' https://doi.org/' . self::esc($doi) . '.';
            } elseif ($url !== '') {
                $body .= ' ' . self::esc($url) . '.';
            }

            return '<div class="csl-entry">' . trim($body) . '</div>';
        }

        $body = ($authorStr !== '' ? self::esc($authorStr) . ' ' : '') . "({$year}). {$title}.";
        if ($container !== '') {
            $body .= ' <i>' . $container . '</i>';
            if ($volume !== '') {
                $body .= ', <i>' . $volume . '</i>' . ($number !== '' ? "({$number})" : '');
            }
            if ($pages !== '') {
                $body .= ', ' . $pages;
            }
            $body .= '.';
        }
        if ($doi !== '') {
            $body .= ' https://doi.org/' . self::esc($doi);
        } elseif ($url !== '') {
            $body .= ' ' . self::esc($url);
        }

        return '<div class="csl-entry">' . trim($body) . '</div>';
    }

    /**
     * @param array<string,string> $strings
     * @return array<string,string>|null
     */
    private static function parseEntryFields(string $inner, array $strings): ?array
    {
        $len = strlen($inner);
        $commaPos = -1;
        $depth = 0;
        $inQuote = false;
        for ($p = 0; $p < $len; $p++) {
            $ch = $inner[$p];
            if ($ch === '\\' && $p + 1 < $len) {
                $p++;
                continue;
            }
            if ($depth === 0 && $ch === '"') {
                $inQuote = !$inQuote;
                continue;
            }
            if (!$inQuote) {
                if ($ch === '{') {
                    $depth++;
                } elseif ($ch === '}' && $depth > 0) {
                    $depth--;
                } elseif ($ch === ',' && $depth === 0) {
                    $commaPos = $p;
                    break;
                }
            }
        }
        if ($commaPos < 0) {
            return null;
        }
        $key = trim(substr($inner, 0, $commaPos));
        if ($key === '') {
            return null;
        }
        $fieldsBody = substr($inner, $commaPos + 1);
        $segments = [];
        $segStart = 0;
        $depth = 0;
        $inQuote = false;
        $fLen = strlen($fieldsBody);
        for ($p = 0; $p < $fLen; $p++) {
            $ch = $fieldsBody[$p];
            if ($ch === '\\' && $p + 1 < $fLen) {
                $p++;
                continue;
            }
            if ($depth === 0 && $ch === '"') {
                $inQuote = !$inQuote;
                continue;
            }
            if (!$inQuote) {
                if ($ch === '{') {
                    $depth++;
                } elseif ($ch === '}' && $depth > 0) {
                    $depth--;
                } elseif ($ch === ',' && $depth === 0) {
                    $segments[] = substr($fieldsBody, $segStart, $p - $segStart);
                    $segStart = $p + 1;
                }
            }
        }
        $segments[] = substr($fieldsBody, $segStart);

        $out = ['_key' => $key];
        foreach ($segments as $seg) {
            $trimmed = trim($seg);
            if ($trimmed === '') {
                continue;
            }
            if (preg_match('/\A([A-Za-z0-9_:-]+)\s*=\s*([\s\S]+)\z/', $trimmed, $fm) === 1) {
                $field = strtolower($fm[1]);
                $out[$field] = self::cleanBibValue($fm[2], $strings);
            }
        }

        return $out;
    }

    /**
     * @param array<string,string> $strings
     */
    private static function cleanBibValue(string $raw, array $strings): string
    {
        $val = trim($raw);
        if ((str_starts_with($val, '{') && str_ends_with($val, '}')) || (str_starts_with($val, '"') && str_ends_with($val, '"'))) {
            $val = substr($val, 1, -1);
        } elseif (isset($strings[strtolower($val)])) {
            $val = $strings[strtolower($val)];
        }
        $val = str_replace(['\\&', '\\%', '\\_'], ['&', '%', '_'], $val);
        $val = preg_replace('/[{}]/', '', $val) ?? $val;

        return trim((string) preg_replace('/\s+/u', ' ', $val));
    }

    /**
     * @return list<array{family:string,given:string}>
     */
    private static function parseAuthors(string $raw): array
    {
        if (trim($raw) === '') {
            return [];
        }
        $parts = preg_split('/\s+and\s+/i', $raw) ?: [];
        $authors = [];
        foreach ($parts as $part) {
            $name = trim($part);
            if ($name === '') {
                continue;
            }
            if (str_contains($name, ',')) {
                [$family, $given] = array_map('trim', explode(',', $name, 2));
            } else {
                $tokens = preg_split('/\s+/', $name) ?: [$name];
                $family = array_pop($tokens) ?? $name;
                $given = implode(' ', $tokens);
            }
            $authors[] = ['family' => $family, 'given' => $given];
        }

        return $authors;
    }

    /**
     * @param list<array{family:string,given:string}> $authors
     */
    private static function formatAuthorsLong(array $authors, string $style): string
    {
        if ($authors === []) {
            return '';
        }
        if ($style === 'ieee') {
            $formatted = array_map(static fn(array $a): string => trim(self::initials($a['given']) . ' ' . $a['family']), $authors);
            if (count($formatted) === 1) {
                return $formatted[0];
            }
            if (count($formatted) === 2) {
                return $formatted[0] . ' and ' . $formatted[1];
            }

            return implode(', ', array_slice($formatted, 0, -1)) . ', and ' . end($formatted);
        }
        if ($style === 'gb-t-7714') {
            $slice = array_slice($authors, 0, 3);
            $formatted = array_map(static fn(array $a): string => trim($a['family'] . ($a['given'] !== '' ? ' ' . self::initials($a['given'], false) : '')), $slice);

            return implode(', ', $formatted) . (count($authors) > 3 ? ', 等' : '');
        }
        $formatted = array_map(static fn(array $a): string => $a['given'] !== ''
            ? $a['family'] . ', ' . ($style === 'apa' ? self::initials($a['given']) : $a['given'])
            : $a['family'], $authors);
        if (count($formatted) === 1) {
            return $formatted[0];
        }
        $sep = $style === 'apa' ? ', & ' : ', and ';

        return implode(', ', array_slice($formatted, 0, -1)) . $sep . end($formatted);
    }

    /**
     * @param array<string,mixed> $entry
     */
    private static function shortAuthors(array $entry, string $style): string
    {
        $authors = self::parseAuthors((string) ($entry['author'] ?? $entry['editor'] ?? ''));
        if ($authors === []) {
            return (string) ($entry['title'] ?? $entry['_key'] ?? 'Unknown');
        }
        if (count($authors) === 1) {
            return $authors[0]['family'];
        }
        if (count($authors) === 2) {
            $sep = $style === 'apa' ? ' & ' : ' and ';

            return $authors[0]['family'] . $sep . $authors[1]['family'];
        }

        return $authors[0]['family'] . ' et al.';
    }

    /**
     * @param array<string,mixed> $entry
     */
    private static function entryYear(array $entry): string
    {
        if (preg_match('/\d{4}/', (string) ($entry['year'] ?? $entry['date'] ?? ''), $m) === 1) {
            return $m[0];
        }

        return '';
    }

    /**
     * @param array<string,mixed> $entry
     */
    private static function sortKey(array $entry): string
    {
        $authors = self::parseAuthors((string) ($entry['author'] ?? $entry['editor'] ?? ''));
        $first = $authors[0]['family'] ?? (string) ($entry['title'] ?? '');

        return strtolower($first . ' ' . self::entryYear($entry) . ' ' . ($entry['title'] ?? ''));
    }

    private static function initials(string $given, bool $withDots = true): string
    {
        $parts = preg_split('/[\s-]+/', trim($given)) ?: [];
        $out = [];
        foreach ($parts as $p) {
            if ($p === '') {
                continue;
            }
            $first = mb_strtoupper(mb_substr($p, 0, 1, 'UTF-8'), 'UTF-8');
            $out[] = $withDots ? $first . '.' : $first;
        }

        return implode($withDots ? ' ' : '', $out);
    }

    private static function formatLocator(string $label, string $locator): string
    {
        $prefix = match ($label) {
            'page' => str_contains($locator, '-') || str_contains($locator, '–') ? 'pp. ' : 'p. ',
            'chapter' => 'chap. ',
            'section' => 'sec. ',
            'figure' => 'fig. ',
            'equation' => 'eq. ',
            'volume' => 'vol. ',
            'issue' => 'no. ',
            'paragraph' => 'para. ',
            'line' => 'l. ',
            'note' => 'n. ',
            'part' => 'pt. ',
            'table' => 'tbl. ',
            default => '',
        };

        return $prefix . $locator;
    }

    /**
     * @return array{locator:?string,label:?string,suffix:?string}
     */
    private static function splitLocatorAndSuffix(string $afterText): array
    {
        $trimmed = trim($afterText);
        if ($trimmed === '') {
            return ['locator' => null, 'label' => null, 'suffix' => null];
        }
        $withoutComma = ltrim((string) preg_replace('/^,\s*/', '', $trimmed));
        if ($withoutComma === '') {
            return ['locator' => null, 'label' => null, 'suffix' => null];
        }
        $commaIdx = strpos($withoutComma, ',');
        $candidate = $commaIdx !== false ? trim(substr($withoutComma, 0, $commaIdx)) : $withoutComma;
        $trailing = $commaIdx !== false ? trim(substr($withoutComma, $commaIdx)) : '';

        foreach (self::LOCATOR_ALIASES as [$pattern, $label]) {
            if (preg_match($pattern, $candidate, $m) === 1 && trim($m[1]) !== '') {
                return [
                    'locator' => trim($m[1]),
                    'label' => $label,
                    'suffix' => $trailing !== '' ? $trailing : null,
                ];
            }
        }
        if (preg_match('/^,\s*\d/', $trimmed) === 1 && preg_match('/^\d[\d\s–—-]*$/u', $candidate) === 1) {
            return [
                'locator' => $candidate,
                'label' => 'page',
                'suffix' => $trailing !== '' ? $trailing : null,
            ];
        }

        return [
            'locator' => null,
            'label' => null,
            'suffix' => str_starts_with($afterText, ',') ? rtrim($afterText) : ' ' . $trimmed,
        ];
    }

    private static function autoLinkBibliographyHtml(string $html): string
    {
        $parts = preg_split('/(<[^>]+>)/', $html, -1, PREG_SPLIT_DELIM_CAPTURE);
        if (!is_array($parts)) {
            return $html;
        }
        $depth = 0;
        $out = '';
        foreach ($parts as $part) {
            if (str_starts_with($part, '<') && str_ends_with($part, '>')) {
                if (preg_match('/^<a\b/i', $part) === 1 && !str_ends_with($part, '/>')) {
                    $depth++;
                } elseif (preg_match('/^<\/a>/i', $part) === 1) {
                    $depth = max(0, $depth - 1);
                }
                $out .= $part;
                continue;
            }
            if ($depth > 0 || $part === '') {
                $out .= $part;
                continue;
            }
            $out .= preg_replace_callback(
                '/\b(https?:\/\/[^\s<>"\']+|doi:\s*10\.\d{4,9}\/[^\s<>"\']+)/i',
                static function (array $m): string {
                    $match = $m[0];
                    $isDoi = preg_match('/^doi:/i', $match) === 1;
                    $rawTarget = $isDoi ? (string) preg_replace('/^doi:\s*/i', '', $match) : $match;
                    $trailing = '';
                    while (preg_match('/[.,;:)]$/', $rawTarget) === 1) {
                        if (str_ends_with($rawTarget, ')') && substr_count($rawTarget, '(') >= substr_count($rawTarget, ')')) {
                            break;
                        }
                        $trailing = substr($rawTarget, -1) . $trailing;
                        $rawTarget = substr($rawTarget, 0, -1);
                    }
                    if ($rawTarget === '') {
                        return $match;
                    }
                    $href = $isDoi ? 'https://doi.org/' . $rawTarget : $rawTarget;
                    if (filter_var($href, FILTER_VALIDATE_URL) === false || preg_match('/^https?:\/\//i', $href) !== 1) {
                        return $match;
                    }
                    $display = $isDoi ? substr($match, 0, strlen($match) - strlen($trailing)) : $rawTarget;

                    return '<a href="' . self::esc($href) . '" target="_blank" rel="noopener noreferrer">' . $display . '</a>' . $trailing;
                },
                $part
            );
        }

        return self::sanitizeCiteprocHtml($out);
    }

    private static function sanitizeCiteprocHtml(string $html): string
    {
        if (trim($html) === '') {
            return '';
        }

        $clean = preg_replace('/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/i', '', $html) ?? $html;
        $clean = preg_replace('/<!--[\s\S]*?-->/', '', $clean) ?? $clean;

        $allowedTags = [
            'i' => true,
            'em' => true,
            'b' => true,
            'strong' => true,
            'sup' => true,
            'sub' => true,
            'span' => true,
            'div' => true,
            'a' => true,
        ];

        $out = preg_replace_callback(
            '/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s+[^<>]*)?\/?>/',
            static function (array $m) use ($allowedTags): string {
                $isClose = $m[1] === '/';
                $tag = strtolower($m[2]);
                if (!isset($allowedTags[$tag])) {
                    return '';
                }
                if ($isClose) {
                    return "</{$tag}>";
                }
                $rawAttrs = $m[3] ?? '';
                if (trim($rawAttrs) === '') {
                    return "<{$tag}>";
                }
                $allowedAttrs = match ($tag) {
                    'span', 'div' => ['class'],
                    'a' => ['href', 'target', 'rel', 'class'],
                    default => [],
                };
                if ($allowedAttrs === []) {
                    return "<{$tag}>";
                }
                $keptAttrs = '';
                if (preg_match_all('/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s"\'=<>`]+)))?/', $rawAttrs, $matches, PREG_SET_ORDER) !== false) {
                    $seen = [];
                    foreach ($matches as $am) {
                        $attrName = strtolower($am[1]);
                        if (isset($seen[$attrName]) || !in_array($attrName, $allowedAttrs, true)) {
                            continue;
                        }
                        $rawVal = $am[2] !== '' ? $am[2] : ($am[3] !== '' ? $am[3] : ($am[4] ?? ''));
                        $decodedVal = html_entity_decode($rawVal, ENT_QUOTES | ENT_HTML5, 'UTF-8');
                        if ($attrName === 'href') {
                            $compact = preg_replace('/[\x00-\x20]+/', '', $decodedVal) ?? '';
                            if (preg_match('/\A(?:https?|mailto):/i', $compact) !== 1) {
                                continue;
                            }
                        }
                        $seen[$attrName] = true;
                        $keptAttrs .= ' ' . $attrName . '="' . self::esc($decodedVal) . '"';
                    }
                }

                return "<{$tag}{$keptAttrs}>";
            },
            $clean
        ) ?? '';

        return trim($out);
    }

    /**
     * @param list<string> $citeIds
     */
    private static function buildBacklinksHtml(array $citeIds, string $locale): string
    {
        if ($citeIds === []) {
            return '';
        }
        $titleBase = $locale === 'zh' ? '回到正文引用位置' : 'Back to citation';
        if (count($citeIds) === 1) {
            $id = $citeIds[0];

            return '<span class="reference-backlinks"><a class="reference-backlink" href="#' . $id . '" aria-label="' . $titleBase . '" title="' . $titleBase . '">↩</a></span>';
        }
        $links = [];
        foreach ($citeIds as $idx => $id) {
            $n = $idx + 1;
            $links[] = '<a class="reference-backlink" href="#' . $id . '" aria-label="' . $titleBase . ' ' . $n . '" title="' . $titleBase . ' ' . $n . '">↩<sup>' . $n . '</sup></a>';
        }

        return '<span class="reference-backlinks">' . implode(' ', $links) . '</span>';
    }

    private static function esc(string $text): string
    {
        return htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }
}
