<template>
  <section class="blog-comments" :data-post-slug="slug">
    <div class="blog-comments-heading">
      <h2>{{ mergedLabels.heading }}</h2>
      <span class="blog-comments-count">{{ comments.length }}</span>
    </div>

    <div v-if="topLevelComments.length > 0" class="blog-comment-list">
      <article
        v-for="comment in topLevelComments"
        :id="`comment-${comment.id}`"
        :key="comment.id"
        class="blog-comment"
      >
        <div class="blog-comment-meta">
          <strong>
            <a
              v-if="safeHref(comment.url)"
              :href="safeHref(comment.url)!"
              rel="nofollow noopener noreferrer ugc"
              target="_blank"
              >{{ comment.author || "Anonymous" }}</a
            >
            <template v-else>{{ comment.author || "Anonymous" }}</template>
          </strong>
          <BlogLocalDateTime :value="comment.createdAt" :locale="locale" />
        </div>
        <p class="blog-comment-body">{{ comment.body }}</p>
        <div
          v-if="repliesFor(comment.id).length > 0"
          class="blog-comment-replies"
        >
          <div
            v-for="reply in repliesFor(comment.id)"
            :key="reply.id"
            class="blog-comment-reply"
          >
            <div class="blog-comment-meta">
              <strong>{{ reply.author || "Admin" }}</strong>
              <span class="blog-comment-reply-badge">{{
                mergedLabels.replyBadge
              }}</span>
              <BlogLocalDateTime :value="reply.createdAt" :locale="locale" />
            </div>
            <p class="blog-comment-body">{{ reply.body }}</p>
          </div>
        </div>
      </article>
    </div>
    <p v-else class="blog-comments-empty">{{ mergedLabels.empty }}</p>

    <form class="blog-comment-form" @submit.prevent="handleSubmit">
      <label class="blog-comment-field">
        <span>{{ mergedLabels.name }}</span>
        <input
          v-model="form.author"
          name="author"
          required
          maxlength="80"
        />
      </label>
      <label class="blog-comment-field">
        <span>{{ mergedLabels.comment }}</span>
        <textarea
          v-model="form.body"
          name="body"
          required
          maxlength="5000"
          rows="4"
        />
      </label>
      <div class="blog-comment-honeypot" aria-hidden="true">
        <label>
          <span>Subject</span>
          <input
            v-model="form.subject"
            name="subject"
            type="text"
            tabindex="-1"
            autocomplete="off"
          />
        </label>
      </div>
      <div class="blog-comment-actions">
        <button
          type="button"
          class="blog-comment-optional-toggle"
          :aria-expanded="showOptional"
          @click="showOptional = !showOptional"
        >
          {{ mergedLabels.optionalFields }}
        </button>
        <button
          type="submit"
          class="blog-comment-submit"
          :disabled="submitPhase !== 'idle'"
        >
          {{
            submitPhase === "verifying"
              ? mergedLabels.verifying
              : submitPhase === "sending"
                ? mergedLabels.sending
                : mergedLabels.submit
          }}
        </button>
      </div>
      <div v-if="showOptional" class="blog-comment-optional-fields">
        <label class="blog-comment-field">
          <span>{{ mergedLabels.email }}</span>
          <input v-model="form.email" name="email" type="email" maxlength="160" />
        </label>
        <label class="blog-comment-field">
          <span>{{ mergedLabels.website }}</span>
          <input
            v-model="form.url"
            name="url"
            type="url"
            placeholder="https://"
            maxlength="300"
          />
        </label>
      </div>
      <p v-if="statusMessage" class="blog-comment-status" role="status">
        {{ statusMessage }}
      </p>
    </form>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import {
  PublicBlogError,
  type PublicBlogClient,
  type PublicComment,
  type SubmitCommentResult,
} from "@blog-studio/protocol";
import { useBlogComments } from "../composables/useBlogComments.js";
import BlogLocalDateTime from "./BlogLocalDateTime.vue";

export interface CommentSectionLabels {
  heading: string;
  empty: string;
  name: string;
  comment: string;
  email: string;
  website: string;
  optionalFields: string;
  submit: string;
  verifying: string;
  sending: string;
  submitted: string;
  rateLimited: string;
  verifyRequired: string;
  submitError: string;
  replyBadge: string;
}

const DEFAULT_LABELS: CommentSectionLabels = {
  heading: "Comments",
  empty: "No comments yet.",
  name: "Name",
  comment: "Comment",
  email: "Email (optional)",
  website: "Website (optional)",
  optionalFields: "Optional fields",
  submit: "Submit",
  verifying: "Verifying...",
  sending: "Sending...",
  submitted: "Comment submitted.",
  rateLimited: "Please wait before commenting again.",
  verifyRequired: "Verification failed; please retry.",
  submitError: "Failed to submit comment.",
  replyBadge: "Reply",
};

const props = withDefaults(
  defineProps<{
    slug: string;
    client?: PublicBlogClient;
    locale?: string;
    labels?: Partial<CommentSectionLabels>;
  }>(),
  {
    client: undefined,
    locale: undefined,
    labels: undefined,
  },
);

const emit = defineEmits<{
  (e: "submitted", result: SubmitCommentResult): void;
}>();

const mergedLabels = computed<CommentSectionLabels>(() => ({
  ...DEFAULT_LABELS,
  ...(props.labels ?? {}),
}));

const { comments, submitPhase, submit } = useBlogComments(() => props.slug, {
  client: props.client,
});

const topLevelComments = computed(() =>
  comments.value.filter((c) => !c.parentId),
);

const repliesByParent = computed(() => {
  const map = new Map<string, PublicComment[]>();
  for (const comment of comments.value) {
    if (!comment.parentId) continue;
    const list = map.get(comment.parentId) ?? [];
    list.push(comment);
    map.set(comment.parentId, list);
  }
  return map;
});

function repliesFor(parentId: string): PublicComment[] {
  return repliesByParent.value.get(parentId) ?? [];
}

function safeHref(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

const form = reactive({
  author: "",
  email: "",
  url: "",
  body: "",
  subject: "",
});
const showOptional = ref(false);
const statusMessage = ref("");

async function handleSubmit() {
  if (submitPhase.value !== "idle") return;
  statusMessage.value = "";
  try {
    const result = await submit({
      author: form.author,
      body: form.body,
      email: form.email || undefined,
      url: form.url || undefined,
      subject: form.subject || undefined,
    });
    if (!result) return;
    form.author = "";
    form.email = "";
    form.url = "";
    form.body = "";
    form.subject = "";
    showOptional.value = false;
    statusMessage.value = mergedLabels.value.submitted;
    emit("submitted", result);
  } catch (err) {
    if (err instanceof PublicBlogError) {
      if (err.status === 429) {
        statusMessage.value = mergedLabels.value.rateLimited;
        return;
      }
      if (err.code === "POW_INVALID") {
        statusMessage.value = mergedLabels.value.verifyRequired;
        return;
      }
    }
    statusMessage.value = mergedLabels.value.submitError;
  }
}
</script>
