export const DEFAULT_STRIPPED_BIB_FIELDS: Set<string>;

export function sidecarBibPathForMarkdown(mdFilePath: string): string;

export function splitBibtexEntries(bibtex: string): {
  declarations: string[];
  entries: Array<{ key: string; raw: string }>;
};

export function dedupeBibtexEntries(chunks: string[]): string;

export function mergeBibtexPools(
  ...chunks: Array<string | null | undefined>
): string;

export function extractCitedKeysFromMarkdown(markdown: string): string[];

export function stripBibtexFields(
  rawEntry: string,
  extraStripFields?: Iterable<string>,
): string;

export function pruneBibtexForMarkdown(
  markdown: string,
  sourceBibtex?: string | null,
  fallbackBibtex?: string | null,
): string;

export interface ExtractedCitationFrontmatter {
  body: string;
  bibliography: string | null;
  citationStyle: "apa" | "ieee" | "gb-t-7714" | "chicago" | null;
  frontmatter: string | null;
}

export function extractCitationFrontmatter(
  rawBody: string | null | undefined,
): ExtractedCitationFrontmatter;

export function stripCitationFrontmatter(
  rawBody: string | null | undefined,
): string;

export function embedCitationFrontmatter(
  rawBody: string | null | undefined,
  options?: {
    bibliography?: string | null;
    citationStyle?: string | null;
  },
): string;
