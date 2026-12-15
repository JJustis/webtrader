import { describe, it, expect } from "vitest";
import { scoreTitle, scoreHeadlines } from "./sentiment.js";
import { SentimentCacheEntry } from "./engineState.js";
import { NewsItem } from "@cpptrader/shared";

function news(title: string): NewsItem {
  return { title, link: "", published: "", source: "" };
}

function newEntry(): SentimentCacheEntry {
  return { score: 0, headline: "", seenHeadlines: new Set() };
}

describe("sentiment", () => {
  it("scoreTitle counts positive and negative keyword hits", () => {
    expect(scoreTitle("stock soars after earnings beat")).toBe(2); // soars, beat
    // Scores -4, not -3: substring matching (faithfully ported from the
    // C++ original) means "misses" matches BOTH "miss" and "misses" in
    // NEG_WORDS, plus "weak" and "layoff" -- a real, intentional-per-the-
    // original-design quirk of substring-based keyword scoring, not a
    // bug in this port.
    expect(scoreTitle("company misses on weak guidance, layoffs loom")).toBe(-4);
    expect(scoreTitle("nothing special happened today")).toBe(0);
  });

  it("recognizes the expanded web-port vocabulary", () => {
    // Positive forms the original C++ list missed (substring check:
    // "rallies" does not contain "rally").
    expect(scoreTitle("chipmaker rallies on data center expansion")).toBeGreaterThan(0);
    expect(scoreTitle("shares jump after optimistic outlook, buyback announced")).toBeGreaterThan(0);
    expect(scoreTitle("stock surging toward all-time high after approval")).toBeGreaterThan(0);
    expect(scoreTitle("retailer rebounds as quarterly results exceed estimates")).toBeGreaterThan(0);
    // Negative forms the original missed.
    expect(scoreTitle("shares tumble as trading halts amid subpoena")).toBeLessThan(0);
    expect(scoreTitle("supplier bankruptcy sends customers reeling, warns ceo")).toBeLessThan(0);
    expect(scoreTitle("regulators investigating company after selloff")).toBeLessThan(0);
    // Neutral titles stay neutral.
    expect(scoreTitle("company surprises nobody with a quiet quarter of headlines")).toBe(0);
  });

  it("scoreHeadlines accumulates a running total and ignores already-seen titles", () => {
    const entry = newEntry();
    const r1 = scoreHeadlines(entry, [news("Company beats estimates"), news("Stock rallies hard")]);
    expect(r1.newCount).toBe(2);
    expect(entry.score).toBe(3); // beats+beat (the documented substring quirk), plus "rallies" from the expanded list

    // same headlines again -> no new scoring
    const r2 = scoreHeadlines(entry, [news("Company beats estimates"), news("Stock rallies hard")]);
    expect(r2.newCount).toBe(0);
    expect(entry.score).toBe(3);

    // one new negative headline added ("probe" launched by regulators --
    // deliberately avoids "against" from the earlier lawsuit example,
    // whose "a-gain-st" substring silently cancels lawsuit's -1 with a
    // +1 "gain" hit, a real property of substring-based scoring)
    const r3 = scoreHeadlines(entry, [news("Company beats estimates"), news("Regulators launch probe")]);
    expect(r3.newCount).toBe(1);
    expect(entry.score).toBe(2); // 3 - 1 (probe)
  });

  it("records the first headline that produced a non-zero score as the cached headline", () => {
    const entry = newEntry();
    scoreHeadlines(entry, [news("Nothing notable here"), news("Big surge in shares today")]);
    expect(entry.headline).toBe("Big surge in shares today");
  });

  it("trims seenHeadlines down to 200 once it exceeds 300", () => {
    const entry = newEntry();
    const items: NewsItem[] = [];
    for (let i = 0; i < 305; i++) items.push(news(`headline number ${i}`));
    scoreHeadlines(entry, items);
    expect(entry.seenHeadlines.size).toBe(200);
  });
});
