import { describe, expect, it } from "vitest";
import { draftMatchesPublished } from "@mxr612/blog-sdk/server";
import {
  isBlankDraft,
  normalizeBodyForCompare,
  stagedDraftMatchesLive,
} from "@mxr612/blog-cli/draft-compare";

const live = {
  title: "道别是一件难事",
  body: "第一段\r\n\r\n第二段  \r\n\r\n",
  tags: ["随笔"],
  publishedAt: "2024-07-21T16:22:00.000Z",
};
// What the editor hands back after loading `live`: LF, no trailing blanks.
const reserialised = { ...live, body: "第一段\n\n第二段\n" };

describe("draft vs live comparison (server and Studio agree)", () => {
  it("treats line endings and trailing blanks as no change", () => {
    expect(normalizeBodyForCompare(live.body)).toBe("第一段\n\n第二段");
    expect(draftMatchesPublished(reserialised, live)).toBe(true);
    expect(stagedDraftMatchesLive(reserialised, live)).toBe(true);
  });

  it("still sees a real edit", () => {
    const edited = { ...reserialised, body: "第一段\n\n第二段改了\n" };
    expect(draftMatchesPublished(edited, live)).toBe(false);
    expect(stagedDraftMatchesLive(edited, live)).toBe(false);
  });

  it("still sees a change to blank lines inside the body", () => {
    const edited = { ...reserialised, body: "第一段\n第二段\n" };
    expect(draftMatchesPublished(edited, live)).toBe(false);
    expect(stagedDraftMatchesLive(edited, live)).toBe(false);
  });

  it("compares title, tags and date", () => {
    for (const patch of [
      { title: "新标题" },
      { tags: ["随笔", "新"] },
      { publishedAt: "2025-01-01T00:00:00.000Z" },
    ]) {
      expect(draftMatchesPublished({ ...reserialised, ...patch }, live)).toBe(
        false,
      );
      expect(stagedDraftMatchesLive({ ...reserialised, ...patch }, live)).toBe(
        false,
      );
    }
  });

  it("lets Studio leave publishedAt out without counting it as a change", () => {
    const { publishedAt: _omitted, ...withoutDate } = reserialised;
    expect(stagedDraftMatchesLive(withoutDate, live)).toBe(true);
  });

  it("detects bibliography and citationStyle changes consistently", () => {
    const liveWithBib = {
      ...live,
      bibliography: "@article{a, title={A}}\r\n",
      citationStyle: "apa",
    };
    expect(
      stagedDraftMatchesLive(
        {
          ...reserialised,
          bibliography: "@article{a, title={A}}\n",
          citationStyle: "apa",
        },
        liveWithBib,
      ),
    ).toBe(true);
    expect(
      stagedDraftMatchesLive(
        {
          ...reserialised,
          bibliography: "@article{b, title={B}}",
          citationStyle: "apa",
        },
        liveWithBib,
      ),
    ).toBe(false);
    expect(
      stagedDraftMatchesLive(
        {
          ...reserialised,
          bibliography: "@article{a, title={A}}",
          citationStyle: "ieee",
        },
        liveWithBib,
      ),
    ).toBe(false);
  });

  it("compares summary when draft supplies it and ignores summary when omitted", () => {
    const liveWithSummary = { ...live, summary: "原有摘要" };
    expect(draftMatchesPublished(reserialised, liveWithSummary)).toBe(true);
    expect(stagedDraftMatchesLive(reserialised, liveWithSummary)).toBe(true);

    expect(
      draftMatchesPublished(
        { ...reserialised, summary: "  原有摘要 " },
        liveWithSummary,
      ),
    ).toBe(true);
    expect(
      stagedDraftMatchesLive(
        { ...reserialised, summary: "  原有摘要 " },
        liveWithSummary,
      ),
    ).toBe(true);

    expect(
      draftMatchesPublished(
        { ...reserialised, summary: "修改后的摘要" },
        liveWithSummary,
      ),
    ).toBe(false);
    expect(
      stagedDraftMatchesLive(
        { ...reserialised, summary: "" },
        liveWithSummary,
      ),
    ).toBe(false);
  });

  it("treats non-empty summary as non-blank in isBlankDraft", () => {
    expect(
      isBlankDraft({ title: "", summary: "只有摘要", body: "", tags: [] }),
    ).toBe(false);
    expect(
      isBlankDraft({ title: "", summary: "   ", body: "", tags: [] }),
    ).toBe(true);
  });
});
