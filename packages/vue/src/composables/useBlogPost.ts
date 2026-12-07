import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import {
  publicPostPath,
  type PublicBlogClient,
  type PublicBlogPost,
} from "@blog-studio/protocol";
import { useBlogClient } from "./useBlogClient.js";

export function useBlogPost(
  slug: MaybeRefOrGetter<string>,
  options: {
    locale?: MaybeRefOrGetter<string | undefined>;
    client?: PublicBlogClient;
    immediate?: boolean;
  } = {},
) {
  const client = useBlogClient(options.client);
  const post = ref<PublicBlogPost | null>(null);
  const loading = ref(false);
  const error = ref<unknown>(null);

  async function refresh() {
    const targetSlug = toValue(slug);
    if (!targetSlug) {
      post.value = null;
      return;
    }
    loading.value = true;
    error.value = null;
    try {
      post.value = await client.getPost(targetSlug, {
        locale: toValue(options.locale),
      });
    } catch (err) {
      error.value = err;
      post.value = null;
    } finally {
      loading.value = false;
    }
  }

  watch(
    [() => toValue(slug), () => toValue(options.locale)],
    () => {
      void refresh();
    },
    { immediate: options.immediate ?? true },
  );

  const canonicalSlug = computed(() =>
    post.value ? publicPostPath(post.value).split("/blog/")[1] ?? post.value.slug : null,
  );
  const isCanonical = computed(() =>
    Boolean(post.value && canonicalSlug.value === toValue(slug)),
  );
  const isScheduled = computed(() => {
    const pub = post.value?.publishedAt;
    return Boolean(pub) && new Date(pub as string) > new Date();
  });
  const isNoindex = computed(
    () => isScheduled.value || post.value?.status === "hidden",
  );

  return {
    post,
    canonicalSlug,
    isCanonical,
    isScheduled,
    isNoindex,
    loading,
    error,
    refresh,
  };
}
