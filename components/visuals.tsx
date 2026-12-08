/**
 * Small, decorative graphics. They use the same three colors everywhere:
 * gray for production changes, amber for the moment you pick, green for now.
 * All are hidden from assistive technology, since the text beside them says
 * the same thing.
 */

const TICK = "var(--ds-gray-400)";
const LINE = "var(--ds-gray-600)";
const AMBER = "var(--ds-amber-700)";
const GREEN = "var(--ds-green-700)";

/**
 * The idea of Wayback in one line: production changes along a time axis, a
 * cursor dropped on a past moment, and the deployment that was live then lit up.
 */
export function TimelineMotif() {
  const W = 672;
  const BASE = 34;
  // Illustrative positions, sparser in the past and busier near the present.
  const ticks = [22, 96, 148, 231, 262, 348, 402, 421, 478, 512, 548, 561, 597, 618, 640];
  const cursor = 300;
  const liveFrom = 262;
  const liveTo = 348;

  return (
    <svg
      viewBox={`0 0 ${W} 44`}
      className="h-auto w-full"
      fill="none"
      aria-hidden
      focusable="false"
    >
      <defs>
        {/* History fades out towards the past. */}
        <linearGradient id="wb-fade" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor={LINE} stopOpacity="0" />
          <stop offset="0.18" stopColor={LINE} stopOpacity="1" />
          <stop offset="1" stopColor={LINE} stopOpacity="1" />
        </linearGradient>
      </defs>

      <line x1="0" x2={W - 6} y1={BASE} y2={BASE} stroke="url(#wb-fade)" strokeWidth="1" />

      {ticks.map((x, i) => (
        <line
          key={x}
          x1={x}
          x2={x}
          y1={BASE - 7}
          y2={BASE}
          stroke={TICK}
          strokeWidth="1"
          opacity={i === 0 ? 0.35 : i === 1 ? 0.65 : 1}
        />
      ))}

      {/* The deployment that was live at the chosen moment. */}
      <line x1={liveFrom} x2={liveTo} y1={BASE} y2={BASE} stroke={AMBER} strokeWidth="2" />
      <line
        x1={cursor}
        x2={cursor}
        y1="9"
        y2={BASE - 2}
        stroke={AMBER}
        strokeWidth="1"
        strokeDasharray="2 3"
      />
      <circle cx={cursor} cy="6" r="3" fill={AMBER} />

      {/* Now. */}
      <circle cx={W - 4} cy={BASE} r="3" fill={GREEN} />
    </svg>
  );
}

/**
 * A project's production changes over the last 30 days, as ticks on a line.
 * `marks` are positions from 0 (30 days ago) to 1 (now).
 */
export function ChangeSparkline({ marks }: { marks: number[] }) {
  const W = 132;
  const H = 18;
  const BASE = H - 3;
  const usable = W - 8;

  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      className="shrink-0"
      fill="none"
      aria-hidden
      focusable="false"
    >
      <line x1="0" x2={usable} y1={BASE} y2={BASE} stroke={LINE} strokeWidth="1" />
      {marks.map((m, i) => {
        const x = Math.round(m * usable * 2) / 2;
        return <line key={i} x1={x} x2={x} y1={BASE - 8} y2={BASE} stroke={TICK} strokeWidth="1" />;
      })}
      <circle cx={W - 4} cy={BASE} r="2.5" fill={GREEN} />
    </svg>
  );
}

/** A small status light. */
export function StatusDot({ tone }: { tone: "green" | "amber" }) {
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone === "green" ? "bg-green-700" : "bg-amber-700"}`}
      aria-hidden
    />
  );
}

/** The `<when>` placeholder, in the color used for "the moment you pick". */
export function When() {
  return <span className="text-amber-700">&lt;when&gt;</span>;
}
