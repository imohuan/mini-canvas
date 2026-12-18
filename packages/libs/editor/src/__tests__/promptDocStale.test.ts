import { describe, expect, it } from "vitest";
import { promptDocMatchesPlainText } from "../useEditor";

function promptDoc(text: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        ...(text ? { content: [{ type: "text", text }] } : {}),
      },
    ],
  };
}

describe("外部文本更新时的富文本快照校验", () => {
  it("旧快照的文字与新文本不同：不能拿旧快照把新文本盖回去", () => {
    expect(promptDocMatchesPlainText(promptDoc("第一段，第二段，"), "第一段，第二段，第三段，第四段")).toBe(false);
  });

  it("快照与新文本一致：保留标签等富文本结构", () => {
    expect(promptDocMatchesPlainText(promptDoc("第一段，第二段，"), "第一段，第二段，")).toBe(true);
  });

  it("坏快照不能参与恢复", () => {
    expect(promptDocMatchesPlainText({ type: "doc", content: [{ type: "nope" }] }, "正文")).toBe(false);
    expect(promptDocMatchesPlainText(null, "正文")).toBe(false);
  });
});
