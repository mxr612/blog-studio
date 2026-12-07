<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use DOMDocument;
use DOMElement;
use DOMNode;

/**
 * DOMDocument-based HTML sanitizer matching Protocol v2 proseFilter and citeprocHtmlFilter.
 */
final class HtmlSanitizer
{
    /** @var array<string,true> */
    private const DROPPED_TAGS = [
        'script' => true,
        'style' => true,
        'base' => true,
        'meta' => true,
        'link' => true,
        'template' => true,
        'object' => true,
        'embed' => true,
        'form' => true,
        'button' => true,
        'select' => true,
        'textarea' => true,
        'option' => true,
        'noscript' => true,
    ];

    /** @var array<string,true> */
    private const VOID_TAGS = [
        'area' => true,
        'base' => true,
        'br' => true,
        'col' => true,
        'embed' => true,
        'hr' => true,
        'img' => true,
        'input' => true,
        'link' => true,
        'meta' => true,
        'param' => true,
        'source' => true,
        'track' => true,
        'wbr' => true,
    ];

    /** @var array<string,true> */
    private const CITEPROC_ALLOWED_TAGS = [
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

    private const ALLOWED_PROSE_SCHEMES = ['http', 'https', 'mailto', 'data'];
    private const SCRIPT_SCHEME_PATTERN = '/\A(?:javascript|vbscript|file|blob):/i';
    private const RASTER_DATA_URI_PATTERN = '/\Adata:image\/(?:png|jpe?g|gif|webp|avif);base64,/i';
    private const STYLE_ESCAPE_PATTERN = '/expression\s*\(|javascript:/i';

    public static function sanitizeProse(string $html): string
    {
        if (trim($html) === '') {
            return '';
        }

        $doc = self::parseHtmlFragment($html);
        if ($doc === null) {
            return htmlspecialchars($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        }
        $root = $doc->getElementById('__sanitizer_root__');
        if (!$root instanceof DOMElement) {
            return '';
        }

        self::cleanProseNode($root);

        return self::serializeInnerHtml($root);
    }

    public static function sanitizeCiteprocHtml(string $html): string
    {
        if (trim($html) === '') {
            return '';
        }

        $doc = self::parseHtmlFragment($html);
        if ($doc === null) {
            return htmlspecialchars($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        }
        $root = $doc->getElementById('__sanitizer_root__');
        if (!$root instanceof DOMElement) {
            return '';
        }

        self::cleanCiteprocNode($root);

        return trim(self::serializeInnerHtml($root));
    }

    private static function parseHtmlFragment(string $html): ?DOMDocument
    {
        $doc = new DOMDocument('1.0', 'UTF-8');
        $prev = libxml_use_internal_errors(true);
        $encoded = mb_encode_numericentity($html, [0x80, 0x10FFFF, 0, ~0], 'UTF-8');
        $wrapped = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="__sanitizer_root__">' . $encoded . '</div></body></html>';
        $ok = @$doc->loadHTML($wrapped);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        return $ok ? $doc : null;
    }

    private static function cleanProseNode(DOMNode $parent): void
    {
        $children = [];
        foreach ($parent->childNodes as $child) {
            $children[] = $child;
        }

        foreach ($children as $child) {
            if (!$child instanceof DOMElement) {
                continue;
            }
            $tag = strtolower($child->tagName);
            if (isset(self::DROPPED_TAGS[$tag])) {
                $parent->removeChild($child);
                continue;
            }
            if ($tag === 'input') {
                if (strtolower($child->getAttribute('type')) !== 'checkbox' || !$child->hasAttribute('disabled')) {
                    $parent->removeChild($child);
                    continue;
                }
                $isChecked = $child->hasAttribute('checked');
                $attrNames = [];
                foreach ($child->attributes as $attr) {
                    $attrNames[] = $attr->nodeName;
                }
                foreach ($attrNames as $attrName) {
                    $child->removeAttribute($attrName);
                }
                $child->setAttribute('type', 'checkbox');
                $child->setAttribute('disabled', '');
                if ($isChecked) {
                    $child->setAttribute('checked', '');
                }
                continue;
            }

            $toRemove = [];
            $updates = [];
            foreach ($child->attributes as $attr) {
                $name = strtolower($attr->nodeName);
                $rawValue = $attr->nodeValue ?? '';

                if (str_starts_with($name, 'on') || $name === 'srcdoc') {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }
                if ($name === 'encoding' && preg_match('/html/i', $rawValue) === 1) {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }

                $value = (($name === 'src' || $name === 'href') && str_starts_with($rawValue, '//'))
                    ? 'https:' . $rawValue
                    : $rawValue;

                $compact = self::asBrowserReads($value);
                if (preg_match(self::SCRIPT_SCHEME_PATTERN, $compact) === 1) {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }
                if (preg_match('/\Adata:/i', $compact) === 1 && preg_match(self::RASTER_DATA_URI_PATTERN, $compact) !== 1) {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }
                if (($name === 'src' || $name === 'href') && preg_match('/\A([a-z][a-z0-9+.-]*):/i', $compact, $sm) === 1) {
                    if (!in_array(strtolower($sm[1]), self::ALLOWED_PROSE_SCHEMES, true)) {
                        $toRemove[] = $attr->nodeName;
                        continue;
                    }
                }
                if ($name === 'style' && preg_match(self::STYLE_ESCAPE_PATTERN, $value) === 1) {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }

                if ($value !== $rawValue) {
                    $updates[$attr->nodeName] = $value;
                }
            }

            foreach ($toRemove as $attrName) {
                $child->removeAttribute($attrName);
            }
            foreach ($updates as $attrName => $val) {
                $child->setAttribute($attrName, $val);
            }

            if ($tag === 'iframe' && !$child->hasAttribute('loading')) {
                $child->setAttribute('loading', 'lazy');
            }

            self::cleanProseNode($child);
        }
    }

    private static function cleanCiteprocNode(DOMNode $parent): void
    {
        $children = [];
        foreach ($parent->childNodes as $child) {
            $children[] = $child;
        }

        foreach ($children as $child) {
            if (!$child instanceof DOMElement) {
                continue;
            }
            self::cleanCiteprocNode($child);
            $tag = strtolower($child->tagName);
            if (!isset(self::CITEPROC_ALLOWED_TAGS[$tag])) {
                while ($child->firstChild !== null) {
                    $parent->insertBefore($child->firstChild, $child);
                }
                $parent->removeChild($child);
                continue;
            }

            $allowedAttrs = match ($tag) {
                'span', 'div' => ['class'],
                'a' => ['href', 'target', 'rel', 'class'],
                default => [],
            };
            $toRemove = [];
            foreach ($child->attributes as $attr) {
                $name = strtolower($attr->nodeName);
                if (!in_array($name, $allowedAttrs, true)) {
                    $toRemove[] = $attr->nodeName;
                    continue;
                }
                if ($name === 'href') {
                    $compact = self::asBrowserReads($attr->nodeValue ?? '');
                    if (preg_match('/\A(?:https?|mailto):/i', $compact) !== 1) {
                        $toRemove[] = $attr->nodeName;
                    }
                }
            }
            foreach ($toRemove as $attrName) {
                $child->removeAttribute($attrName);
            }
        }
    }

    private static function asBrowserReads(string $value): string
    {
        return preg_replace('/[\x00-\x20]+/', '', $value) ?? '';
    }

    private static function serializeInnerHtml(DOMElement $root): string
    {
        $doc = $root->ownerDocument;
        if ($doc === null) {
            return '';
        }
        $out = '';
        foreach ($root->childNodes as $node) {
            $out .= self::serializeNode($node);
        }

        return $out;
    }

    private static function serializeNode(DOMNode $node): string
    {
        if ($node->nodeType === XML_TEXT_NODE) {
            return htmlspecialchars((string) $node->nodeValue, ENT_NOQUOTES | ENT_SUBSTITUTE, 'UTF-8');
        }
        if ($node->nodeType === XML_COMMENT_NODE) {
            return '';
        }
        if (!$node instanceof DOMElement) {
            return '';
        }

        $tag = strtolower($node->tagName);
        $attrs = '';
        foreach ($node->attributes as $attr) {
            $attrs .= ' ' . strtolower($attr->nodeName) . '="' . htmlspecialchars((string) $attr->nodeValue, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '"';
        }
        if (isset(self::VOID_TAGS[$tag])) {
            return '<' . $tag . $attrs . '>';
        }
        $inner = '';
        foreach ($node->childNodes as $child) {
            $inner .= self::serializeNode($child);
        }

        return '<' . $tag . $attrs . '>' . $inner . '</' . $tag . '>';
    }
}
