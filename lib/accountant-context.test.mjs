import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { fakeDb } from "./test-support/fake-db.mjs";
import { CONTEXT_AGENTS, CONTEXT_FIELDS, PERIODS_RULE, ACCOUNTANT_TRANSFERS_SHOWN } from "./context-fields.ts";

// What the accountant (and, for the table, the assistant) is told about money over time: income,
// expenses and net by calendar month and over the last 90 days, the newest 50 transfers one by one.
// The real builders, on both surfaces, over a person whose transfers sit on either side of the edges.

register("./test-support/alias-hooks.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "accountant-test-key";
const { buildAssistantContext, buildAgentContext } = await import("./mobile/financial-context.ts");
const { buildWebModelContext } = await import("./web-context.ts");
const { HISTORY_MAX_ROWS, HISTORY_PAGE } = await import("./ledger.ts");

const ids = {
  user: "11111111-1111-4111-8111-111111111111",
  main: "22222222-2222-4222-8222-222222222222",
  other: "33333333-3333-4333-8333-333333333333",
  otherUser: "55555555-5555-4555-8555-555555555555",
  bank: "44444444-4444-4444-8444-444444444444",
};
const NOW = new Date("2026-12-02T10:00:00Z");
const NOTE = "zxq-typed-note";
const NAME = "Zxqvortex";

let n = 0;
const transfer = (o) => ({ id: `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, "0")}`, status: "completed", rail: "internal", category: "other", description: NOTE, ...o });
const sent = (created_at, amount_minor, category = "food") => transfer({ from_account: ids.main, to_account: ids.other, amount_minor, category, created_at });
const received = (created_at, amount_minor, category = "other") => transfer({ from_account: ids.other, to_account: ids.main, amount_minor, category, created_at });

function seed(transfers) {
  return {
    account_balances: [{ account_id: ids.main, owner_id: ids.user, kind: "main", currency: "GBP", balance_minor: "123400" }],
    accounts: [
      { id: ids.main, owner_id: ids.user, kind: "main" },
      { id: ids.other, owner_id: ids.otherUser, kind: "main" },
    ],
    profiles: [{ id: ids.user, plan: "metal" }, { id: ids.otherUser, first_name: NAME, last_name: "Quill" }],
    cards: [],
    transfers,
    savings_goals: [],
  };
}

// December: one payment out. November: money in on the last evening, a payment out, more money in.
// October: money in. September: out. August: out. July: 30 minutes after London midnight in summer.
// June 30 at 22:30 UTC is still June in London: before the table begins, never read.
const BASE = () => [
  sent("2026-12-01T09:00:00Z", "1200"),
  received("2026-11-30T23:30:00Z", "10000"),
  sent("2026-11-15T12:00:00Z", "4000", "shopping"),
  received("2026-11-15T09:00:00Z", "25000", "business"),
  received("2026-10-10T09:00:00Z", "8000"),
  sent("2026-09-20T09:00:00Z", "1500", "transport"),
  sent("2026-08-01T09:00:00Z", "500"),
  received("2026-06-30T23:30:00Z", "700"),
  sent("2026-06-30T22:30:00Z", "99900"),
  // demo top-ups and the welcome bonus are on the promo rail and are in no figure
  transfer({ from_account: ids.bank, to_account: ids.main, amount_minor: "100000", rail: "promo", created_at: "2026-12-01T08:00:00Z" }),
];

async function build(agent, transfers = BASE()) {
  const db = fakeDb(seed(transfers));
  const app = agent === "assistant" ? await buildAssistantContext(ids.user, db, NOW) : await buildAgentContext(ids.user, agent, db, NOW);
  const web = await buildWebModelContext(fakeDb(seed(transfers)), ids.user, agent, NOW);
  return { app: app.system, web: web.system, queries: db.log };
}

const TABLE = /Money by calendar month, and over the last 90 days[\s\S]*?(?=\n\n|$)/;
const section = (text) => text.match(TABLE)?.[0];

test("the accountant is told each month's income, expenses and net, with the days each covers, on both surfaces", async () => {
  const { app, web } = await build("accountant");
  for (const text of [app, web]) {
    for (const line of [
      "  December 2026 (1 December 2026 to today, 2 December 2026, so far): income £0.00 (nothing received from people in this period) · expenses £12.00 · net -£12.00 · 1 transfer",
      "  November 2026 (1 November 2026 to 30 November 2026): income £350.00 · expenses £40.00 · net £310.00 · 3 transfers",
      "  October 2026 (1 October 2026 to 31 October 2026): income £80.00 · expenses £0.00 · net £80.00 · 1 transfer",
      "  September 2026 (1 September 2026 to 30 September 2026): income £0.00 (nothing received from people in this period) · expenses £15.00 · net -£15.00 · 1 transfer",
      "  August 2026 (1 August 2026 to 31 August 2026): income £0.00 (nothing received from people in this period) · expenses £5.00 · net -£5.00 · 1 transfer",
      "  July 2026 (1 July 2026 to 31 July 2026): income £7.00 · expenses £0.00 · net £7.00 · 1 transfer",
      "  Last 90 days (4 September 2026 to 2 December 2026, today included): income £430.00 · expenses £67.00 · net £363.00 · 6 transfers",
    ]) {
      assert.ok(text.includes(line), `missing: ${line}`);
    }
    assert.ok(text.includes("Read: every completed transfer from 1 July 2026 to today."));
  }
});

test("the table is the same text on both surfaces, and the rule for reading it is right under it, once", async () => {
  const { app, web } = await build("accountant");
  assert.ok(section(web), "the web has the table");
  assert.equal(section(app), section(web), "one formatter, one text");
  for (const text of [app, web]) {
    assert.equal(text.split(PERIODS_RULE).length - 1, 1);
    assert.ok(text.indexOf(PERIODS_RULE) > text.indexOf("Last 90 days"));
  }
});

// Found on live data, not by the tests above: every amount in them was under £1,000, where the app
// writes "£12.00" and the web does too. At £1,234.56 the app wrote "£1234.56" and the two tables differed.
test("amounts of a thousand pounds and more: the table and the list are still the very same text on both surfaces", async () => {
  const big = [received("2026-11-20T09:00:00Z", "123456"), sent("2026-11-21T09:00:00Z", "2000000", "travel"), received("2026-12-01T09:00:00Z", "99999999")];
  const { app, web } = await build("accountant", big);
  assert.ok(web.includes("November 2026 (1 November 2026 to 30 November 2026): income £1,234.56 · expenses £20,000.00 · net -£18,765.44 · 2 transfers"));
  assert.ok(web.includes("2026-12-01 · Received £999,999.99 · other"));
  assert.equal(section(app), section(web));
  const list = (t) => t.split("\n").filter((l) => /^ {2}\d{4}-\d{2}-\d{2} · (Sent|Received) /.test(l));
  assert.deepEqual(list(app), list(web));
  assert.equal(list(web).length, 3);
});

test("a bare zero is answered with the reason: the rule says top-ups and the bonus are not income, and the zero month says nothing came from people", async () => {
  const { web } = await build("accountant");
  assert.match(PERIODS_RULE, /the balance also includes demo top-ups and the welcome bonus, which are not income and are in none of these figures; never answer with a bare zero/);
  assert.match(PERIODS_RULE, /or the balance has grown by more than the net figure/);
  assert.ok(web.includes("December 2026 (1 December 2026 to today, 2 December 2026, so far): income £0.00 (nothing received from people in this period)"));
  // the £1,000.00 top-up of 1 December is in no figure
  assert.ok(!web.includes("£1,000.00") && !web.includes("£1000.00"));
});

test("the 50 newest transfers are listed one by one: date, direction, amount, category; no note, no name", async () => {
  const { app, web } = await build("accountant");
  for (const text of [app, web]) {
    assert.ok(text.includes("All 8 transfers since 1 July 2026, newest first — date, amount, direction and category; no names and no notes:"));
    const lines = text.split("\n").filter((l) => /^ {2}\d{4}-\d{2}-\d{2} · (Sent|Received) /.test(l));
    assert.deepEqual(lines, [
      "  2026-12-01 · Sent £12.00 · food",
      "  2026-11-30 · Received £100.00 · other",
      "  2026-11-15 · Sent £40.00 · shopping",
      "  2026-11-15 · Received £250.00 · business",
      "  2026-10-10 · Received £80.00 · other",
      "  2026-09-20 · Sent £15.00 · transport",
      "  2026-08-01 · Sent £5.00 · food",
      "  2026-07-01 · Received £7.00 · other",
    ]);
    assert.ok(!text.includes(NOTE) && !text.includes(NAME) && !text.includes("Quill"));
    assert.ok(!text.includes("£999.00"), "June is before the table");
  }
});

test("the note column is never read for the accountant, and no other column than the ledger's own", async () => {
  const { queries } = await build("accountant");
  for (const q of queries.filter((x) => x.table === "transfers")) {
    assert.ok(!/description/.test(q.columns), q.columns);
    assert.ok(!q.columns.includes("*"));
  }
  assert.ok(queries.every((q) => q.table !== "profiles" || q.columns === "plan"), "no profile is read for the accountant");
});

test("the app does not say the accountant sees no line items any more", async () => {
  const { app } = await build("accountant");
  assert.ok(app.startsWith("[Accountant context]"), app.split("\n")[0]);
  const { app: consultant } = await build("consultant");
  assert.ok(consultant.startsWith("[Consultant context — aggregates only, no transaction line items]"));
});

test("only the agents whose fields name them get the table and the list", async () => {
  for (const agent of CONTEXT_AGENTS) {
    const { app, web } = await build(agent);
    for (const text of [app, web]) {
      assert.equal(TABLE.test(text), CONTEXT_FIELDS[agent].includes("monthly_totals"), `${agent}: table`);
      assert.equal(/newest first — date, amount, direction and category; no names and no notes:/.test(text), CONTEXT_FIELDS[agent].includes("listed_transfers"), `${agent}: list`);
    }
  }
});

test("the assistant gets the table as well, so 'how much did I spend in November' has an answer; its own 20 lines stay", async () => {
  const { app, web } = await build("assistant");
  for (const text of [app, web]) {
    assert.ok(text.includes("November 2026 (1 November 2026 to 30 November 2026): income £350.00 · expenses £40.00"));
    assert.ok(!/All 8 transfers since/.test(text), "it is not given the accountant's list");
    assert.match(text, /newest first — date, amount, direction and category; notes typed by the people involved are not included/i);
  }
});

test("the month figure in the 'this month' block and the December row come from the same rows", async () => {
  const { web } = await build("accountant");
  assert.match(web, /By category: .*food: £12\.00/);
  assert.ok(web.includes("expenses £12.00 · net -£12.00 · 1 transfer"));
});

test("more than 50 transfers: the newest 50 are listed, and the context says how many there are", async () => {
  const many = Array.from({ length: 60 }, (_, i) => sent(new Date(Date.UTC(2026, 10, 10, 0, i)).toISOString(), "100"));
  const { app, web } = await build("accountant", many);
  for (const text of [app, web]) {
    assert.ok(text.includes(`The newest ${ACCOUNTANT_TRANSFERS_SHOWN} of the 60 transfers since 1 July 2026, newest first (older ones are not listed; their totals are in the table above)`));
    assert.equal(text.split("\n").filter((l) => /^ {2}\d{4}-\d{2}-\d{2} · Sent /.test(l)).length, 50);
    assert.ok(text.includes("November 2026 (1 November 2026 to 30 November 2026): income £0.00 (nothing received from people in this period) · expenses £60.00 · net -£60.00 · 60 transfers"));
  }
});

test("more than one page of transfers is read in full: 2,500 in the window add up", async () => {
  const many = Array.from({ length: 2500 }, (_, i) => sent(new Date(Date.UTC(2026, 10, 1, 0, 0) + i * 60_000).toISOString(), "100"));
  assert.ok(2500 > HISTORY_PAGE && 2500 < HISTORY_MAX_ROWS);
  const { web } = await build("accountant", many);
  assert.ok(web.includes("expenses £2,500.00 · net -£2,500.00 · 2500 transfers"), web.split("\n").find((l) => l.includes("November 2026 (")));
  assert.ok(web.includes("Read: every completed transfer from 1 July 2026 to today."));
});

test("more than the cap: it says it stopped reading, and the months it did not reach are marked incomplete", async () => {
  // 3,100 transfers in December and November, oldest in mid-November; the months before are not reached
  const many = Array.from({ length: HISTORY_MAX_ROWS + 100 }, (_, i) => sent(new Date(Date.UTC(2026, 10, 15, 0, 0) + i * 12 * 60_000).toISOString(), "100"));
  const { web } = await build("accountant", [...many, received("2026-09-10T09:00:00Z", "5000")]);
  assert.ok(web.includes(`Read: the newest ${HISTORY_MAX_ROWS} completed transfers only; older ones, back to 1 July 2026, were not read.`));
  assert.match(web, /October 2026 .*INCOMPLETE: older transfers were not read/);
  assert.match(web, /September 2026 .*INCOMPLETE/);
  assert.ok(web.includes(`The newest 50 of at least ${HISTORY_MAX_ROWS} transfers since 1 July 2026, newest first`));
});

test("an account with no transfers still gets a table of zeros that says so, not an empty block", async () => {
  const { web } = await build("accountant", []);
  assert.match(web, /December 2026 \(1 December 2026 to today, 2 December 2026, so far\): income £0\.00 \(nothing received from people in this period\) · expenses £0\.00 · net £0\.00 · 0 transfers/);
  assert.ok(web.includes("All 0 transfers since 1 July 2026, newest first"));
  assert.ok(web.includes("  None"));
});
