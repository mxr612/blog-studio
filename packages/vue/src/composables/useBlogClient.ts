import { inject, provide, type InjectionKey } from "vue";
import {
  createPublicBlogClient,
  type PublicBlogClient,
} from "@blog-studio/protocol";

export const BLOG_CLIENT_KEY: InjectionKey<PublicBlogClient> =
  Symbol("blog-studio-client");

export function provideBlogClient(client: PublicBlogClient): void {
  provide(BLOG_CLIENT_KEY, client);
}

export function useBlogClient(
  override?: PublicBlogClient,
): PublicBlogClient {
  if (override) return override;
  return inject(BLOG_CLIENT_KEY, null) ?? createPublicBlogClient();
}
