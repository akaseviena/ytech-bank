// Named periods, defined ONCE. A context that gives an agent figures "for November" or "for the last
// 90 days" gets the dates from here, so the set of transfers a label covers is the same for every
// agent and on both surfaces, and the dates the model is told are the ones the sums used.
//
// The edges are London's (lib/clock.ts): a month, and a day, begins at London midnight, the zone the
// context says it used. A period is [start, end): a transfer at `start` is in, one at `end` is not.
//
// Erasable TypeScript only, so `node --test` can run lib/periods.test.mjs against this file.

import { addDays, dayStart, dayText, londonDate, monthLabel, monthStart } from "@/lib/clock";

export interface Period {
  /** "December 2026", "Last 90 days" */
  label: string;
  start: Date;
  /** exclusive */
  end: Date;
  /** the first and last day, in words ("1 December 2026"); the last is today while the period is running */
  from: string;
  to: string;
  /** still going on: today is inside it */
  running: boolean;
}

/** The last `count` London calendar months, this one (so far) first. */
export function monthPeriods(now: Date, count: number): Period[] {
  const out: Period[] = [];
  for (let back = 0; back < count; back++) {
    const start = monthStart(now, back);
    const end = monthStart(now, back - 1);
    out.push({
      label: monthLabel(now, back),
      start,
      end,
      from: dayText(start),
      to: back === 0 ? dayText(now) : dayText(new Date(end.getTime() - 1)),
      running: back === 0,
    });
  }
  return out;
}

/** The last `days` London calendar days, today included: from London midnight `days - 1` days ago. */
export function rollingPeriod(now: Date, days: number): Period {
  const today = londonDate(now);
  const first = addDays(today, -(days - 1));
  const start = dayStart(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1, Number(first.slice(8, 10)));
  const end = dayStart(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) + 1);
  return { label: `Last ${days} days`, start, end, from: dayText(start), to: dayText(now), running: true };
}

/** The rows that fall in the period. */
export function inPeriod<T extends { created_at: string }>(rows: readonly T[], period: Period): T[] {
  const from = period.start.getTime();
  const to = period.end.getTime();
  return rows.filter((r) => {
    const at = Date.parse(r.created_at);
    return at >= from && at < to;
  });
}
