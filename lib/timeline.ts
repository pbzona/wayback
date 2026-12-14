/**
 * Time math for the timeline on a project page. Pure, so it is unit tested and
 * safe to run in the browser.
 */

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export type IntervalStatus = "live" | "retained" | "expiring" | "deleted";

/** One stretch of production history, in the shape the browser needs. */
export type TimelineInterval = {
  key: string;
  from: number;
  /** null while it is still live. */
  to: number | null;
  status: IntervalStatus;
  /**
   * How the start is known. webhook: Wayback was told as it happened. alias:
   * read from the deployment's own record. observed: noticed afterwards, so the
   * real start is at or before `from`.
   */
  source: "alias" | "webhook" | "observed";
  sha?: string;
  message?: string;
  author?: string;
  commitUrl?: string;
};

export const RANGES = [
  { id: "24h", label: "24h", span: DAY },
  { id: "7d", label: "7d", span: 7 * DAY },
  { id: "30d", label: "30d", span: 30 * DAY },
  { id: "90d", label: "90d", span: 90 * DAY },
  { id: "all", label: "All", span: null },
] as const;

export type RangeId = (typeof RANGES)[number]["id"];

/** When recorded history begins, or null if there is none. */
export function historyStart(intervals: TimelineInterval[]): number | null {
  return intervals.length > 0 ? intervals[0].from : null;
}

/** The presets worth offering: those shorter than the history, plus "All". */
export function availableRanges(intervals: TimelineInterval[], now: number): RangeId[] {
  const first = historyStart(intervals);
  const length = first === null ? 0 : now - first;
  return RANGES.filter((r) => r.span === null || r.span < length).map((r) => r.id);
}

/** The window a range shows. "All" runs from the first record to now. */
export function rangeBounds(
  id: RangeId,
  intervals: TimelineInterval[],
  now: number,
): { start: number; end: number } {
  const preset = RANGES.find((r) => r.id === id)!;
  if (preset.span !== null) return { start: now - preset.span, end: now };
  const first = historyStart(intervals) ?? now - DAY;
  // Never let the window collapse, for a project tracked moments ago.
  return { start: Math.min(first, now - HOUR), end: now };
}

/** The narrowest available range that still contains `t`. */
export function rangeContaining(
  t: number,
  intervals: TimelineInterval[],
  now: number,
): RangeId {
  for (const id of availableRanges(intervals, now)) {
    if (t >= rangeBounds(id, intervals, now).start) return id;
  }
  return "all";
}

/** Index of the interval that was live at `t`, or -1 before recorded history. */
export function intervalAt(intervals: TimelineInterval[], t: number): number {
  let index = -1;
  for (let i = 0; i < intervals.length; i++) {
    if (intervals[i].from <= t) index = i;
    else break;
  }
  return index;
}

/**
 * The moment of the previous production change before `t`. A pin sitting on a
 * change (it is rounded up to the second) steps to the one before it.
 */
export function changeBefore(intervals: TimelineInterval[], t: number): number | null {
  let found: number | null = null;
  for (const it of intervals) {
    if (toSecondAfter(it.from) < t) found = it.from;
    else break;
  }
  return found;
}

/** The moment of the next production change after `t`. */
export function changeAfter(intervals: TimelineInterval[], t: number): number | null {
  for (const it of intervals) {
    if (it.from > t) return it.from;
  }
  return null;
}

export function snapToMinute(t: number): number {
  return Math.floor(t / MINUTE) * MINUTE;
}

/**
 * Rounds up to a whole second. An address is second-precise, so a pin on a
 * change has to land at or after it to resolve to the new deployment.
 */
export function toSecondAfter(t: number): number {
  return Math.ceil(t / 1000) * 1000;
}

export type AxisTick = { t: number; label: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEPS = [HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];
// 1970-01-01 was a Thursday. Week steps are aligned to Mondays.
const MONDAY_OFFSET = 4 * DAY;

function dayLabel(t: number): string {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * Evenly spaced UTC tick marks for a window: hours within a day, days and weeks
 * within a few months, and months beyond that.
 */
export function axisTicks(start: number, end: number, maxTicks = 7): AxisTick[] {
  const span = end - start;
  const step = STEPS.find((s) => span / s <= maxTicks);

  if (step !== undefined) {
    const offset = step >= 7 * DAY ? MONDAY_OFFSET : 0;
    const ticks: AxisTick[] = [];
    for (let t = Math.ceil((start - offset) / step) * step + offset; t <= end; t += step) {
      const d = new Date(t);
      const midnight = d.getUTCHours() === 0;
      const label =
        step < DAY && !midnight ? `${String(d.getUTCHours()).padStart(2, "0")}:00` : dayLabel(t);
      ticks.push({ t, label });
    }
    return ticks;
  }

  // Months. Thin them out if the window covers more than `maxTicks` of them.
  const months: number[] = [];
  const cursor = new Date(start);
  cursor.setUTCDate(1);
  cursor.setUTCHours(0, 0, 0, 0);
  if (cursor.getTime() < start) cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  while (cursor.getTime() <= end) {
    months.push(cursor.getTime());
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  const every = Math.max(1, Math.ceil(months.length / maxTicks));
  return months
    .filter((_, i) => i % every === 0)
    .map((t, i) => {
      const d = new Date(t);
      // Name the year on the first tick and on each January.
      const withYear = i === 0 || d.getUTCMonth() === 0;
      return { t, label: withYear ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : MONTHS[d.getUTCMonth()] };
    });
}
