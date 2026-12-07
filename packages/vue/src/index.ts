export * from "./mermaid.js";
export * from "./composables/useBlogClient.js";
export * from "./composables/useBlogPosts.js";
export * from "./composables/useBlogPost.js";
export * from "./composables/useBlogComments.js";
export * from "./composables/useCitationPopover.js";
export * from "./composables/useMermaid.js";

export { default as BlogImageLightbox } from "./components/BlogImageLightbox.vue";
export { default as BlogLocalDateTime } from "./components/BlogLocalDateTime.vue";
export { default as BlogArticleContent } from "./components/BlogArticleContent.vue";
export { default as BlogCommentSection } from "./components/BlogCommentSection.vue";

export const ZH_COMMENT_LABELS = {
  heading: "评论",
  empty: "暂无评论。",
  name: "昵称",
  comment: "评论内容",
  email: "邮箱（选填）",
  website: "网站（选填）",
  optionalFields: "更多选项",
  submit: "发表评论",
  verifying: "正在验证...",
  sending: "发送中...",
  submitted: "评论已提交。",
  rateLimited: "发言过于频繁，请稍后再试。",
  verifyRequired: "人机验证失败，请重试。",
  submitError: "评论提交失败，请稍后重试。",
  replyBadge: "回复",
} as const;
