import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { fakeDb } from "./test-support/fake-db.mjs";

// A transfer notification becomes a phone push, or a recorded reason why not. The real route and the
// real logic, a stand-in database and a stand-in Expo.

register("./test-support/alias-hooks.mjs", import.meta.url);
register("./test-support/route-hooks.mjs", import.meta.url);

const { dispatchPush, EXPO_PUSH_URL } = await import("./push/dispatch.ts");
const route = await import("../app/api/push/dispatch/route.ts");

const N = "aaaaaaaa-0000-4000-8000-000000000001";
const ME = "11111111-1111-4111-8111-111111111111";
const ANNA = "22222222-2222-4222-8222-222222222222";
const AT = "2026-11-30T10:00:00.123456+00:00";

// seeded so that a leak would show: a note, a message, a full surname
const NOTE = "Zxq-note-typed-by-sender";
const MESSAGE = "Zxq-message-column";
const SURNAME = "Archerzxq";

function seed(over = {}) {
  return {
    notifications: [{ id: N, user_id: ME, type: "transfer", title: "Money received", message: MESSAGE, is_read: false, created_at: AT, amount_minor: 2500, currency: "GBP" }],
    accounts: [
      { id: "mine", owner_id: ME, kind: "main" },
      { id: "annas", owner_id: ANNA, kind: "main" },
      { id: "promo", owner_id: null, kind: "bank_promo" },
    ],
    transfers: [{ id: "t1", from_account: "annas", to_account: "mine", amount_minor: 2500, created_at: AT, description: NOTE }],
    profiles: [{ id: ANNA, first_name: "Anna", last_name: SURNAME }],
    push_tokens: [{ token: "ExponentPushToken[mine]", user_id: ME }, { token: "ExponentPushToken[annas]", user_id: ANNA }],
    push_log: [],
    ...over,
  };
}

function expo(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    const messages = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, messages, raw: init.body });
    if (answer instanceof Error) throw answer;
    if (typeof answer === "number") return new Response("no", { status: answer });
    return Response.json({ data: messages.map((m, i) => answer?.[i] ?? { status: "ok" }) });
  };
  return { fetch, calls };
}

async function run(over, answer, extra = {}) {
  const tables = seed(over);
  const db = fakeDb(tables, { keys: { push_log: "notification_id" } });
  const x = expo(answer);
  const result = await dispatchPush({ db, fetch: x.fetch, ...extra }, N);
  return { result, tables, db, calls: x.calls, log: tables.push_log[0] };
}

const note = (over) => ({ notifications: [{ ...seed().notifications[0], ...over }] });

test("a transfer from a person: the short name and the row's amount, to the recipient's phone only", async () => {
  const { result, calls, log } = await run();
  assert.equal(result.outcome, "sent");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, EXPO_PUSH_URL);
  assert.deepEqual(calls[0].messages, [
    { to: "ExponentPushToken[mine]", title: "Money received", body: "Anna A. sent you £25.00", sound: "default", data: { type: "transfer", notificationId: N } },
  ]);
  assert.deepEqual([log.outcome, log.name_match, log.detail], ["sent", "one", null]);
});

test("the sender's note, the row's message and the full surname never leave, and message is not even read", async () => {
  const { calls, db } = await run();
  for (const secret of [NOTE, MESSAGE, SURNAME]) assert.ok(!calls[0].raw.includes(secret), secret);
  for (const q of db.log.filter((q) => q.table === "notifications" || q.table === "transfers")) {
    assert.ok(!/message|description|\*/.test(q.columns), q.columns);
  }
});

test("no matching transfer, or several: the push still goes, without the name, and it is counted", async () => {
  const t = seed().transfers[0];
  for (const [transfers, expected] of [[[], "none"], [[t, { ...t, id: "t2" }], "several"], [[{ ...t, created_at: "2026-11-30T10:00:00.123457+00:00" }], "none"]]) {
    const { calls, log } = await run({ transfers });
    assert.equal(calls[0].messages[0].body, "You received £25.00");
    assert.deepEqual([log.outcome, log.name_match], ["sent", expected]);
  }
});

test("a failed name lookup does not lose the push", async () => {
  const tables = seed();
  const db = fakeDb(tables, { keys: { push_log: "notification_id" } });
  const broken = { ...db, from: (t) => { if (t === "transfers") throw new Error("down"); return db.from(t); } };
  const x = expo();
  await dispatchPush({ db: broken, fetch: x.fetch }, N);
  assert.equal(x.calls[0].messages[0].body, "You received £25.00");
  assert.deepEqual([tables.push_log[0].outcome, tables.push_log[0].name_match], ["sent", "error"]);
});

test("a name too long, or with a line break, is left off; a sender who is gone has none", async () => {
  for (const profiles of [[{ id: ANNA, first_name: "x".repeat(60), last_name: "Y" }], [{ id: ANNA, first_name: "Your account\nis locked", last_name: "" }], []]) {
    const { calls } = await run({ profiles });
    assert.equal(calls[0].messages[0].body, "You received £25.00");
  }
});

// a first version of the name check swallowed ordinary letters and "Anna" did not show it
test("ordinary names are shown, whatever letters they are made of", async () => {
  for (const [first, last, shown] of [["Colin", "Parker", "Colin P."], ["Zoe {pc}", "Lund", "Zoe {pc} L."], ["Мария", "Петрова", "Мария П."], ["José", "", "José"], ["Anne-Marie", "O'Neil", "Anne-Marie O."]]) {
    const { calls } = await run({ profiles: [{ id: ANNA, first_name: first, last_name: last }] });
    assert.equal(calls[0].messages[0].body, `${shown} sent you £25.00`);
  }
});

test("money from a system account (welcome bonus, top-up) is not a push", async () => {
  const { result, calls, log } = await run({ transfers: [{ ...seed().transfers[0], from_account: "promo" }] });
  assert.equal(result.outcome, "not_a_person");
  assert.equal(calls.length, 0);
  assert.equal(log.outcome, "not_a_person");
});

test("the sender's own row, an unknown title, a system notification and a missing amount: nothing sent, each recorded", async () => {
  for (const [over, outcome] of [
    [{ title: "Money sent" }, "sender_row"],
    [{ title: "Payment received" }, "unknown_title"],
    [{ type: "promo" }, "not_a_transfer"],
    [{ amount_minor: null }, "no_amount"],
  ]) {
    const { calls, log } = await run(note(over));
    assert.equal(calls.length, 0, outcome);
    assert.equal(log.outcome, outcome);
  }
});

test("no registered phone: recorded as no_token", async () => {
  const { calls, log } = await run({ push_tokens: [] });
  assert.equal(calls.length, 0);
  assert.equal(log.outcome, "no_token");
});

test("the same row twice pushes once", async () => {
  const tables = seed();
  const db = fakeDb(tables, { keys: { push_log: "notification_id" } });
  const x = expo();
  await dispatchPush({ db, fetch: x.fetch }, N);
  assert.deepEqual(await dispatchPush({ db, fetch: x.fetch }, N), { kind: "duplicate" });
  assert.equal(x.calls.length, 1);
  assert.equal(tables.push_log.length, 1);
});

test("a dead token is removed; one live phone is enough to count as sent", async () => {
  const push_tokens = [{ token: "ExponentPushToken[old]", user_id: ME }, { token: "ExponentPushToken[new]", user_id: ME }];
  const dead = { status: "error", details: { error: "DeviceNotRegistered" } };
  const { result, tables } = await run({ push_tokens }, [dead]);
  assert.equal(result.outcome, "sent");
  assert.deepEqual(tables.push_tokens.map((t) => t.token), ["ExponentPushToken[new]"]);
  assert.equal(tables.push_log[0].detail, "DeviceNotRegistered");
});

test("Expo refusing, failing or not answering is recorded, never as sent", async () => {
  const refused = await run({}, [{ status: "error", details: { error: "MessageRateExceeded" } }]);
  assert.deepEqual([refused.log.outcome, refused.log.detail], ["expo_rejected", "MessageRateExceeded"]);
  assert.equal(refused.tables.push_tokens.length, 2, "only DeviceNotRegistered removes a token");
  assert.equal((await run({}, 503)).log.outcome, "expo_unreachable");
  assert.equal((await run({}, new Error("timeout"))).log.outcome, "expo_unreachable");
});

test("the Expo access token is sent when set, and not otherwise", async () => {
  assert.equal((await run()).calls[0].headers.authorization, undefined);
  assert.equal((await run({}, undefined, { expoAccessToken: "abc" })).calls[0].headers.authorization, "Bearer abc");
});

// ── the route ───────────────────────────────────────────────────────────────

const call = async (authorization, body) => {
  const res = await route.POST(new Request("http://localhost/api/push/dispatch", {
    method: "POST", headers: authorization ? { authorization } : {}, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
};

test("the route takes only the secret; without it nothing is read", async () => {
  const db = fakeDb(seed({ push_tokens: [] }), { keys: { push_log: "notification_id" } });
  globalThis.__routeTest = { db, user: null };
  const quiet = { error: console.error, log: console.log };
  console.error = console.log = () => {};
  try {
    delete process.env.PUSH_DISPATCH_SECRET;
    assert.equal((await call("Bearer ", { notificationId: N })).status, 503, "unset secret accepts nothing");
    process.env.PUSH_DISPATCH_SECRET = "s3cret-for-the-test";
    for (const bad of [undefined, "Bearer wrong", "s3cret-for-the-test", "Bearer s3cret-for-the-test-and-more"]) {
      assert.equal((await call(bad, { notificationId: N })).status, 401, String(bad));
    }
    assert.equal(db.log.length, 0);
    const good = "Bearer s3cret-for-the-test";
    assert.equal((await call(good, { notificationId: "nope" })).status, 400);
    assert.equal((await call(good, { notificationId: "aaaaaaaa-0000-4000-8000-0000000000ff" })).status, 404);
    assert.deepEqual(await call(good, { notificationId: N }), { status: 200, body: { outcome: "no_token" } });
    assert.deepEqual(await call(good, { notificationId: N }), { status: 200, body: { outcome: "duplicate" } });
  } finally {
    Object.assign(console, quiet);
    delete process.env.PUSH_DISPATCH_SECRET;
  }
});

// ── the migrations say the same things as the code ──────────────────────────

const sql = (name) => readFileSync(new URL(`../supabase/${name}`, import.meta.url), "utf8");

test("040 calls this route with this secret, and stops itself if post_transfer is not security definer", () => {
  const s = sql("040_push_dispatch.sql");
  assert.match(s, /url := 'https:\/\/app\.ytechfinance\.com\/api\/push\/dispatch'/);
  assert.match(s, /s\.name = 'push_dispatch_secret'/);
  assert.match(s, /'Authorization', 'Bearer ' \|\| v_secret/);
  assert.match(s, /jsonb_build_object\('notificationId', new\.id\)/);
  assert.match(s, /when \(new\.type = 'transfer' and current_user not in \('anon', 'authenticated'\)\)/);
  assert.match(s, /not p\.prosecdef\) then\s+raise exception/);
  assert.ok(s.indexOf("raise exception") < s.indexOf("create trigger"), "checked before the trigger is made");
  assert.match(s, /exception when others then/, "nothing in the trigger may fail the transfer");
});

test("no quoted string in 039, 040 or the report holds the word the browser SQL editor breaks on", () => {
  for (const name of ["039_push_tokens.sql", "040_push_dispatch.sql", "push-report.sql"]) {
    const code = sql(name).split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
    for (const quoted of code.match(/'[^'\n]*'/g) ?? []) assert.ok(!/\binto\b/i.test(quoted), `${name}: ${quoted}`);
  }
});
