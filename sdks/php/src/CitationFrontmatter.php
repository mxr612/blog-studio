<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Pure-PHP codec for embedding and extracting citation metadata (`citationStyle` and `bibliography`)
 * inside YAML frontmatter at the top of a Markdown post body.
 */
final class CitationFrontmatter
{
    /**
     * Extract recognized citation YAML frontmatter from the top of `$rawBody`,
     * leaving ordinary Markdown horizontal rules (`---`) and non-citation YAML intact.
     *
     * @return array{body:string,bibliography:?string,citationStyle:?string,frontmatter:?string}
     */
    public static function extract(?string $rawBody): array
    {
        $raw = (string) ($rawBody ?? '');
        $normalized = preg_replace('/^\xEF\xBB\xBF/', '', $raw) ?? $raw;
        $normalized = str_replace(["\r\n", "\r"], "\n", $normalized);

        if (preg_match('/\A---[ \t]*\n/', $normalized, $openMatch) !== 1) {
            return [
                'body' => $raw,
                'bibliography' => null,
                'citationStyle' => null,
                'frontmatter' => null,
            ];
        }

        $openEnd = strlen($openMatch[0]);
        $searchFrom = $openEnd - 1;
        $closeLineStart = -1;
        $closeLineEnd = -1;
        $len = strlen($normalized);

        while ($searchFrom < $len) {
            $idx = strpos($normalized, "\n---", $searchFrom);
            if ($idx === false) {
                break;
            }
            $afterMarker = $idx + 4;
            $nextNewline = strpos($normalized, "\n", $afterMarker);
            $tail = $nextNewline === false
                ? substr($normalized, $afterMarker)
                : substr($normalized, $afterMarker, $nextNewline - $afterMarker);
            if (preg_match('/\A[ \t]*\z/', $tail) === 1) {
                $closeLineStart = $idx;
                $closeLineEnd = $nextNewline === false ? $len : $nextNewline + 1;
                break;
            }
            $searchFrom = $idx + 4;
        }

        if ($closeLineStart < 0) {
            return [
                'body' => $raw,
                'bibliography' => null,
                'citationStyle' => null,
                'frontmatter' => null,
            ];
        }

        $headerText = substr($normalized, $openEnd, $closeLineStart - $openEnd);
        if (trim($headerText) === '') {
            return [
                'body' => $raw,
                'bibliography' => null,
                'citationStyle' => null,
                'frontmatter' => null,
            ];
        }

        $lines = explode("\n", $headerText);
        $lineCount = count($lines);
        $sawKey = false;
        $bibliography = null;
        $citationStyle = null;

        for ($i = 0; $i < $lineCount; $i++) {
            $line = $lines[$i];
            $trimmed = trim($line);
            if ($trimmed === '' || str_starts_with($trimmed, '#')) {
                continue;
            }

            if (preg_match('/\A([A-Za-z][A-Za-z0-9_-]*):(.*)\z/', $line, $keyMatch) !== 1) {
                return [
                    'body' => $raw,
                    'bibliography' => null,
                    'citationStyle' => null,
                    'frontmatter' => null,
                ];
            }

            $key = $keyMatch[1];
            $rest = trim($keyMatch[2]);

            if ($key === 'citationStyle') {
                if (preg_match('/\A[|>][+-]?\d*(?:[ \t]*(?:#.*)?)?\z/', $rest) === 1) {
                    return [
                        'body' => $raw,
                        'bibliography' => null,
                        'citationStyle' => null,
                        'frontmatter' => null,
                    ];
                }
                $parsed = self::parseSimpleYamlScalar($rest);
                if ($parsed === false) {
                    return [
                        'body' => $raw,
                        'bibliography' => null,
                        'citationStyle' => null,
                        'frontmatter' => null,
                    ];
                }
                if ($parsed === null || trim($parsed) === '') {
                    $citationStyle = null;
                } else {
                    $lower = strtolower(trim($parsed));
                    if (!in_array($lower, BlogHelper::CITATION_STYLES, true)) {
                        return [
                            'body' => $raw,
                            'bibliography' => null,
                            'citationStyle' => null,
                            'frontmatter' => null,
                        ];
                    }
                    $citationStyle = $lower;
                }
                $sawKey = true;
                continue;
            }

            if ($key === 'bibliography') {
                if (preg_match('/\A([|>][+-]?\d*)[ \t]*(?:#.*)?\z/', $rest, $blockMatch) === 1) {
                    $block = self::parseBlockScalar($lines, $i + 1, $blockMatch[1]);
                    $bibRaw = $block['value'];
                    $i = $block['nextIndex'];
                } else {
                    $bibRaw = self::parseSimpleYamlScalar($rest);
                    if ($bibRaw === false) {
                        return [
                            'body' => $raw,
                            'bibliography' => null,
                            'citationStyle' => null,
                            'frontmatter' => null,
                        ];
                    }
                }
                if ($bibRaw === null) {
                    $bibliography = null;
                } else {
                    $normBib = preg_replace('/\n+\z/', '', str_replace(["\r\n", "\r"], "\n", $bibRaw)) ?? '';
                    $bibliography = trim($normBib) !== '' ? $normBib : null;
                }
                $sawKey = true;
                continue;
            }

            return [
                'body' => $raw,
                'bibliography' => null,
                'citationStyle' => null,
                'frontmatter' => null,
            ];
        }

        if (!$sawKey) {
            return [
                'body' => $raw,
                'bibliography' => null,
                'citationStyle' => null,
                'frontmatter' => null,
            ];
        }

        $body = substr($normalized, $closeLineEnd);
        if (str_starts_with($body, "\n")) {
            $body = substr($body, 1);
        }

        return [
            'body' => $body,
            'bibliography' => $bibliography,
            'citationStyle' => $citationStyle,
            'frontmatter' => "---\n{$headerText}\n---",
        ];
    }

    public static function strip(?string $rawBody): string
    {
        return self::extract($rawBody)['body'];
    }

    /**
     * Embed citation metadata into YAML frontmatter at the top of `$rawBody`.
     */
    public static function embed(?string $rawBody, ?string $bibliography = null, ?string $citationStyle = null, bool $useExistingIfNull = false): string
    {
        $extracted = self::extract($rawBody);
        $cleanBody = str_replace(["\r\n", "\r"], "\n", $extracted['body']);
        $bibSource = ($bibliography === null && $useExistingIfNull) ? $extracted['bibliography'] : $bibliography;
        $styleSource = ($citationStyle === null && $useExistingIfNull) ? $extracted['citationStyle'] : $citationStyle;

        $cleanBib = is_string($bibSource)
            ? (preg_replace('/\n+\z/', '', str_replace(["\r\n", "\r"], "\n", $bibSource)) ?? '')
            : '';
        $hasBib = trim($cleanBib) !== '';
        $style = BlogHelper::effectiveCitationStyle($styleSource);

        if (!$hasBib && $style === 'apa') {
            return $cleanBody;
        }

        $lines = ['---', 'citationStyle: ' . $style];
        if ($hasBib) {
            $lines[] = 'bibliography: |-';
            foreach (explode("\n", $cleanBib) as $line) {
                $lines[] = $line === '' ? '' : '  ' . $line;
            }
        }
        $lines[] = '---';

        $header = implode("\n", $lines);
        $trimmedLeading = ltrim($cleanBody, "\n");

        return $trimmedLeading !== '' ? $header . "\n\n" . $trimmedLeading : $header . "\n";
    }

    private static function stripInlineComment(string $raw): string
    {
        $quote = '';
        $len = strlen($raw);
        for ($i = 0; $i < $len; $i++) {
            $ch = $raw[$i];
            if ($quote !== '') {
                if ($quote === '"' && $ch === '\\') {
                    $i++;
                    continue;
                }
                if ($quote === "'" && $ch === "'" && ($raw[$i + 1] ?? '') === "'") {
                    $i++;
                    continue;
                }
                if ($ch === $quote) {
                    $quote = '';
                }
                continue;
            }
            if ($ch === '"' || $ch === "'") {
                $quote = $ch;
            } elseif ($ch === '#' && ($i === 0 || $raw[$i - 1] === ' ' || $raw[$i - 1] === "\t")) {
                return rtrim(substr($raw, 0, $i));
            }
        }

        return rtrim($raw);
    }

    private static function parseSimpleYamlScalar(string $rawValue): string|null|false
    {
        $cleaned = trim(self::stripInlineComment($rawValue));
        if ($cleaned === '' || $cleaned === 'null' || $cleaned === '~') {
            return null;
        }
        if (str_starts_with($cleaned, "'")) {
            if (!str_ends_with($cleaned, "'") || strlen($cleaned) < 2) {
                return false;
            }

            return str_replace("''", "'", substr($cleaned, 1, -1));
        }
        if (str_starts_with($cleaned, '"')) {
            if (!str_ends_with($cleaned, '"') || strlen($cleaned) < 2) {
                return false;
            }
            $decoded = json_decode($cleaned, true);

            return is_string($decoded) ? $decoded : false;
        }

        return $cleaned;
    }

    /**
     * @param list<string> $lines
     * @return array{value:string,nextIndex:int}
     */
    private static function parseBlockScalar(array $lines, int $startIndex, string $header): array
    {
        $folded = str_starts_with($header, '>');
        $chomp = str_contains($header, '-')
            ? 'strip'
            : (str_contains($header, '+') ? 'keep' : 'clip');
        $baseIndent = preg_match('/\d+/', $header, $dm) === 1 ? (int) $dm[0] : -1;

        $rawLines = [];
        $index = $startIndex;
        $total = count($lines);

        while ($index < $total) {
            $line = $lines[$index];
            if (preg_match('/\A[ \t]*\z/', $line) === 1) {
                $rawLines[] = '';
                $index++;
                continue;
            }
            if (preg_match('/\A([ ]+)/', $line, $im) !== 1) {
                break;
            }
            $indent = strlen($im[1]);
            if ($baseIndent === -1) {
                $baseIndent = $indent;
            }
            if ($indent < $baseIndent) {
                break;
            }
            $rawLines[] = substr($line, $baseIndent);
            $index++;
        }

        $trailingCount = 0;
        while ($rawLines !== [] && $rawLines[count($rawLines) - 1] === '') {
            array_pop($rawLines);
            $trailingCount++;
        }

        $text = '';
        if ($rawLines !== []) {
            if (!$folded) {
                $text = implode("\n", $rawLines);
            } else {
                $chunks = [];
                $paragraph = [];
                foreach ($rawLines as $line) {
                    if ($line === '') {
                        if ($paragraph !== []) {
                            $chunks[] = implode(' ', $paragraph);
                            $paragraph = [];
                        } else {
                            $chunks[] = '';
                        }
                    } else {
                        $paragraph[] = $line;
                    }
                }
                if ($paragraph !== []) {
                    $chunks[] = implode(' ', $paragraph);
                }
                $text = implode("\n\n", $chunks);
            }
            if ($chomp === 'clip') {
                $text .= "\n";
            } elseif ($chomp === 'keep') {
                $text .= str_repeat("\n", $trailingCount + 1);
            }
        } elseif ($chomp === 'keep') {
            $text = str_repeat("\n", $trailingCount);
        }

        return ['value' => $text, 'nextIndex' => $index - 1];
    }
}
