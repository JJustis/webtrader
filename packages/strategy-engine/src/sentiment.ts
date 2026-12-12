import { NewsItem } from "@cpptrader/shared";
import { SentimentCacheEntry } from "./engineState.js";

// Faithful port of autotrader_bot.cpp's anonymous-namespace keyword
// lists and scoreTitle()/scoreHeadlines(). Score = (#positive keyword
// hits) - (#negative keyword hits) per headline title (case-
// insensitive substring match), summed across all NEW (unseen)
// headlines for a symbol, running total persisted per-symbol.
const POS_WORDS = [
  "beat", "beats", "surge", "soar", "jump", "rally", "upgrade", "record",
  "growth", "strong", "profit", "win", "gain", "bullish", "outperform", "raises",
];
const NEG_WORDS = [
  "miss", "misses", "plunge", "slump", "fall", "falls", "downgrade", "lawsuit",
  "probe", "cut", "layoff", "weak", "loss", "bearish", "underperform", "fraud",
  "recall", "crash", "slash",
];

export function scoreTitle(titleLower: string): number {
  let s = 0;
  for (const w of POS_WORDS) if (titleLower.includes(w)) s++;
  for (const w of NEG_WORDS) if (titleLower.includes(w)) s--;
  return s;
}

export interface ScoreHeadlinesResult {
  newCount: number;
  delta: number;
  hitHeadline: string;
  score: number; // the running total AFTER this scoring pass
}

// Mutates `entry` in place (score, headline, seenHeadlines), same as
// the C++ version mutating sentiment_score_/sentiment_headline_/
// seen_headlines_ under its mutex. Trims seenHeadlines to the most
// recent 200 once it exceeds 300, same thresholds as the C++ version
// (note: C++'s std::set iteration order is sorted by string value, not
// insertion order, so its "trim" is not actually recency-based despite
// the comment's intent -- this port uses a JS Set, which DOES preserve
// insertion order, making the trim here a closer match to the
// apparent intent than the original's actual behavior).
export function scoreHeadlines(entry: SentimentCacheEntry, items: NewsItem[]): ScoreHeadlinesResult {
  let delta = 0;
  let hitHeadline = "";
  let newCount = 0;

  for (const item of items) {
    if (entry.seenHeadlines.has(item.title)) continue;
    entry.seenHeadlines.add(item.title);
    newCount++;
    const s = scoreTitle(item.title.toLowerCase());
    if (s !== 0 && hitHeadline === "") hitHeadline = item.title;
    delta += s;
  }

  if (entry.seenHeadlines.size > 300) {
    const all = Array.from(entry.seenHeadlines);
    const trimmed = all.slice(all.length - 200);
    entry.seenHeadlines = new Set(trimmed);
  }

  if (newCount === 0) {
    return { newCount: 0, delta: 0, hitHeadline: "", score: entry.score };
  }

  entry.score += delta;
  if (hitHeadline !== "") entry.headline = hitHeadline;

  return { newCount, delta, hitHeadline, score: entry.score };
}
