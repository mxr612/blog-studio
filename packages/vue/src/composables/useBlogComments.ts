import {
  onBeforeUnmount,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from "vue";
import type {
  PublicBlogClient,
  PublicComment,
  SubmitCommentInput,
  SubmitCommentResult,
} from "@blog-studio/protocol";
import { useBlogClient } from "./useBlogClient.js";

export type CommentSubmitPhase = "idle" | "verifying" | "sending";

export function useBlogComments(
  slug: MaybeRefOrGetter<string>,
  options: {
    client?: PublicBlogClient;
    immediate?: boolean;
  } = {},
) {
  const client = useBlogClient(options.client);
  const comments = ref<PublicComment[]>([]);
  const loading = ref(false);
  const submitPhase = ref<CommentSubmitPhase>("idle");
  const error = ref<unknown>(null);
  let activeController: AbortController | null = null;

  async function refresh() {
    const targetSlug = toValue(slug);
    if (!targetSlug) {
      comments.value = [];
      return;
    }
    loading.value = true;
    error.value = null;
    try {
      comments.value = await client.listComments(targetSlug);
    } catch (err) {
      error.value = err;
    } finally {
      loading.value = false;
    }
  }

  async function submit(
    input: SubmitCommentInput,
  ): Promise<SubmitCommentResult | null> {
    if (submitPhase.value !== "idle") return null;
    const targetSlug = toValue(slug);
    if (!targetSlug) return null;

    submitPhase.value = "verifying";
    error.value = null;
    const controller = new AbortController();
    activeController = controller;

    try {
      const result = await client.submitCommentWithPow(targetSlug, input, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      submitPhase.value = "sending";
      await refresh();
      return result;
    } catch (err) {
      if (!controller.signal.aborted) {
        error.value = err;
      }
      throw err;
    } finally {
      if (activeController === controller) {
        activeController = null;
        submitPhase.value = "idle";
      }
    }
  }

  watch(
    () => toValue(slug),
    () => {
      void refresh();
    },
    { immediate: options.immediate ?? true },
  );

  onBeforeUnmount(() => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });

  return {
    comments,
    loading,
    submitPhase,
    error,
    refresh,
    submit,
  };
}
