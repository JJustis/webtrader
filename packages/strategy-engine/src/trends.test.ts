import { describe, it, expect } from "vitest";
import { classifyTrend, hadBigDip, confirmedUptrend, confirmedDowntrend, classifyFlatTrend } from "./trends.js";

describe("trends", () => {
  it("classifies a clear uptrend", () => {
    // Steady climb, both overall and second-half drift positive.
    const closes = [100, 102, 104, 106, 110, 115, 120, 130];
    expect(classifyTrend(closes)).toBe("up");
  });

  it("classifies a clear downtrend", () => {
    const closes = [130, 120, 115, 110, 106, 104, 102, 100];
    expect(classifyTrend(closes)).toBe("down");
  });

  it("classifies flat when overall change is small", () => {
    const closes = [100, 101, 99, 100, 101, 99, 100];
    expect(classifyTrend(closes)).toBe("flat");
  });

  it("detects a big dip off the running peak", () => {
    const closes = [100, 110, 120, 105, 100]; // peak 120 -> 105 is a 12.5% dip
    expect(hadBigDip(closes)).toBe(true);
  });

  it("no big dip for a clean sustained climb", () => {
    const closes = [100, 102, 104, 106, 108];
    expect(hadBigDip(closes)).toBe(false);
  });

  it("confirmedUptrend requires weekly+yearly up AND no big dip", () => {
    expect(confirmedUptrend("up", "up", false)).toBe(true);
    expect(confirmedUptrend("up", "up", true)).toBe(false);
    expect(confirmedUptrend("up", "down", false)).toBe(false);
    expect(confirmedUptrend("flat", "up", false)).toBe(false);
  });

  it("confirmedDowntrend only needs weekly == down (1yr not required)", () => {
    expect(confirmedDowntrend("down")).toBe(true);
    expect(confirmedDowntrend("up")).toBe(false);
    expect(confirmedDowntrend("flat")).toBe(false);
  });

  it("classifyFlatTrend returns null with fewer than 3 bars", () => {
    const bars = [
      { t: 0, o: 100, h: 101, l: 99, c: 100, v: 0 },
      { t: 1, o: 100, h: 101, l: 99, c: 100, v: 0 },
    ];
    expect(classifyFlatTrend(bars)).toBeNull();
  });

  it("classifyFlatTrend finds a recurring high only when flat", () => {
    const bars = [
      { t: 0, o: 100, h: 105, l: 99, c: 100, v: 0 },
      { t: 1, o: 100, h: 103, l: 99, c: 101, v: 0 },
      { t: 2, o: 101, h: 105, l: 99, c: 100, v: 0 }, // 105 recurs
      { t: 3, o: 100, h: 104, l: 99, c: 100.05, v: 0 },
      { t: 4, o: 100, h: 102, l: 99, c: 100.05, v: 0 }, // net ~0.05% -> flat
    ];
    const result = classifyFlatTrend(bars);
    expect(result).not.toBeNull();
    expect(result!.isFlat).toBe(true);
    expect(result!.recurringHigh).toBe(105);
  });

  it("classifyFlatTrend reports recurringHigh 0 when not flat", () => {
    const bars = [
      { t: 0, o: 100, h: 105, l: 99, c: 100, v: 0 },
      { t: 1, o: 100, h: 105, l: 99, c: 101, v: 0 },
      { t: 2, o: 101, h: 105, l: 99, c: 130, v: 0 }, // big net move -> not flat
    ];
    const result = classifyFlatTrend(bars);
    expect(result!.isFlat).toBe(false);
    expect(result!.recurringHigh).toBe(0);
  });
});
