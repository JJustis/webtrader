import { NewsItem } from "@cpptrader/shared";

// Faithful port of MarketData.cpp's hand-rolled, forgiving RSS <item>
// scanner (title/link/pubDate/source via substring search, no XML
// library -- matches the original's design choice exactly).

function between(s: string, open: string, close: string, from: number): string {
  const a = s.indexOf(open, from);
  if (a === -1) return "";
  const start = a + open.length;
  const b = s.indexOf(close, start);
  if (b === -1) return "";
  return s.substring(start, b);
}

function stripCdata(s: string): string {
  const open = "<![CDATA[";
  const close = "]]>";
  const a = s.indexOf(open);
  if (a !== -1) {
    const b = s.indexOf(close, a);
    if (b !== -1) return s.substring(a + open.length, b);
  }
  return s;
}

export function parseRssItems(body: string, maxItems: number): NewsItem[] {
  const items: NewsItem[] = [];
  let pos = 0;
  while (items.length < maxItems) {
    const itemStart = body.indexOf("<item>", pos);
    if (itemStart === -1) break;
    const itemEnd = body.indexOf("</item>", itemStart);
    if (itemEnd === -1) break;
    const chunk = body.substring(itemStart, itemEnd);
    pos = itemEnd + 7;

    const title = stripCdata(between(chunk, "<title>", "</title>", 0));
    const link = stripCdata(between(chunk, "<link>", "</link>", 0));
    const published = stripCdata(between(chunk, "<pubDate>", "</pubDate>", 0));
    let source = stripCdata(between(chunk, "<source", "</source>", 0));
    // <source> tag has attributes before '>', trim up to first '>'
    const gt = source.indexOf(">");
    if (gt !== -1) source = source.substring(gt + 1);
    if (source === "") source = "Yahoo Finance";

    if (title !== "") {
      items.push({ title, link, published, source });
    }
  }
  return items;
}
