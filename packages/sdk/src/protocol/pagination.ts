import type { BlogPage, BlogPost } from "./types.js";

export function formatBlogPageLabel(
  post: Pick<BlogPost, "publishedAt" | "updatedAt">,
): string | null {
  const value = post.publishedAt ?? post.updatedAt;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getUTCFullYear()).slice(-2)}/${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function paginateBlogPosts<
  T extends Pick<BlogPost, "publishedAt" | "updatedAt">,
>(posts: T[], requestedPage = 1, pageSize = 10): BlogPage<T> {
  const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  const pageCount = Math.max(1, Math.ceil(posts.length / safeSize));
  const page = Math.min(Math.max(1, Math.trunc(requestedPage) || 1), pageCount);
  const pages = Array.from({ length: pageCount }, (_, index) => {
    const first = posts[index * safeSize];
    return {
      page: index + 1,
      label: first ? formatBlogPageLabel(first) : null,
    };
  });
  return {
    items: posts.slice((page - 1) * safeSize, page * safeSize),
    page,
    pageSize: safeSize,
    pageCount,
    label: pages[page - 1]?.label ?? null,
    pages,
  };
}
