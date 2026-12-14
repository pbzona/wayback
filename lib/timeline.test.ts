import { describe, expect, it } from "vitest";
import {
  availableRanges,
  axisTicks,
  changeAfter,
  changeBefore,
  intervalAt,
  rangeBounds,
  rangeContaining,
  snapToMinute,
  toSecondAfter,
  type TimelineInterval,
} from "./timeline";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

function interval(from: number, to: number | null, key: string): TimelineInterval {
  return { key, from, to, status: to === null ? "live" : "retained", source: "alias" };
}

// A: 40 days ago to 10 days ago. B: until 2 hours ago. C: live.
const A = NOW - 40 * DAY;
const B = NOW - 10 * DAY;
const C = NOW - 2 * HOUR;
const history = [interval(A, B, "a"), interval(B, C, "b"), interval(C, null, "c")];

describe("ranges", () => {
  it("offers only the presets shorter than the history, plus All", () => {
    expect(availableRanges(history, NOW)).toEqual(["24h", "7d", "30d", "all"]);
    expect(availableRanges([interval(NOW - 3 * HOUR, null, "x")], NOW)).toEqual(["all"]);
    expect(availableRanges([], NOW)).toEqual(["all"]);
  });

  it("bounds a preset to its span and All to the first record", () => {
    expect(rangeBounds("7d", history, NOW)).toEqual({ start: NOW - 7 * DAY, end: NOW });
    expect(rangeBounds("all", history, NOW)).toEqual({ start: A, end: NOW });
  });

  it("keeps the All window at least an hour wide", () => {
    const fresh = [interval(NOW - 60_000, null, "x")];
    expect(rangeBounds("all", fresh, NOW)).toEqual({ start: NOW - HOUR, end: NOW });
    expect(rangeBounds("all", [], NOW).start).toBeLessThan(NOW);
  });

  it("finds the narrowest range containing a time", () => {
    expect(rangeContaining(NOW - HOUR, history, NOW)).toBe("24h");
    expect(rangeContaining(NOW - 3 * DAY, history, NOW)).toBe("7d");
    expect(rangeContaining(NOW - 20 * DAY, history, NOW)).toBe("30d");
    expect(rangeContaining(NOW - 35 * DAY, history, NOW)).toBe("all");
    expect(rangeContaining(NOW - 400 * DAY, history, NOW)).toBe("all");
  });
});

describe("intervalAt", () => {
  it("returns the interval live at a time, treating a boundary as the new one", () => {
    expect(intervalAt(history, A + 1)).toBe(0);
    expect(intervalAt(history, B)).toBe(1);
    expect(intervalAt(history, B - 1)).toBe(0);
    expect(intervalAt(history, NOW)).toBe(2);
  });

  it("returns -1 before recorded history", () => {
    expect(intervalAt(history, A - 1)).toBe(-1);
    expect(intervalAt([], NOW)).toBe(-1);
  });
});

describe("stepping between changes", () => {
  it("finds the next change after a time", () => {
    expect(changeAfter(history, A - 1)).toBe(A);
    expect(changeAfter(history, A)).toBe(B);
    expect(changeAfter(history, B + 5)).toBe(C);
    expect(changeAfter(history, C)).toBeNull();
  });

  it("finds the previous change before a time", () => {
    expect(changeBefore(history, NOW)).toBe(C);
    expect(changeBefore(history, C + 5000)).toBe(C);
    expect(changeBefore(history, A)).toBeNull();
  });

  it("steps back past a change the pin is already sitting on", () => {
    // A change at 12:00:00.400 is pinned at 12:00:01. Stepping back must not return it again.
    const odd = B + 400;
    const list = [interval(A, odd, "a"), interval(odd, null, "b")];
    const pin = toSecondAfter(odd);
    expect(pin).toBe(B + 1000);
    expect(changeBefore(list, pin)).toBe(A);
    // And stepping forward from the earlier pin lands back on it.
    expect(changeAfter(list, toSecondAfter(A))).toBe(odd);
  });
});

describe("snapping", () => {
  it("rounds down to the minute and up to the second", () => {
    expect(snapToMinute(NOW + 59_999)).toBe(NOW);
    expect(toSecondAfter(NOW + 1)).toBe(NOW + 1000);
    expect(toSecondAfter(NOW)).toBe(NOW);
  });
});

describe("axisTicks", () => {
  const labels = (start: number, end: number) => axisTicks(start, end).map((t) => t.label);

  it("uses hours within a day, naming the date at midnight", () => {
    const ticks = axisTicks(NOW - DAY, NOW);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.length).toBeLessThanOrEqual(8);
    expect(labels(NOW - DAY, NOW)).toContain("Dec 8");
    expect(labels(NOW - DAY, NOW)).toContain("06:00");
    for (const tick of ticks) expect(tick.t % HOUR).toBe(0);
  });

  it("uses days for a week", () => {
    expect(labels(NOW - 7 * DAY, NOW)).toEqual(["Dec 2", "Dec 3", "Dec 4", "Dec 5", "Dec 6", "Dec 7", "Dec 8"]);
  });

  it("uses Mondays for a month", () => {
    const ticks = axisTicks(NOW - 30 * DAY, NOW);
    expect(ticks.map((t) => t.label)).toEqual(["Nov 9", "Nov 16", "Nov 23", "Nov 30", "Dec 7"]);
    for (const tick of ticks) expect(new Date(tick.t).getUTCDay()).toBe(1);
  });

  it("uses months for long windows, naming the year at the start and each January", () => {
    expect(labels(Date.UTC(2026, 7, 20), NOW)).toEqual(["Sep 2026", "Oct", "Nov", "Dec"]);
    const long = labels(Date.UTC(2025, 9, 10), Date.UTC(2026, 2, 5));
    expect(long).toEqual(["Nov 2025", "Dec", "Jan 2026", "Feb", "Mar"]);
  });

  it("thins months out so a multi-year window stays readable", () => {
    const ticks = axisTicks(Date.UTC(2024, 3, 1), NOW);
    expect(ticks.length).toBeLessThanOrEqual(7);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps every tick inside the window", () => {
    for (const span of [DAY, 7 * DAY, 30 * DAY, 90 * DAY, 900 * DAY]) {
      for (const tick of axisTicks(NOW - span, NOW)) {
        expect(tick.t).toBeGreaterThanOrEqual(NOW - span);
        expect(tick.t).toBeLessThanOrEqual(NOW);
      }
    }
  });
});
