import type { SupabaseClient } from "@supabase/supabase-js";
import { ledgerPence, type Pence } from "@/lib/money";
import { isSubscription } from "@/lib/ledger-label";
import { DELETED_PERSON, isNameEcho, personLabel, personName } from "@/lib/person-name";
import { appWrittenNote } from "@/lib/transfer-note";
import { RECENT_TRANSFERS_SHOWN, MONTHS_SHOWN, type ContextField } from "@/lib/context-fields";
import { RUNWAY_WINDOW_DAYS } from "@/lib/runway";
import { monthStart as londonMonthStart } from "@/lib/clock";
import { CATEGORY_INFO, type LedgerItem, type LedgerLabel, type LedgerStatus, type TransactionCategory } from "@/types";

// Reads of the double-entry ledger for the web app.
//
// Two kinds of Supabase client are passed in, and the difference matters:
//   `db`    the signed-in person's own client. Row-level security limits it to
//           their account and their transfers, so every balance and history
//           read goes through this and cannot see anyone else's money.
//   `admin` service role. Used ONLY by resolveCounterparties, to turn the
//           other side's account id into a display name, and only for account
//           ids that already came back from a `db` read. Never for amounts.

/** Rails that move money without being something the person did. Shown in
 *  history with a label; excluded from sent/received totals, analytics and
 *  assistant context. They still count towards the balance. */
export const NON_FLOW_RAILS = ["promo", "migration"];

export const LABEL_TEXT: Record<LedgerLabel, string> = {
  welcome: "Welcome bonus",
  adjustment: "Balance adjustment",
  subscription: "Subscription",
};

export interface TransferRow {
  id: string;
  from_account: string;
  to_account: string;
  amount_minor: string | number; // bigint: PostgREST sends a string
  description: string | null;
  category: string;
  rail: string;
  status: LedgerStatus;
  created_at: string;
}

export interface MyAccount {
  accountId: string;
  balanceMinor: Pence;
  currency: string;
  /** public account reference, e.g. "GB62 YTEC 44758604" (accounts.iban_display) */
  ibanDisplay: string | null;
}

const TRANSFER_COLUMNS = "id,from_account,to_account,amount_minor,description,category,rail,status,created_at";
// the same without the free-text note, for readers that only add numbers up
const TRANSFER_COLUMNS_NO_NOTE = "id,from_account,to_account,amount_minor,category,rail,status,created_at";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The person's main account and its balance (account_balances is a view over the ledger). */
export async function getMyAccount(db: SupabaseClient, userId: string, opts: { withRef?: boolean } = {}): Promise<MyAccount | null> {
  const { data, error } = await db
    .from("account_balances")
    .select("account_id,balance_minor,currency")
    .eq("owner_id", userId)
    .eq("kind", "main")
    .maybeSingle();
  if (error) throw new Error(`account_balances read failed: ${error.message}`);
  if (!data) return null;
  const acct = opts.withRef === false ? null : await db.from("accounts").select("iban_display").eq("id", data.account_id).maybeSingle();
  return {
    accountId: data.account_id,
    balanceMinor: ledgerPence(data.balance_minor),
    currency: data.currency,
    ibanDisplay: acct?.data?.iban_display ?? null,
  };
}

export interface TransferQuery {
  limit: number;
  offset?: number;
  since?: string;
  direction?: "all" | "sent" | "received";
  category?: string;
  newestFirst?: boolean;
  /** completed transfers on rails that are real person-initiated movement */
  flowsOnly?: boolean;
  /** do not read the free-text note at all; rows come back with description null */
  omitNotes?: boolean;
}

/** Transfers touching `accountId`. Run with the person's own client. */
export async function fetchTransfers(db: SupabaseClient, accountId: string, opts: TransferQuery): Promise<TransferRow[]> {
  if (!UUID.test(accountId)) throw new Error("fetchTransfers: account id is not a uuid");
  const newestFirst = opts.newestFirst ?? true;
  const offset = opts.offset ?? 0;

  let q = db.from("transfers").select(opts.omitNotes ? TRANSFER_COLUMNS_NO_NOTE : TRANSFER_COLUMNS);
  if (opts.direction === "sent") q = q.eq("from_account", accountId);
  else if (opts.direction === "received") q = q.eq("to_account", accountId);
  else q = q.or(`from_account.eq.${accountId},to_account.eq.${accountId}`);
  if (opts.flowsOnly) q = q.eq("status", "completed").not("rail", "in", `(${NON_FLOW_RAILS.join(",")})`);
  if (opts.since) q = q.gte("created_at", opts.since);
  if (opts.category) q = q.eq("category", opts.category);

  const { data, error } = await q
    .order("created_at", { ascending: !newestFirst })
    .order("id", { ascending: !newestFirst })
    .range(offset, offset + opts.limit - 1);
  if (error) throw new Error(`transfers read failed: ${error.message}`);
  const rows = (data ?? []) as unknown as (Omit<TransferRow, "description"> & { description?: string | null })[];
  return rows.map((r) => ({ ...r, description: r.description ?? null }));
}

// ── counterparties ──────────────────────────────────────────────────────────

interface Counterparty {
  name: string;
  avatarUrl: string | null;
  kind: string; // accounts.kind
  /** the forms of this person's name a note may repeat ("Anna Archer", "Anna A."); empty for a system account or someone who has left */
  echoes: string[];
}

const SYSTEM_NAME: Record<string, string> = {
  bank_promo: "Y-tech",
  bank_fees: "Y-tech",
  bank_settlement: "External",
};

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** accountId -> who it is, for the other side of each row. Service-role client. */
export async function resolveCounterparties(
  admin: SupabaseClient,
  rows: TransferRow[],
  myAccountId: string,
): Promise<Map<string, Counterparty>> {
  const otherIds = Array.from(new Set(rows.map((r) => (r.from_account === myAccountId ? r.to_account : r.from_account))));
  const accounts: { id: string; kind: string; owner_id: string | null }[] = [];
  for (const ids of chunk(otherIds, 100)) {
    const { data, error } = await admin.from("accounts").select("id,kind,owner_id").in("id", ids);
    if (error) throw new Error(`accounts lookup failed: ${error.message}`);
    accounts.push(...(data ?? []));
  }

  const ownerIds = Array.from(new Set(accounts.filter((a) => a.kind === "main" && a.owner_id).map((a) => a.owner_id as string)));
  const people = new Map<string, { first_name: string | null; last_name: string | null; avatar_url: string | null }>();
  for (const ids of chunk(ownerIds, 100)) {
    const { data, error } = await admin.from("profiles").select("id,first_name,last_name,avatar_url").in("id", ids);
    if (error) throw new Error(`profiles lookup failed: ${error.message}`);
    for (const p of data ?? []) people.set(p.id, p);
  }

  const out = new Map<string, Counterparty>();
  for (const a of accounts) {
    if (a.kind === "main") {
      const p = a.owner_id ? people.get(a.owner_id) : undefined;
      // Someone who deleted their account: no owner and no profile row (that is how the deletion
      // leaves it), or a profile with empty names. The transfer stays in this person's history. Show
      // that: never "null null", never "Unknown", never a leftover picture.
      const name = p ? personName(p.first_name, p.last_name) : null;
      const short = p ? personLabel(p.first_name, p.last_name) : null;
      out.set(a.id, {
        name: name ?? DELETED_PERSON,
        avatarUrl: name ? (p?.avatar_url ?? null) : null,
        kind: a.kind,
        echoes: [name, short].filter((n): n is string => !!n),
      });
    } else {
      out.set(a.id, { name: SYSTEM_NAME[a.kind] ?? "Y-tech", avatarUrl: null, kind: a.kind, echoes: [] });
    }
  }
  return out;
}

export function toItems(rows: TransferRow[], myAccountId: string, names: Map<string, Counterparty>): LedgerItem[] {
  return rows.map((r) => {
    const sent = r.from_account === myAccountId;
    const other = names.get(sent ? r.to_account : r.from_account);
    let label: LedgerLabel | null = null;
    if (r.rail === "promo") label = "welcome";
    else if (r.rail === "migration") label = "adjustment";
    else if (isSubscription({ sent, destKind: other?.kind, rail: r.rail, category: r.category, description: r.description })) label = "subscription";
    return {
      id: r.id,
      direction: sent ? "sent" : "received",
      amountMinor: ledgerPence(r.amount_minor),
      // a note that only repeats the other side's name ("To Anna A.") is the heading again: left out,
      // here, so the row's caption, its expanded note and the history search all agree
      description: isNameEcho(r.description, other?.echoes ?? []) ? null : r.description,
      category: r.category,
      rail: r.rail,
      status: r.status,
      createdAt: r.created_at,
      // a subscription is shown as "Subscription", without naming the system account behind it
      counterparty:
        label === "subscription"
          ? { name: LABEL_TEXT.subscription, avatarUrl: null }
          : { name: other?.name ?? "Unknown", avatarUrl: other?.avatarUrl ?? null },
      label,
    };
  });
}

// ── statistics (flows only) ────────────────────────────────────────────────

function isFlow(r: Pick<TransferRow, "rail" | "status">): boolean {
  return r.status === "completed" && !NON_FLOW_RAILS.includes(r.rail);
}

/** Sent / received / count over person-initiated, completed transfers. All integer pence. */
export function totals(rows: TransferRow[], myAccountId: string): { sent: Pence; received: Pence; count: number } {
  let sent = 0;
  let received = 0;
  let count = 0;
  for (const r of rows) {
    if (!isFlow(r)) continue;
    count++;
    const amount = ledgerPence(r.amount_minor);
    if (r.from_account === myAccountId) sent += amount;
    else received += amount;
  }
  return { sent, received, count };
}

/** Pence sent per category, flows only. */
export function spendByCategory(rows: TransferRow[], myAccountId: string): Record<string, Pence> {
  const out: Record<string, Pence> = {};
  for (const r of rows) {
    if (!isFlow(r) || r.from_account !== myAccountId) continue;
    out[r.category] = (out[r.category] ?? 0) + ledgerPence(r.amount_minor);
  }
  return out;
}

/** "🍔 food: £12.00, 🚗 transport: £3.50" — or "None". For assistant prompts. */
export function categoryLine(rows: TransferRow[], myAccountId: string, format: (p: Pence) => string): string {
  const spend = Object.entries(spendByCategory(rows, myAccountId)).sort((a, b) => b[1] - a[1]);
  if (spend.length === 0) return "None";
  return spend
    .map(([cat, pence]) => `${CATEGORY_INFO[cat as TransactionCategory]?.emoji ?? ""} ${cat}: ${format(pence)}`)
    .join(", ");
}

/** The ledger rows a model context is built from; each part is empty unless a field asked for it. */
export interface ContextRows {
  account: MyAccount | null;
  /** completed person-initiated transfers since the start of this month */
  month: TransferRow[];
  /** the same for the month before (only when the context compares months) */
  previousMonth: TransferRow[];
  /**
   * Every completed person-initiated transfer since the start of the first of the MONTHS_SHOWN months,
   * newest first, no notes: what the month-by-month table is added up from and the accountant's list
   * is cut from. null unless a field asked for it. When a person has more than HISTORY_MAX_ROWS in that
   * time, the newest are read and `truncatedFrom` is the date of the oldest one read.
   */
  history: { rows: TransferRow[]; since: Date; truncatedFrom: string | null } | null;
  /** the newest RECENT_TRANSFERS_SHOWN, listed one by one */
  recent: TransferRow[];
  /** what the runway estimate is made from; null when the field is not asked for */
  runway: { expensePence: Pence; expenseCount: number; historyDays: number } | null;
}

/**
 * Reads exactly what `fields` (lib/context-fields.ts) need and nothing more: an agent that
 * is given only the balance never reads a single transfer. The one place the web routes and
 * the app both read the ledger for a model, so the windows are the same on both.
 *
 * Notes: only `recent` is read with them, and cut down to the ones this app wrote
 * (lib/transfer-note.ts) — a note typed by a person can name someone who signed nothing.
 * Every other part is only added up, so the note column is not even selected.
 */
/** Rows are read a page at a time (the most a request returns), and no more than this many in all. */
export const HISTORY_PAGE = 1000;
export const HISTORY_MAX_ROWS = 3000;

async function fetchHistory(db: SupabaseClient, accountId: string, since: Date): Promise<NonNullable<ContextRows["history"]>> {
  const rows: TransferRow[] = [];
  for (let offset = 0; offset < HISTORY_MAX_ROWS; offset += HISTORY_PAGE) {
    const page = await fetchTransfers(db, accountId, { limit: HISTORY_PAGE, offset, flowsOnly: true, since: since.toISOString(), omitNotes: true });
    rows.push(...page);
    if (page.length < HISTORY_PAGE) return { rows, since, truncatedFrom: null };
  }
  // the newest rows come first, so what is missing is the oldest: say where the reading stops
  return { rows, since, truncatedFrom: rows[rows.length - 1].created_at };
}

export async function loadContextRows(
  db: SupabaseClient,
  userId: string,
  fields: ReadonlySet<ContextField>,
  now: Date = new Date(),
): Promise<ContextRows> {
  const none: ContextRows = { account: null, month: [], previousMonth: [], history: null, recent: [], runway: null };
  const account = await getMyAccount(db, userId, { withRef: false });
  if (!account) return none;
  const id = account.accountId;

  const needsMonth = (["month_spent", "month_received", "month_business_spent", "month_categories", "month_vs_previous"] as const).some((f) =>
    fields.has(f),
  );
  // months begin in London (lib/clock.ts), the zone the context tells the model it used: the server's
  // own zone is UTC, an hour off for half the year
  const monthStart = londonMonthStart(now);
  const since = fields.has("month_vs_previous") ? londonMonthStart(now, 1) : monthStart;
  const windowStart = new Date(now.getTime() - RUNWAY_WINDOW_DAYS * 86_400_000);

  // the month-by-month table and the accountant's list read six months once; the months and the
  // month-on-month figures below are cut from those same rows, so no two blocks of one context can be
  // added up from different sets of transfers
  const needsHistory = fields.has("monthly_totals") || fields.has("listed_transfers");
  const history = needsHistory ? await fetchHistory(db, id, londonMonthStart(now, MONTHS_SHOWN - 1)) : null;

  const [monthAndBefore, recent, windowSent, first] = await Promise.all([
    history
      ? history.rows.filter((r) => Date.parse(r.created_at) >= since.getTime())
      : needsMonth
        ? fetchTransfers(db, id, { limit: 1000, flowsOnly: true, since: since.toISOString(), omitNotes: true })
        : [],
    fields.has("recent_transfers")
      ? fetchTransfers(db, id, { limit: RECENT_TRANSFERS_SHOWN, flowsOnly: true }).then((rows) =>
          rows.map((r) => ({ ...r, description: appWrittenNote(r.description) })),
        )
      : [],
    fields.has("runway")
      ? fetchTransfers(db, id, { limit: 1000, flowsOnly: true, direction: "sent", since: windowStart.toISOString(), omitNotes: true })
      : [],
    // the account's first posting of any kind: how much history there is
    fields.has("runway")
      ? db
          .from("transfers")
          .select("created_at")
          .or(`from_account.eq.${id},to_account.eq.${id}`)
          .eq("status", "completed")
          .order("created_at", { ascending: true })
          .limit(1)
      : null,
  ]);

  const isThisMonth = (r: TransferRow) => Date.parse(r.created_at) >= monthStart.getTime();
  let runway: ContextRows["runway"] = null;
  if (fields.has("runway")) {
    const firstAt = first?.data?.[0]?.created_at as string | undefined;
    runway = {
      expensePence: windowSent.reduce((sum, r) => sum + ledgerPence(r.amount_minor), 0),
      expenseCount: windowSent.length,
      historyDays: firstAt ? Math.floor((now.getTime() - Date.parse(firstAt)) / 86_400_000) : 0,
    };
  }

  return {
    account,
    month: monthAndBefore.filter(isThisMonth),
    previousMonth: monthAndBefore.filter((r) => !isThisMonth(r)),
    history,
    recent,
    runway,
  };
}
