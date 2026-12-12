import { describe, it, expect } from "vitest";
import { parseRssItems } from "./rssParser.js";

const SAMPLE_RSS = `<?xml version="1.0"?>
<rss>
<channel>
<item>
<title><![CDATA[Company Beats Earnings Estimates]]></title>
<link>https://example.com/a</link>
<pubDate>Mon, 09 Dec 2024 10:00:00 GMT</pubDate>
<source url="https://example.com">Yahoo Finance</source>
</item>
<item>
<title><![CDATA[Stock Surges After Guidance Raise]]></title>
<link>https://example.com/b</link>
<pubDate>Mon, 09 Dec 2024 11:00:00 GMT</pubDate>
<source url="https://example.com">Reuters</source>
</item>
</channel>
</rss>`;

describe("parseRssItems", () => {
  it("extracts title/link/published/source from each item", () => {
    const items = parseRssItems(SAMPLE_RSS, 10);
    expect(items.length).toBe(2);
    expect(items[0].title).toBe("Company Beats Earnings Estimates");
    expect(items[0].link).toBe("https://example.com/a");
    expect(items[0].source).toBe("Yahoo Finance");
    expect(items[1].title).toBe("Stock Surges After Guidance Raise");
    expect(items[1].source).toBe("Reuters");
  });

  it("respects maxItems", () => {
    const items = parseRssItems(SAMPLE_RSS, 1);
    expect(items.length).toBe(1);
  });

  it("defaults source to Yahoo Finance when missing", () => {
    const noSource = `<item><title><![CDATA[Headline]]></title><link>x</link><pubDate>y</pubDate></item>`;
    const items = parseRssItems(noSource, 10);
    expect(items[0].source).toBe("Yahoo Finance");
  });

  it("returns empty array for malformed/empty input", () => {
    expect(parseRssItems("", 10)).toEqual([]);
    expect(parseRssItems("<rss><channel></channel></rss>", 10)).toEqual([]);
  });
});
