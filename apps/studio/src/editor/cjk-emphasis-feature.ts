import type { Editor } from "@milkdown/kit/core";
import type { RemarkPluginRaw } from "@milkdown/kit/transformer";
import { $remark } from "@milkdown/kit/utils";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";

export const remarkCjkFriendlyPlugin = $remark(
  "remarkCjkFriendly",
  () => remarkCjkFriendly as unknown as RemarkPluginRaw<unknown>,
);

export const remarkCjkFriendlyGfmStrikethroughPlugin = $remark(
  "remarkCjkFriendlyGfmStrikethrough",
  () => remarkCjkFriendlyGfmStrikethrough as unknown as RemarkPluginRaw<unknown>,
);

/**
 * Enable CJK-friendly emphasis/strong (`*`, `**`, `***`) and GFM strikethrough
 * (`~~`) parsing and serialization alongside Milkdown's remark pipeline.
 */
export function createCjkEmphasisFeature() {
  return (editor: Editor) => {
    editor
      .use(remarkCjkFriendlyPlugin)
      .use(remarkCjkFriendlyGfmStrikethroughPlugin);
  };
}
