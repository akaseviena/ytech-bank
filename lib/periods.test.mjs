import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Named periods: which instants a label covers. The edges are London's, and the days where London and
// UTC disagree (British Summer Time, the clock changes, the minutes around midnight) are where it
// would be wrong, so those are the days tested.

register("./test-support/alias-hooks.mjs", import.meta.url);
const { monthPeriods, rollingPeriod, inPeriod } = await import("./periods.ts");
const { addDays, dayStart, dayText, monthStart } = await import("./clock.ts");

const at = (iso) => new Date(iso);
const iso = (d) => d.toISOString();

test("six months back from 2 December: this one so far, then five whole months, each with its dates in words", () => {
  const p = monthPeriods(at("2026-12-02T10:00:00Z"), 6);
  assert.deepEqual(p.map((x) => x.label), ["December 2026", "November 2026", "October 2026", "September 2026", "August 2026", "July 2026"]);
  assert.deepEqual([p[0].from, p[0].to, p[0].running], ["1 December 2026", "2 December 2026", true]);
  assert.deepEqual([p[1].from, p[1].to, p[1].running], ["1 November 2026", "30 November 2026", false]);
  assert.deepEqual([p[2].from, p[2].to], ["1 October 2026", "31 October 2026"]);
  assert.deepEqual([p[5].from, p[5].to], ["1 July 2026", "31 July 2026"]);
});

test("the year turns over: from February 2027 the months run back through December 2026 to September 2026", () => {
  const p = monthPeriods(at("2027-02-10T10:00:00Z"), 6);
  assert.deepEqual(p.map((x) => x.label), ["February 2027", "January 2027", "December 2026", "November 2026", "October 2026", "September 2026"]);
  assert.equal(p[1].to, "31 January 2027");
  assert.equal(p[3].to, "30 November 2026");
  assert.equal(p[0].start.toISOString(), "2027-02-01T00:00:00.000Z");
});

test("February in a leap year and in an ordinary one ends on the 29th and the 28th", () => {
  assert.equal(monthPeriods(at("2028-03-10T10:00:00Z"), 2)[1].to, "29 February 2028");
  assert.equal(monthPeriods(at("2027-03-10T10:00:00Z"), 2)[1].to, "28 February 2027");
});

test("a month begins at London's midnight: a payment 30 minutes into 1 July in summer is July's, 30 minutes before is June's", () => {
  const [july, june] = monthPeriods(at("2026-07-15T10:00:00Z"), 2);
  assert.equal(iso(july.start), "2026-06-30T23:00:00.000Z");
  const rows = [{ id: "after", created_at: "2026-06-30T23:30:00Z" }, { id: "before", created_at: "2026-06-30T22:30:00Z" }];
  assert.deepEqual(inPeriod(rows, july).map((r) => r.id), ["after"]);
  assert.deepEqual(inPeriod(rows, june).map((r) => r.id), ["before"]);
});

test("in winter London and UTC agree; the month before the clocks went back ends an hour late in UTC terms", () => {
  const [november, october] = monthPeriods(at("2026-11-15T10:00:00Z"), 2);
  assert.equal(iso(november.start), "2026-11-01T00:00:00.000Z");
  assert.equal(iso(october.start), "2026-09-30T23:00:00.000Z"); // 1 October at 00:00 is still summer time
  const rows = [
    { id: "late-october", created_at: "2026-10-31T23:30:00Z" }, // 23:30 on 31 October, winter time
    { id: "first-of-november", created_at: "2026-11-01T00:00:00Z" },
    { id: "last-of-september", created_at: "2026-09-30T22:59:59Z" },
    { id: "first-of-october", created_at: "2026-09-30T23:00:00Z" },
  ];
  assert.deepEqual(inPeriod(rows, october).map((r) => r.id), ["late-october", "first-of-october"]);
  assert.deepEqual(inPeriod(rows, november).map((r) => r.id), ["first-of-november"]);
});

test("the month in which the clocks went forward ends at 23:00 UTC on its last day", () => {
  const [, march] = monthPeriods(at("2026-04-10T10:00:00Z"), 2);
  assert.equal(iso(march.start), "2026-03-01T00:00:00.000Z");
  assert.equal(iso(march.end), "2026-03-31T23:00:00.000Z");
  assert.equal(march.to, "31 March 2026");
});

test("every instant belongs to exactly one month of the six, including the ones on the edges", () => {
  const now = at("2026-12-02T10:00:00Z");
  const months = monthPeriods(now, 6);
  const from = months[5].start.getTime();
  const to = months[0].end.getTime();
  const probes = [];
  for (let t = from - 3_600_000; t < to + 3_600_000; t += 37 * 60_000) probes.push(t);
  for (const m of months) probes.push(m.start.getTime() - 1, m.start.getTime(), m.end.getTime() - 1, m.end.getTime());
  for (const t of probes) {
    const hits = months.filter((m) => t >= m.start.getTime() && t < m.end.getTime()).length;
    assert.equal(hits, t >= from && t < to ? 1 : 0, new Date(t).toISOString());
  }
});

test("the last 90 days are 90 calendar days with today in them: from 4 September to 2 December", () => {
  const p = rollingPeriod(at("2026-12-02T10:00:00Z"), 90);
  assert.deepEqual([p.label, p.from, p.to], ["Last 90 days", "4 September 2026", "2 December 2026"]);
  assert.equal(iso(p.start), "2026-09-03T23:00:00.000Z"); // 4 September 00:00 London, summer time
  const days = Math.round((Date.UTC(2026, 11, 2) - Date.UTC(2026, 8, 4)) / 86_400_000) + 1;
  assert.equal(days, 90);
  const rows = [
    { id: "before", created_at: "2026-09-03T22:59:00Z" },
    { id: "first-minute", created_at: "2026-09-03T23:00:00Z" },
    { id: "end-of-today", created_at: "2026-12-02T23:59:00Z" },
    { id: "tomorrow", created_at: "2026-12-03T00:00:00Z" },
  ];
  assert.deepEqual(inPeriod(rows, p).map((r) => r.id), ["first-minute", "end-of-today"]);
});

test("in summer the 90 days begin on 17 April", () => {
  assert.equal(rollingPeriod(at("2026-07-15T10:00:00Z"), 90).from, "17 April 2026");
});

test("just after London midnight in summer it is already the next day, for the month and for the 90 days alike", () => {
  const now = at("2026-07-15T23:30:00Z"); // 00:30 on 16 July in London
  assert.equal(monthPeriods(now, 1)[0].to, "16 July 2026");
  assert.equal(rollingPeriod(now, 90).to, "16 July 2026");
  assert.equal(rollingPeriod(now, 90).from, "18 April 2026");
});

test("the calendar helpers", () => {
  assert.equal(addDays("2026-12-02", -89), "2026-09-04");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(dayText(at("2026-06-30T23:30:00Z")), "1 July 2026");
  assert.equal(iso(dayStart(2026, 6, 1)), "2026-06-30T23:00:00.000Z");
  assert.equal(iso(dayStart(2026, 11, 0)), "2026-11-30T00:00:00.000Z", "day 0 of December is 30 November");
  assert.equal(iso(monthStart(at("2026-12-02T10:00:00Z"), -1)), "2027-01-01T00:00:00.000Z");
});
