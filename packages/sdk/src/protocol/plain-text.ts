const namedEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
};

function decodeEntities(value: string): string {
  return value.replace(
    /&(#[0-9a-fx]+|[a-z]+);/gi,
    (match, body: string): string => {
      if (!body.startsWith("#"))
        return namedEntities[body.toLowerCase()] ?? match;
      const hex = /^#x/i.test(body);
      const code = Number.parseInt(
        hex ? body.slice(2) : body.slice(1),
        hex ? 16 : 10,
      );
      if (!Number.isInteger(code) || code < 1 || code > 0x10ffff) return match;
      if (code >= 0xd800 && code <= 0xdfff) return match;
      return String.fromCodePoint(code);
    },
  );
}

/**
 * Strip HTML tags, decode basic entities, collapse whitespace, and truncate cleanly.
 */
export function plainText(html: string, limit = 200): string {
  const text = decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?。，、；：！？])/g, "$1")
    .trim();
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const boundary = head.lastIndexOf(" ");
  return `${(boundary > limit * 0.6 ? head.slice(0, boundary) : head).trimEnd()}…`;
}
