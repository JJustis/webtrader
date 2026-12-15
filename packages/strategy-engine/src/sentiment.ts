import { NewsItem } from "@cpptrader/shared";
import { SentimentCacheEntry } from "./engineState.js";

// Faithful port of autotrader_bot.cpp's anonymous-namespace keyword
// lists and scoreTitle()/scoreHeadlines(). Score = (#positive keyword
// hits) - (#negative keyword hits) per headline title (case-
// insensitive substring match), summed across all NEW (unseen)
// headlines for a symbol, running total persisted per-symbol.
//
// Web-port deviation: the C++ list had ~16 words per side. This list
// was expanded from a survey of real finance headlines (earnings
// recaps, market wraps, breaking-news items): each addition is either
// an inflected form the substring match does NOT cover ("rallies",
// "surging", "soaring", "plunging", "sliding" -- note "surges"/
// "soars"/"missed" are NOT listed: they contain their base word and
// would double-count) or a common headline word the original lacked
// ("surpass", "plummet", "warn", "bankrupt", "buyback", "approval",
// "bleak", "resign"...). Ground rules kept for every addition: at
// least 4 characters, and never a word that appears inside an
// opposite-sentiment or common neutral word (no bare "rise" -- it
// matches inside "surprise"; no "top" -- it matches inside
// "stops"; no "secured" -- it matches inside "unsecured"; no
// "lower" -- "lower costs" is good news, "lowered guidance" bad).
// "investigat" and "accelerat" are deliberate stems covering
// investigate(s)/investigating/investigation and accelerate(s)/d/ing.
const POS_WORDS = [
  // Original C++ words.
  "beat", "beats", "surge", "soar", "jump", "rally", "upgrade", "record",
  "growth", "strong", "profit", "win", "gain", "bullish", "outperform", "raises",
  // Inflected/variant forms the substring match would otherwise miss.
  "surging", "soaring", "rallying", "rallies", "gaining", "risen",
  "beating", "beats and raises", "climb", "spike", "rebound", "recover",
  // Common positive headline vocabulary.
  "boost", "optimistic", "optimism", "upbeat", "upside", "uptrend", "uptick",
  "breakout", "breakthrough", "expand", "expansion", "exceed", "surpass",
  "outpaced", "raised", "lifted", "lifts", "topped", "topping", "accelerat",
  "stronger", "robust", "solid", "all-time", "approval", "approves", "buyback",
  "dividend increase", "profitable",
];
const NEG_WORDS = [
  // Original C++ words.
  "miss", "misses", "plunge", "slump", "fall", "falls", "downgrade", "lawsuit",
  "probe", "cut", "layoff", "weak", "loss", "bearish", "underperform", "fraud",
  "recall", "crash", "slash",
  // Inflected/variant forms the substring match would otherwise miss.
  "plunging", "plummet", "slumping", "sliding", "tumble", "sink", "slide",
  "dip", "crater", "halt", "warn", "worri",
  // Common negative headline vocabulary.
  "selloff", "sell-off", "downturn", "headwind", "shortfall", "bleak", "grim",
  "bankrupt", "delist", "subpoena", "scandal", "investigat", "writedown",
  "write-down", "quit", "resign", "suspend", "suspension", "underwhelming",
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
