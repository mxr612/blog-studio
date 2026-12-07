import { publicPostPath, type BlogPost, type Locale } from "@blog-studio/protocol";
import { renderMarkdownWithCitations } from "./citations.js";
import { renderMarkdown } from "./markdown.js";

export const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const absolutizeHtml = (html: string, origin: string): string =>
  html.replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${origin.replace(/\/+$/, "")}/`);

export interface BuildRssOptions {
  title: string;
  description: string;
  origin: string;
  feedLink: string;
  locale: Locale;
  posts: BlogPost[];
  postUrl?: (post: BlogPost, origin: string, locale: Locale) => string;
}

export function buildRssXml(options: BuildRssOptions): string {
  const origin = options.origin.replace(/\/+$/, "");
  const math = { math: "mathml" } as const;
  const resolveUrl =
    options.postUrl ??
    ((post, orig, loc) => `${orig}/${loc}${publicPostPath(post)}`);

  const items = options.posts
    .map((post) => {
      const url = resolveUrl(post, origin, options.locale);
      const summary = absolutizeHtml(
        renderMarkdown(post.summary, math),
        origin,
      );
      const content = absolutizeHtml(
        renderMarkdownWithCitations(post.body, {
          ...math,
          bibliography: post.bibliography,
          citationStyle: post.citationStyle,
          locale: options.locale,
        }),
        origin,
      );
      const pubDate = new Date(
        post.publishedAt ?? post.updatedAt,
      ).toUTCString();
      return `<item><title>${escapeXml(post.title)}</title><link>${escapeXml(url)}</link><guid isPermaLink="true">${escapeXml(url)}</guid><description>${escapeXml(summary)}</description><content:encoded>${escapeXml(content)}</content:encoded><pubDate>${pubDate}</pubDate></item>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${escapeXml(options.title)}</title><link>${escapeXml(options.feedLink)}</link><description>${escapeXml(options.description)}</description>${items}</channel></rss>`;
}
