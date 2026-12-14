"use client";

import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { duration, utcMinute, utcShort } from "@/lib/format";
import {
  RANGES,
  availableRanges,
  axisTicks,
  changeAfter,
  changeBefore,
  historyStart,
  intervalAt,
  rangeBounds,
  rangeContaining,
  snapToMinute,
  toSecondAfter,
  type IntervalStatus,
  type RangeId,
  type TimelineInterval,
} from "@/lib/timeline";
import { labelForMoment } from "@/lib/when";

type Props = {
  intervals: TimelineInterval[];
  /** Everything after the "when" label, `wayback.gonzo.phil.bingo`. */
  /** Everything after the "when" label of an address: `--gonzo.wayback.example`. */
  tail: string;
  /** The server's clock when the page was rendered. The right edge of the timeline. */
  now: number;
};

const QUICK = [
  { label: "1 hour ago", when: "1h-ago" },
  { label: "Yesterday", when: "1d-ago" },
  { label: "1 week ago", when: "1w-ago" },
  { label: "1 month ago", when: "30d-ago" },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** `YYYY-MM-DDTHH:MM` in the browser's time zone, the format datetime-local uses. */
function toLocalInput(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function localTime(t: number): string {
  return new Date(t).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const GREEN = "var(--ds-green-700)";
const AMBER = "var(--ds-amber-700)";

/** How a block is drawn. Boundaries are the signal, so fills stay quiet. */
function blockStyle(status: IntervalStatus, odd: boolean, active: boolean): CSSProperties {
  if (status === "live") {
    return {
      background: `color-mix(in srgb, ${GREEN} ${active ? 34 : 22}%, transparent)`,
      borderLeftColor: GREEN,
    };
  }
  if (status === "deleted") {
    return {
      background:
        "repeating-linear-gradient(135deg, transparent 0 5px, var(--ds-gray-300) 5px 6px)",
      borderLeftColor: "var(--ds-gray-600)",
      opacity: active ? 1 : 0.7,
    };
  }
  if (status === "expiring") {
    return {
      background: `color-mix(in srgb, ${AMBER} ${active ? 22 : 12}%, transparent)`,
      borderLeftColor: AMBER,
    };
  }
  return {
    background: active
      ? "color-mix(in srgb, var(--ds-gray-600) 80%, var(--ds-background-200))"
      : odd
        ? "var(--ds-gray-300)"
        : "var(--ds-gray-200)",
    borderLeftColor: "var(--ds-gray-500)",
  };
}

/** How each kind of start time is known, in a word, with the detail on hover. */
const PROVENANCE: Record<TimelineInterval["source"], { label: string; detail: string }> = {
  webhook: {
    label: "recorded live",
    detail: "Vercel told Wayback about this change as it happened.",
  },
  alias: {
    label: "backfilled",
    detail:
      "Read from the deployment's own record of when it went live. A rollback from before Wayback was tracking this project would not show.",
  },
  observed: {
    label: "start approximate",
    detail: "Wayback noticed this change after it happened, so it began at or before this time.",
  },
};

function statusLine(it: TimelineInterval, now: number): string {
  const length = duration((it.to ?? now) - it.from);
  if (it.status === "live") return `Live now · since ${utcShort(it.from)} UTC (${length})`;
  const range = `${utcShort(it.from)} → ${utcShort(it.to ?? now)} UTC`;
  if (it.status === "deleted")
    return `Deleted · was live for ${length} · ${range} · opens a record, not the page`;
  if (it.status === "expiring") return `Expiring soon · live for ${length} · ${range}`;
  return `Live for ${length} · ${range}`;
}

/**
 * The timeline is the control: hover to preview what production was serving at
 * any instant, click or drag to pin a moment, then open it. The date input,
 * path and address below stay in step with the pin.
 */
export function Timeline({ intervals, tail, now }: Props) {
  const ranges = useMemo(() => availableRanges(intervals, now), [intervals, now]);
  const [rangeId, setRangeId] = useState<RangeId>(ranges.includes("30d") ? "30d" : "all");
  const [pinned, setPinned] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [path, setPath] = useState("/");
  const [copied, setCopied] = useState(false);
  const lane = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const { start, end } = rangeBounds(rangeId, intervals, now);
  const span = end - start;
  const percent = (t: number) => clamp((t - start) / span, 0, 1) * 100;
  const ticks = useMemo(() => axisTicks(start, end), [start, end]);

  const first = historyStart(intervals);
  const active = hover ?? pinned;
  const activeIndex = active === null ? -1 : intervalAt(intervals, active);
  const activeInterval = activeIndex >= 0 ? intervals[activeIndex] : null;

  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const address = pinned === null ? null : `https://${labelForMoment(pinned)}${tail}${cleanPath}`;

  /** Pins a moment, widening the range if it falls outside the current window. */
  function pin(t: number) {
    const bounded = Math.min(t, now);
    setPinned(bounded);
    setCopied(false);
    if (bounded < start) setRangeId(rangeContaining(bounded, intervals, now));
  }

  function timeAt(clientX: number): number {
    const rect = lane.current!.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    return Math.min(snapToMinute(start + ratio * span), now);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    pin(timeAt(event.clientX));
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const t = timeAt(event.clientX);
    if (dragging.current) pin(t);
    // Touch has no hover: a finger on the timeline is already pinning.
    if (event.pointerType === "mouse") setHover(t);
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    dragging.current = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  const stepFrom = pinned ?? now;
  const previousChange = changeBefore(intervals, stepFrom);
  const nextChange = changeAfter(intervals, stepFrom);

  function open() {
    if (address) window.open(address, "_blank", "noopener");
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const nudge = Math.max(60_000, snapToMinute(span / 100));
    const from = pinned ?? now;
    let handled = true;
    if (event.key === "ArrowLeft") pin(snapToMinute(from - nudge));
    else if (event.key === "ArrowRight") pin(snapToMinute(from + nudge));
    else if (event.key === "PageUp" || event.key === "[") {
      if (previousChange !== null) pin(toSecondAfter(previousChange));
    } else if (event.key === "PageDown" || event.key === "]") {
      if (nextChange !== null) pin(toSecondAfter(nextChange));
    } else if (event.key === "Home") pin(toSecondAfter(Math.max(start, first ?? start)));
    else if (event.key === "End") pin(now);
    else if (event.key === "Enter") open();
    else handled = false;
    if (handled) event.preventDefault();
  }

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const input =
    "h-10 rounded-md border border-gray-300 bg-background-100 px-3 text-gray-1000 outline-none focus:border-gray-500";
  const smallButton =
    "text-label-13 inline-flex h-8 items-center rounded-md border border-gray-300 px-2.5 text-gray-1000 transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="text-heading-20 whitespace-nowrap">Go to a moment</h2>
          {ranges.length > 1 && (
            <div
              className="flex shrink-0 overflow-hidden rounded-md border border-gray-300"
              role="group"
              aria-label="Time range"
            >
              {RANGES.filter((r) => ranges.includes(r.id)).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={rangeId === r.id}
                  onClick={() => setRangeId(r.id)}
                  className={`text-label-13 h-8 border-l border-gray-300 px-3 transition-colors first:border-l-0 ${
                    rangeId === r.id
                      ? "bg-gray-300 text-gray-1000"
                      : "text-gray-900 hover:bg-gray-100 hover:text-gray-1000"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="text-copy-16 text-gray-900">
          Hover to see what production was serving. Click or drag to pick a moment.
        </p>
      </div>

      {/* Timeline. The top padding leaves room for the time bubble. */}
      <div className="flex flex-col gap-2 pt-7">
        <div
          ref={lane}
          role="slider"
          tabIndex={0}
          aria-label="Moment in production history"
          aria-valuemin={start}
          aria-valuemax={end}
          aria-valuenow={pinned ?? end}
          aria-valuetext={pinned === null ? "No moment picked" : utcMinute(pinned)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => setHover(null)}
          onKeyDown={onKeyDown}
          className="relative h-16 cursor-crosshair touch-none rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-gray-500"
        >
          <div className="absolute inset-0 overflow-hidden rounded-md border border-gray-300 bg-background-200">
            {intervals.map((it, i) => {
              const left = percent(it.from);
              const width = percent(it.to ?? now) - left;
              const isActive = i === activeIndex;
              return (
                <div
                  key={`${it.key}-${it.from}`}
                  className="@container absolute inset-y-0 overflow-hidden border-l transition-[left,width] duration-300 ease-out"
                  style={{
                    left: `${left}%`,
                    width: `${width}%`,
                    minWidth: width > 0 ? 2 : 0,
                    // A dashed edge marks a start time that is only an upper bound.
                    borderLeftStyle: it.source === "observed" ? "dashed" : "solid",
                    ...blockStyle(it.status, i % 2 === 1, isActive),
                  }}
                >
                  {/* A label, only in blocks wide enough to hold one. */}
                  <div className="hidden h-full items-center gap-2 px-3 @[150px]:flex">
                    <span className="text-label-13-mono shrink-0 text-gray-1000">
                      {it.sha?.slice(0, 7) ?? it.key}
                    </span>
                    <span className="text-label-13 hidden truncate text-gray-900 @[260px]:block">
                      {it.message}
                    </span>
                  </div>
                  {isActive && <div className="absolute inset-x-0 bottom-0 h-0.5 bg-amber-700" />}
                </div>
              );
            })}

            {ticks.map((tick) => (
              <div
                key={tick.t}
                className="pointer-events-none absolute inset-y-0 w-px bg-white/[0.06]"
                style={{ left: `${percent(tick.t)}%` }}
              />
            ))}
          </div>

          {hover !== null && hover !== pinned && (
            <div
              className="pointer-events-none absolute inset-y-0 w-px bg-amber-700/60"
              style={{ left: `${percent(hover)}%` }}
            />
          )}
          {pinned !== null && pinned >= start && (
            <div
              className="pointer-events-none absolute -top-2 bottom-0 w-px bg-amber-700"
              style={{ left: `${percent(pinned)}%` }}
            >
              <span className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-amber-700" />
            </div>
          )}
          {active !== null && active >= start && (
            <div
              className="text-label-13-mono pointer-events-none absolute -top-8 -translate-x-1/2 rounded-md border border-gray-300 bg-background-100 px-2 py-0.5 whitespace-nowrap text-gray-1000"
              style={{
                left: `clamp(76px, ${percent(active)}%, calc(100% - 76px))`,
              }}
            >
              {utcShort(active)} UTC
            </div>
          )}
        </div>

        <div className="text-label-13-mono relative h-5 text-gray-900" aria-hidden>
          {ticks
            .filter((tick) => percent(tick.t) >= 4 && percent(tick.t) <= 90)
            .map((tick) => (
              <span
                key={tick.t}
                className="absolute -translate-x-1/2 whitespace-nowrap"
                style={{ left: `${percent(tick.t)}%` }}
              >
                {tick.label}
              </span>
            ))}
          <span className="absolute right-0 flex items-center gap-1.5">
            now
            <span className="h-2 w-2 rounded-full bg-green-700" />
          </span>
        </div>
      </div>

      {/*
        What was live at the previewed or pinned moment. Both rows have a fixed
        height from the `sm` breakpoint up, so the box is the same size whether
        it is empty, previewing or pinned, and nothing below it moves.
      */}
      <div className="flex flex-col gap-1.5 rounded-lg border border-gray-300 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sm:h-8 sm:flex-nowrap">
          {active === null ? (
            <p className="text-copy-16 text-gray-900">No moment picked</p>
          ) : (
            <p className="text-copy-16 flex min-w-0 flex-wrap items-center gap-x-2.5 sm:flex-nowrap">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-700" aria-hidden />
              <span className="shrink-0 text-gray-1000">{utcMinute(active)}</span>
              <span className="text-gray-900 sm:truncate">{localTime(active)} your time</span>
            </p>
          )}
          <div
            className="flex shrink-0 gap-2"
            role="group"
            aria-label="Step through production changes"
          >
            <button
              type="button"
              className={smallButton}
              disabled={previousChange === null}
              onClick={() => previousChange !== null && pin(toSecondAfter(previousChange))}
              title="Go to the previous production change"
            >
              ← Previous
            </button>
            <button
              type="button"
              className={smallButton}
              disabled={nextChange === null}
              onClick={() => nextChange !== null && pin(toSecondAfter(nextChange))}
              title="Go to the next production change"
            >
              Next →
            </button>
          </div>
        </div>

        {/* Room for the commit line (24px) and the status line (20px), in every state. */}
        <div className="flex min-h-[50px] flex-col gap-1.5 sm:h-[50px]">
          {active === null ? (
            <p className="text-copy-14 text-gray-900">
              Use the timeline, type a time below, or step through production changes.
            </p>
          ) : activeInterval ? (
            <>
              <p className="text-copy-16 flex min-w-0 items-baseline gap-2.5">
                {activeInterval.commitUrl ? (
                  <a
                    href={activeInterval.commitUrl}
                    target="_blank"
                    rel="noopener"
                    className="text-label-14-mono shrink-0 text-blue-600 no-underline hover:underline"
                  >
                    {activeInterval.sha?.slice(0, 7)}
                  </a>
                ) : (
                  <span className="text-label-14-mono shrink-0 text-gray-1000">
                    {activeInterval.sha?.slice(0, 7) ?? activeInterval.key}
                  </span>
                )}
                <span className="truncate text-gray-1000">
                  {activeInterval.message ?? "No commit message"}
                </span>
                {activeInterval.author && (
                  <span className="text-copy-14 shrink-0 text-gray-900">
                    {activeInterval.author}
                  </span>
                )}
              </p>
              <p className="text-copy-14 flex flex-wrap items-baseline justify-between gap-x-4 text-gray-900 sm:flex-nowrap">
                <span className="min-w-0 sm:truncate">{statusLine(activeInterval, now)}</span>
                <span
                  className="text-label-13 shrink-0 cursor-help text-gray-900"
                  title={PROVENANCE[activeInterval.source].detail}
                >
                  {PROVENANCE[activeInterval.source].label}
                </span>
              </p>
            </>
          ) : (
            <p className="text-copy-14 text-gray-900">
              Before recorded history
              {first !== null && <>, which starts {utcShort(first)} UTC</>}. Older deployments were
              already gone when this project was added.
            </p>
          )}
        </div>
      </div>

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          open();
        }}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1.5">
            <span className="text-label-13 text-gray-900">When (your local time)</span>
            <input
              type="datetime-local"
              step={60}
              value={pinned === null ? "" : toLocalInput(pinned)}
              onChange={(event) => {
                const t = new Date(event.target.value).getTime();
                if (Number.isNaN(t)) setPinned(null);
                else pin(t);
              }}
              className={`text-label-14 ${input}`}
            />
          </label>
          <label className="flex flex-1 flex-col gap-1.5">
            <span className="text-label-13 text-gray-900">Path</span>
            <input
              value={path}
              onChange={(event) => setPath(event.target.value)}
              spellCheck={false}
              autoComplete="off"
              className={`text-label-14-mono ${input}`}
            />
          </label>
          <button
            type="submit"
            disabled={!address}
            className="text-button-14 inline-flex h-10 items-center rounded-md bg-gray-1000 px-4 text-background-100 transition-colors hover:bg-gray-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Open that moment
          </button>
        </div>

        <div className="flex min-h-8 items-center gap-3">
          <p className="text-label-13-mono min-w-0 flex-1 break-all text-gray-900">
            {address ?? "Pick a moment to get its permanent address."}
          </p>
          {address && (
            <button type="button" className={smallButton} onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          )}
        </div>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label-13 pr-1 text-gray-900">Relative to now</span>
        {QUICK.map((q) => (
          <a
            key={q.when}
            href={`https://${q.when}${tail}${cleanPath}`}
            target="_blank"
            rel="noopener"
            className="text-label-14 rounded-md border border-gray-300 px-2.5 py-1.5 text-gray-1000 no-underline transition-colors hover:bg-gray-100"
          >
            {q.label}
          </a>
        ))}
      </div>
    </div>
  );
}
