// The month-by-month table and the accountant's list of transfers, as text for a model. One function
// for both builders (lib/web-context.ts, lib/mobile/financial-context.ts): the web and the app had two
// implementations of the figures-rule once, and the web's lacked a defence nobody noticed was missing.
// Here the only thing a builder supplies is how it writes money.
//
// What is printed is decided by lib/context-fields.ts (the fields monthly_totals and listed_transfers)
// and the periods by lib/periods.ts. Notes and names are not in the rows at all: the history is read
// without the note column, and the other side of a transfer is only an account id that is never printed.

import { totals, type ContextRows, type TransferRow } from "@/lib/ledger";
import { ledgerPence } from "@/lib/money";
import { dayText, londonDate } from "@/lib/clock";
import { inPeriod, monthPeriods, rollingPeriod, type Period } from "@/lib/periods";
import { MONTHS_SHOWN, PERIODS_RULE, ROLLING_DAYS } from "@/lib/context-fields";

type History = NonNullable<ContextRows["history"]>;
export type Money = (pence: number) => string;

const plural = (n: number) => `${n} ${n === 1 ? "transfer" : "transfers"}`;

function when(p: Period): string {
  if (p.label.startsWith("Last")) return `${p.from} to ${p.to}, today included`;
  return p.running ? `${p.from} to today, ${p.to}, so far` : `${p.from} to ${p.to}`;
}

/** Income, expenses and net for each of the last MONTHS_SHOWN calendar months and for the last ROLLING_DAYS days. */
export function monthlySection(history: History, accountId: string, now: Date, money: Money): string[] {
  const periods = [...monthPeriods(now, MONTHS_SHOWN), rollingPeriod(now, ROLLING_DAYS)];
  const readFrom = history.truncatedFrom === null ? null : Date.parse(history.truncatedFrom);
  const lines = periods.map((p) => {
    const t = totals(inPeriod(history.rows, p), accountId);
    const income = `income ${money(t.received)}${t.received === 0 ? " (nothing received from people in this period)" : ""}`;
    const cut = readFrom !== null && p.start.getTime() < readFrom ? " — INCOMPLETE: older transfers were not read" : "";
    return `  ${p.label} (${when(p)}): ${[income, `expenses ${money(t.sent)}`, `net ${money(t.received - t.sent)}`, plural(t.count)].join(" · ")}${cut}`;
  });
  const read =
    history.truncatedFrom === null
      ? `Read: every completed transfer from ${dayText(history.since)} to today.`
      : `Read: the newest ${history.rows.length} completed transfers only; older ones, back to ${dayText(history.since)}, were not read.`;
  return [
    `Money by calendar month, and over the last ${ROLLING_DAYS} days (completed transfers between people; the dates in each line are the days it covers):`,
    ...lines,
    read,
    PERIODS_RULE,
  ];
}

/** The newest `count` transfers one by one: date, direction, amount, category. No notes and no names. */
export function listedSection(history: History, accountId: string, count: number, money: Money): string[] {
  const shown = history.rows.slice(0, count);
  const lines = shown.map((t: TransferRow) => {
    const direction = t.from_account === accountId ? "Sent" : "Received";
    return `  ${londonDate(t.created_at)} · ${direction} ${money(ledgerPence(t.amount_minor))} · ${t.category}`;
  });
  const head =
    history.rows.length <= count
      ? `All ${history.rows.length} transfers since ${dayText(history.since)}, newest first`
      : `The newest ${count} of ${history.truncatedFrom === null ? "the " : "at least "}${history.rows.length} transfers since ${dayText(history.since)}, newest first (older ones are not listed; their totals are in the table above)`;
  return [`${head} — date, amount, direction and category; no names and no notes:`, ...(lines.length ? lines : ["  None"])];
}
