import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import type {
  BlogPage,
  PublicBlogClient,
  PublicBlogPost,
} from "@blog-studio/protocol";
import { useBlogClient } from "./useBlogClient.js";

export function useBlogPosts(
  options: {
    page?: MaybeRefOrGetter<number | undefined>;
    locale?: MaybeRefOrGetter<string | undefined>;
    client?: PublicBlogClient;
    immediate?: boolean;
  } = {},
) {
  const client = useBlogClient(options.client);
  const data = ref<BlogPage<PublicBlogPost> | null>(null);
  const loading = ref(false);
  const error = ref<unknown>(null);

  async function refresh() {
    loading.value = true;
    error.value = null;
    try {
      data.value = await client.listPosts({
        page: toValue(options.page),
        locale: toValue(options.locale),
      });
    } catch (err) {
      error.value = err;
    } finally {
      loading.value = false;
    }
  }

  watch(
    [() => toValue(options.page), () => toValue(options.locale)],
    () => {
      void refresh();
    },
    { immediate: options.immediate ?? true },
  );

  return {
    data,
    items: computed(() => data.value?.items ?? []),
    page: computed(() => data.value?.page ?? 1),
    pageCount: computed(() => data.value?.pageCount ?? 1),
    pages: computed(() => data.value?.pages ?? []),
    loading,
    error,
    refresh,
  };
}
