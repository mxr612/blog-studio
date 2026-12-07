import type { BlogPost, Locale, PostTranslation } from "./types.js";

export const translationFields = ["title", "summary", "body"] as const;

export function translationLocales(
  item?: Pick<BlogPost, "sourceLocale">,
): {
  source: Locale;
  target: Locale;
} {
  const source: Locale = item?.sourceLocale === "zh" ? "zh" : "en";
  return { source, target: source === "zh" ? "en" : "zh" };
}

export function translationOutOfDate(
  item?: Pick<BlogPost, "sourceLocale" | "translations">,
): boolean {
  const { source, target } = translationLocales(item);
  const stored = item?.translations?.[source]?.contentHash;
  const translated: PostTranslation | undefined = item?.translations?.[target];
  if (!stored || !translated) return false;
  return translated.status === "ready" && translated.contentHash !== stored;
}

export function translationLabel(
  item?: Pick<BlogPost, "sourceLocale" | "translations">,
): string {
  const { target } = translationLocales(item);
  const status = item?.translations?.[target]?.status ?? "missing";
  return translationOutOfDate(item) ? `${status} (out of date)` : status;
}

export function missingTranslationFields(
  item: Pick<BlogPost, "sourceLocale" | "translations">,
): string[] {
  const { target } = translationLocales(item);
  const translation = item.translations?.[target];
  if (
    !translation ||
    translation.status !== "ready" ||
    translationOutOfDate(item)
  ) {
    return [...translationFields];
  }
  return translationFields.filter((field) => !translation[field]?.trim());
}
