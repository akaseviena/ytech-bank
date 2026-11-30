// One notification row -> one phone push, or a recorded reason why not.
//
// The database trigger (supabase/040_push_dispatch.sql) sends only the row's id. Everything else is
// read here. What may appear on a lock screen is decided in this file:
//   - the amount, from the row's own amount_minor;
//   - the sender's SHORT name ("Anna A."), when their transfer can be told apart;
//   - never the row's title or message, and never the note the sender typed: neither is even read.
//
// The row carries no transfer id. Its transfer is the one to this person's account with the same
// amount and the very same created_at (one database transaction writes both). The match gives only
// the name, so when it fails the push still goes, without the name, and the failure is recorded.
// When it succeeds and the money came from a system account (welcome bonus, demo top-up), nothing is
// sent: that is not a person sending money.
//
// Every row that reaches this code gets exactly one row in push_log, claimed before anything is
// sent, so the same id sent twice does not push twice, and "what did not go out" can be counted
// (supabase/push-report.sql).
//
// Erasable TypeScript only, so `node --test` can run lib/push-dispatch.test.mjs against this file.

import { formatPence, ledgerPence, penceToPoundsString } from "@/lib/money";
import { personLabel } from "@/lib/person-name";

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

/** The titles the database writes (measured on the live database, 30 November 2026). */
export const INCOMING_TITLE = "Money received";
export const OUTGOING_TITLE = "Money sent";

/** A first name is free text somebody chose; past this it is not shown on someone else's lock screen. */
export const MAX_NAME_LENGTH = 40;

export type Outcome =
  | "sent"
  | "no_token" // the person has no registered phone
  | "expo_rejected"
  | "expo_unreachable"
  | "sender_row" // pushes to the sender are deferred until there is real money
  | "not_a_person" // from a system account
  | "not_a_transfer"
  | "unknown_title"
  | "no_amount"
  | "error";

export type NameMatch = "one" | "none" | "several" | "error";

export interface Result {
  outcome: Outcome;
  nameMatch?: NameMatch;
  /** short and without personal data or tokens */
  detail?: string;
}

export type Dispatch =
  | ({ kind: "done" } & Result)
  | { kind: "duplicate" }
  | { kind: "not_found" }
  | { kind: "failed" };

export interface Deps {
  db: any; // the service-role client
  fetch: typeof fetch;
  expoAccessToken?: string;
}

interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  amount_minor: string | number | null;
  currency: string | null;
  created_at: string;
}

// title is read to tell the two sides apart; message is deliberately not selected
const COLUMNS = "id,user_id,type,title,amount_minor,currency,created_at";

export function pushBody(name: string | null, amountMinor: number, currency: string | null): string {
  const amount = !currency || currency === "GBP" ? formatPence(amountMinor) : `${penceToPoundsString(amountMinor)} ${currency}`;
  return name ? `${name} sent you ${amount}` : `You received ${amount}`;
}

/** A control character, or a line or paragraph separator: a name holding one could lay out its own message. */
function breaksLayout(char: string): boolean {
  const code = char.codePointAt(0)!;
  return code < 32 || code === 127 || code === 0x2028 || code === 0x2029;
}

function safeName(label: string | null): string | null {
  if (!label) return null;
  const chars = Array.from(label);
  return chars.length > MAX_NAME_LENGTH || chars.some(breaksLayout) ? null : label;
}

async function one(query: PromiseLike<{ data: any; error: any }>): Promise<any> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function findSender(db: any, n: NotificationRow): Promise<{ nameMatch: NameMatch; name: string | null; system: boolean }> {
  const nothing = (nameMatch: NameMatch) => ({ nameMatch, name: null, system: false });
  try {
    const mine = await one(db.from("accounts").select("id").eq("owner_id", n.user_id).eq("kind", "main").maybeSingle());
    if (!mine) return nothing("none");
    const transfers = await one(
      db.from("transfers").select("from_account").eq("to_account", mine.id).eq("amount_minor", n.amount_minor).eq("created_at", n.created_at).limit(2),
    );
    if (!transfers || transfers.length === 0) return nothing("none");
    if (transfers.length > 1) return nothing("several");
    const from = await one(db.from("accounts").select("owner_id,kind").eq("id", transfers[0].from_account).maybeSingle());
    if (from && from.kind !== "main") return { nameMatch: "one", name: null, system: true };
    if (!from?.owner_id) return nothing("one");
    const person = await one(db.from("profiles").select("first_name,last_name").eq("id", from.owner_id).maybeSingle());
    return { nameMatch: "one", name: safeName(personLabel(person?.first_name, person?.last_name)), system: false };
  } catch {
    // the name is the only thing at stake: the push goes without it
    return nothing("error");
  }
}

async function sendToExpo(deps: Deps, tokens: string[], body: string, notificationId: string): Promise<Result> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (deps.expoAccessToken) headers.authorization = `Bearer ${deps.expoAccessToken}`;

  let accepted = 0;
  const errors = new Set<string>();
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100);
    let tickets: any[];
    try {
      const res = await deps.fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(
          batch.map((to) => ({ to, title: INCOMING_TITLE, body, sound: "default", data: { type: "transfer", notificationId } })),
        ),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { outcome: accepted ? "sent" : "expo_unreachable", detail: `http ${res.status}` };
      const json: any = await res.json();
      tickets = Array.isArray(json?.data) ? json.data : [];
    } catch {
      return { outcome: accepted ? "sent" : "expo_unreachable", detail: "no answer" };
    }
    for (let j = 0; j < batch.length; j++) {
      const ticket = tickets[j];
      if (ticket?.status === "ok") {
        accepted++;
        continue;
      }
      const code = String(ticket?.details?.error ?? "no ticket");
      errors.add(code);
      // Expo says this phone will never get it again: forget the token
      if (code === "DeviceNotRegistered") await deps.db.from("push_tokens").delete().eq("token", batch[j]);
    }
  }
  const detail = errors.size ? Array.from(errors).join(",").slice(0, 200) : undefined;
  return { outcome: accepted ? "sent" : "expo_rejected", detail };
}

async function decide(deps: Deps, n: NotificationRow): Promise<Result> {
  if (n.type !== "transfer") return { outcome: "not_a_transfer" };
  if (n.title === OUTGOING_TITLE) return { outcome: "sender_row" };
  if (n.title !== INCOMING_TITLE) return { outcome: "unknown_title" };
  const amount = n.amount_minor == null ? null : ledgerPence(n.amount_minor);
  if (amount === null || amount <= 0) return { outcome: "no_amount" };

  const sender = await findSender(deps.db, n);
  if (sender.system) return { outcome: "not_a_person", nameMatch: sender.nameMatch };

  const rows = await one(deps.db.from("push_tokens").select("token").eq("user_id", n.user_id));
  const tokens: string[] = (rows ?? []).map((r: { token: string }) => r.token);
  if (tokens.length === 0) return { outcome: "no_token", nameMatch: sender.nameMatch };

  const sent = await sendToExpo(deps, tokens, pushBody(sender.name, amount, n.currency), n.id);
  return { ...sent, nameMatch: sender.nameMatch };
}

export async function dispatchPush(deps: Deps, notificationId: string): Promise<Dispatch> {
  const read = await deps.db.from("notifications").select(COLUMNS).eq("id", notificationId).maybeSingle();
  if (read.error) return { kind: "failed" };
  if (!read.data) return { kind: "not_found" };

  // claim first: a second request for the same row stops here
  const claim = await deps.db.from("push_log").insert({ notification_id: notificationId, outcome: "processing" });
  if (claim.error) return claim.error.code === "23505" ? { kind: "duplicate" } : { kind: "failed" };

  let result: Result;
  try {
    result = await decide(deps, read.data as NotificationRow);
  } catch (e) {
    result = { outcome: "error", detail: String((e as Error)?.message ?? e).slice(0, 200) };
  }

  const saved = await deps.db
    .from("push_log")
    .update({ outcome: result.outcome, name_match: result.nameMatch ?? null, detail: result.detail ?? null, updated_at: new Date().toISOString() })
    .eq("notification_id", notificationId);
  if (saved.error) console.error("[push] could not record the outcome:", saved.error.message);

  return { kind: "done", ...result };
}
