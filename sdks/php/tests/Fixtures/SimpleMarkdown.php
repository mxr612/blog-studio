<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests\Fixtures;

/**
 * Minimal test-only Markdown renderer (zero DOMDocument / zero external extensions).
 */
final class SimpleMarkdown
{
    public static function render(string $markdown): string
    {
        $esc = static fn(string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $blocks = preg_split('/\n{2,}/', trim(str_replace(["\r\n", "\r"], "\n", $markdown))) ?: [];
        $out = [];
        foreach ($blocks as $block) {
            $trimmed = trim($block);
            if ($trimmed === '') {
                continue;
            }
            if (preg_match('/\A(#{1,6})\s+(.+)\z/', $trimmed, $m) === 1) {
                $level = strlen($m[1]);
                $out[] = "<h{$level}>" . $esc(trim($m[2])) . "</h{$level}>";
                continue;
            }
            $inline = preg_replace_callback('/`([^`]+)`/', static fn(array $cm): string => '<code>' . $cm[1] . '</code>', $esc($trimmed));
            $out[] = '<p>' . ($inline ?? $esc($trimmed)) . '</p>';
        }

        return implode("\n", $out);
    }
}
