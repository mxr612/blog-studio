import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildExportDocxBase64 } from "../src/utils/export-docx";

const ONE_BY_ONE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function readZipEntryUtf8(zip: Buffer, targetName: string): string | null {
  // Locate End of Central Directory record
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65558); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("ZIP EOCD not found");
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let cdOffset = zip.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (zip.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header");
    }
    const method = zip.readUInt16LE(cdOffset + 10);
    const compressedSize = zip.readUInt32LE(cdOffset + 20);
    const nameLen = zip.readUInt16LE(cdOffset + 28);
    const extraLen = zip.readUInt16LE(cdOffset + 30);
    const commentLen = zip.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zip.readUInt32LE(cdOffset + 42);
    const name = zip
      .subarray(cdOffset + 46, cdOffset + 46 + nameLen)
      .toString("utf8");

    if (name === targetName) {
      const lhNameLen = zip.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const compressed = zip.subarray(dataStart, dataStart + compressedSize);
      const raw =
        method === 0
          ? compressed
          : method === 8
            ? inflateRawSync(compressed)
            : (() => {
                throw new Error(`Unsupported ZIP method ${method}`);
              })();
      return raw.toString("utf8");
    }

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

describe("export-docx", () => {
  it("generates a valid OOXML .docx archive containing formatted content, image, and citations", async () => {
    const bib = `@book{knuth1984,
      title = {The TeXbook},
      author = {Knuth, Donald E.},
      publisher = {Addison-Wesley},
      year = {1984}
    }`;
    const body = [
      "## Section Heading",
      "",
      "Paragraph with **bold**, *italic*, ~~strike~~, `inlineCode()`, [Link](https://example.com), and [@knuth1984].",
      "",
      "> Quoted wisdom",
      "",
      "```ts",
      "const x = 42;",
      "```",
      "",
      "- Bullet one",
      "- [x] Done task",
      "",
      "1. First ordered",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| Val1 | Val2 |",
      "",
      `![Tiny dot](${ONE_BY_ONE_PNG_DATA_URL})`,
    ].join("\n");

    const base64 = await buildExportDocxBase64(
      {
        title: "DOCX Export Test",
        summary: "Summary inside docx",
        body,
        tags: ["word"],
        publishedAt: "2026-10-15T00:00:00.000Z",
        bibliography: bib,
        citationStyle: "apa",
      },
      {
        theme: "academic",
        pageSize: "A4",
        showPageNumbers: true,
        footerText: "Export Footer",
      },
    );

    const zip = Buffer.from(base64, "base64");
    expect(zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(
      true,
    );

    const documentXml = readZipEntryUtf8(zip, "word/document.xml");
    expect(documentXml).toBeTruthy();
    expect(documentXml).toContain("DOCX Export Test");
    expect(documentXml).toContain("Summary inside docx");
    expect(documentXml).toContain("Section Heading");
    expect(documentXml).toContain("inlineCode()");
    expect(documentXml).toContain("Quoted wisdom");
    expect(documentXml).toContain("const x = 42;");
    expect(documentXml).toContain("Bullet one");
    expect(documentXml).toContain("☑");
    expect(documentXml).toContain("First ordered");
    expect(documentXml).toContain("Val1");
    expect(documentXml).toContain("Val2");
    expect(documentXml).toContain("Knuth");
    expect(documentXml).toContain("References");
    expect(documentXml).toContain("The TeXbook");
    expect(documentXml).toContain("drawing");
  });

  it("omits trailing References section when includeReferences is false while keeping inline citation", async () => {
    const bib = `@book{knuth1984,
      title = {The TeXbook},
      author = {Knuth, Donald E.},
      publisher = {Addison-Wesley},
      year = {1984}
    }`;
    const base64 = await buildExportDocxBase64(
      {
        title: "No Refs DOCX",
        body: "See [@knuth1984] for typesetting details.",
        bibliography: bib,
        citationStyle: "apa",
      },
      {
        includeReferences: false,
      },
    );
    const zip = Buffer.from(base64, "base64");
    const documentXml = readZipEntryUtf8(zip, "word/document.xml");
    expect(documentXml).toBeTruthy();
    expect(documentXml).toContain("Knuth");
    expect(documentXml).not.toContain("The TeXbook");
    expect(documentXml).not.toContain("References");
  });

  it("strips Milkdown resize ratio captions while keeping explicit titles in docx", async () => {
    const base64 = await buildExportDocxBase64({
      title: "Ratio Test",
      body: [
        `![1.00](${ONE_BY_ONE_PNG_DATA_URL})`,
        "",
        `![0.75](${ONE_BY_ONE_PNG_DATA_URL} "Figure Caption")`,
      ].join("\n"),
    });
    const zip = Buffer.from(base64, "base64");
    const documentXml = readZipEntryUtf8(zip, "word/document.xml");
    expect(documentXml).toBeTruthy();
    expect(documentXml).not.toContain("1.00");
    expect(documentXml).not.toContain("0.75");
    expect(documentXml).toContain("Figure Caption");
  });
});
