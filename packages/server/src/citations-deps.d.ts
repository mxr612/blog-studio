declare module "citeproc" {
  export interface CiteprocCiteItem {
    id: string;
    locator?: string;
    label?: string;
    prefix?: string;
    suffix?: string;
    "suppress-author"?: boolean;
  }

  export interface CiteprocCluster {
    citationItems: CiteprocCiteItem[];
    properties?: {
      noteIndex?: number;
    };
  }

  export interface CiteprocSys {
    retrieveLocale(lang: string): string;
    retrieveItem(id: string): Record<string, unknown> | undefined;
  }

  export interface CiteprocBibMeta {
    hangingindent?: boolean;
    "second-field-align"?: string | boolean;
    entry_ids?: string[][];
    bibliography_errors?: unknown[];
  }

  export class Engine {
    constructor(
      sys: CiteprocSys,
      styleXml: string,
      lang?: string,
      forceLang?: boolean,
    );
    setOutputFormat(format: "html" | "text" | "rtf"): void;
    updateItems(itemIds: string[]): void;
    rebuildProcessorState(
      clusters: CiteprocCluster[],
      mode: "html" | "text",
      citationsPost: unknown[],
    ): Array<[string, number, string]>;
    makeBibliography(): [CiteprocBibMeta, string[]] | false;
  }

  const CSL: {
    Engine: typeof Engine;
  };
  export default CSL;
}
