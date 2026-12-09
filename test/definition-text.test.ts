import { describe, expect, it } from "vitest";
import { clipText, embeddingText, plainDefinition } from "../src/definition-text.js";

describe("plainDefinition", () => {
  it("resolves inline cross-references to their display term", () => {
    expect(plainDefinition("practice and process of applying statutory and regulatory structure and enforcement to {{0.01,metrology}}"))
      .toBe("practice and process of applying statutory and regulatory structure and enforcement to metrology");
    expect(plainDefinition("{{3.1,quantity}} that {{3.2,kind}}"))
      .toBe("quantity that kind");
  });

  it("collapses whitespace and tolerates missing content", () => {
    expect(plainDefinition("a \n b\t c")).toBe("a b c");
    expect(plainDefinition(null)).toBe("");
    expect(plainDefinition(undefined)).toBe("");
  });
});

describe("embeddingText", () => {
  it("embeds the term followed by the definition", () => {
    expect(embeddingText("legal metrology", "practice and process of applying statutory structure"))
      .toBe("legal metrology. practice and process of applying statutory structure");
  });

  it("cleans the definition before embedding", () => {
    expect(embeddingText("metrology", "science of {{1.1,measurement}}"))
      .toBe("metrology. science of measurement");
  });

  it("falls back to the term alone when there is no definition", () => {
    expect(embeddingText("legal metrology", null)).toBe("legal metrology.");
    expect(embeddingText("legal metrology", "  ")).toBe("legal metrology.");
  });
});

describe("clipText", () => {
  it("keeps short texts whole", () => {
    expect(clipText("legal metrology. practice and process.")).toBe("legal metrology. practice and process.");
  });

  it("cuts long texts at a word boundary", () => {
    const long = "word ".repeat(400).trim();
    const clipped = clipText(long, 1000);
    expect(clipped.length).toBeLessThanOrEqual(1000);
    expect(clipped.endsWith("word")).toBe(true);
    expect(clipped.startsWith("word word")).toBe(true);
  });
});
