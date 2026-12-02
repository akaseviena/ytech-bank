// What the model is given about a person, per assistant or agent. One table.
//
// Every place that builds a prompt (lib/mobile/financial-context.ts for the app,
// lib/web-context.ts for the web assistant and NeuroOffice) asks this table which
// fields to read and print, and reads nothing else. The privacy policy page renders
// its list from the same table. So what a person is told and what is sent cannot
// drift apart by one side being edited and the other forgotten: changing what an
// agent receives is a change in this file, and in no other.
//
// CHANGING THIS FILE CHANGES WHAT THE APP'S CONSENT SCREEN MUST SAY. There are two consent
// texts and one table: this page's /privacy renders from it automatically, the app's screen
// is written by hand on the mobile side. Tell the founder whenever this file changes; the
// app's pre-release check compares its copy with GET /api/mobile/ai/context-fields and fails
// on any difference.
//
// Erasable TypeScript only, so `node --test` can run lib/context-fields.test.mjs
// against this file directly.

/** Newest transfers listed one by one for the assistant (with the app's own notes). */
export const RECENT_TRANSFERS_SHOWN = 20;
/** Newest transfers listed one by one for the accountant (no notes at all). */
export const ACCOUNTANT_TRANSFERS_SHOWN = 50;
/** Calendar months in the month-by-month table, the running one included (lib/periods.ts). */
export const MONTHS_SHOWN = 6;
/** Days in the rolling period beside that table, today included. */
export const ROLLING_DAYS = 90;

/**
 * Each field, in the words the privacy policy uses for it.
 *
 * Not in this table, because it is nothing about the person: today's date, the time zone and the
 * month names (lib/clock.ts). They are in every context, for every agent, and are the same for
 * everyone. A date printed beside a transfer IS about the person, which is why recent_transfers
 * names it.
 */
export const CONTEXT_FIELD_TEXT = {
  plan: "Your plan, for example Basic or Metal",
  balance: "Your account balance",
  month_spent: "How much you have spent this month",
  month_received: "How much you have received this month",
  month_business_spent: "How much of this month's spending was in the business category",
  month_categories: "Your spending this month, by category",
  month_vs_previous: "Money in, money out and the difference, for this month and for last month",
  monthly_totals: `Money in, money out and the difference for each of the last ${MONTHS_SHOWN} calendar months (this month so far), and for the last ${ROLLING_DAYS} days`,
  listed_transfers: `Your ${ACCOUNTANT_TRANSFERS_SHOWN} most recent transfers, one by one: the date, the amount, whether you sent or received it, and its category`,
  recent_transfers: `Your ${RECENT_TRANSFERS_SHOWN} most recent transfers, one by one: the date, the amount, whether you sent or received it, and its category`,
  runway: "An estimate of how many days your balance would last at the pace of the last 30 days, when there is enough history to give one",
  // the name (and the emoji, which says what a goal is for) is not sent: the model gets the figures only
  goals: "Your savings goals: target, amount saved and deadline",
} as const;

export type ContextField = keyof typeof CONTEXT_FIELD_TEXT;

export const CONTEXT_AGENTS = [
  "assistant",
  "accountant",
  "consultant",
  "marketer",
  "copywriter",
  "designer",
  "hr",
  "client_manager",
  "lawyer",
] as const;

export type ContextAgent = (typeof CONTEXT_AGENTS)[number];

export const CONTEXT_FIELDS: Record<ContextAgent, readonly ContextField[]> = {
  assistant: ["plan", "balance", "month_spent", "month_received", "month_categories", "monthly_totals", "recent_transfers", "goals"],
  accountant: ["balance", "monthly_totals", "listed_transfers", "month_categories"],
  consultant: ["balance", "month_vs_previous", "month_categories", "runway"],
  marketer: ["balance", "month_spent", "month_business_spent"],
  copywriter: ["balance"],
  designer: ["balance"],
  hr: ["balance"],
  client_manager: ["balance"],
  lawyer: ["balance"],
};

/** What is never part of the context, whichever agent it is. */
export const NEVER_SENT: readonly string[] = [
  "your name",
  "your email address, phone number or date of birth",
  "your card details",
  "the names or account details of the people you pay or who pay you",
  // added when the goal name was taken out of the context: free text a person types is not sent,
  // and the consent screen says so
  "the names of your savings goals",
];

/**
 * Said on the consent screen beside the conversation window: each earlier message of the conversation
 * goes to the model with the date it was written (lib/clock.ts, writtenMark; applied by windowHistory).
 * It is about the conversation, not about one agent's figures, so it is a sentence of its own like
 * NOTES_SENT and HISTORY_INCOMPLETE, in the layout as conversationDates, the same for all nine.
 */
export const CONVERSATION_DATES = "Each earlier message of the conversation that is sent is sent with the date it was written.";

/**
 * The one exception to "notes are not sent": see lib/transfer-note.ts.
 *
 * This is true because demo top-ups and the welcome bonus are on the promo rail, which no context
 * reads: the filter would let their notes through ("Demo top-up", "Welcome demo balance"), so if
 * those ever move to a rail that is read, this sentence must name them too.
 */
export const NOTES_SENT =
  "The notes people type on a payment are not sent either; the only notes included are the fixed texts of Y-tech's own subscription charges.";

/**
 * Said in every context that carries anything worked out from transfers, because that history is
 * not the whole story: demo top-ups are on the promo rail on purpose (on a rail that is read they
 * would distort the runway, "received this month" and month-on-month), so the balance includes money
 * the figures below do not show. Without the sentence the gap reads as an error. It is one sentence
 * for all of them, and says nothing about what kind of figure follows, so it stays true if another
 * rail drops out of the context. It is a sentence, not a field, so it sits in the shared layout
 * (contextLayout().historyIncomplete) where the pre-release check sees it; the words are fixed by
 * the mobile side, which tests that the consent text does not need to change for it.
 */
export const HISTORY_INCOMPLETE = "The balance includes demo top-ups. They do not appear in anything below.";

/**
 * Said right under the figures by period (monthly_totals), in both builders, from one place. It is
 * about how to READ them, not data, so it is not a field and not in the layout: the consent text has
 * nothing to say about it.
 *
 * History: until 2 December 2026 the accountant had only totals over its last 50 transfers, which are
 * no calendar period, and this rule said so ("never call them this month"). The fix that rule was
 * holding the place of is here: figures over NAMED periods, because people count money in months
 * and quarters, not in events.
 *
 * The last sentence is the answer to a bare zero. Demo top-ups and the welcome bonus move the balance
 * and are in no figure (HISTORY_INCOMPLETE says so beside the balance); a model that reports "you
 * received £0 in December" next to a balance that grew would be confidently wrong, so it is told to
 * explain, not just report.
 */
export const PERIODS_RULE = `These figures are exact sums over every completed transfer between people dated within the stated days, not estimates. When you name a period, use the stated dates ("in November", "in the last 90 days"). If a question is about a period no line covers (before the first month shown, or part of a month), say the data does not cover it; do not estimate. When income for a period is zero, or the balance has grown by more than the net figure, say plainly that the balance also includes demo top-ups and the welcome bonus, which are not income and are in none of these figures; never answer with a bare zero.`;

/** Fields worked out from transfers, and so affected by what the transfers leave out. */
export const TRANSFER_DERIVED_FIELDS: readonly ContextField[] = [
  "month_spent",
  "month_received",
  "month_business_spent",
  "month_categories",
  "month_vs_previous",
  "monthly_totals",
  "listed_transfers",
  "recent_transfers",
  "runway",
];

/** Fields that are not (the test makes every field one or the other, so a new one has to be placed). */
export const NOT_FROM_TRANSFERS: readonly ContextField[] = ["plan", "balance", "goals"];

/** Does this set of fields include anything worked out from transfers? Then it comes with HISTORY_INCOMPLETE. */
export function derivesFromTransfers(fields: ReadonlySet<ContextField>): boolean {
  return TRANSFER_DERIVED_FIELDS.some((f) => fields.has(f));
}

export const CONTEXT_AGENT_LABEL: Record<ContextAgent, string> = {
  assistant: "AI Assistant",
  accountant: "Accountant",
  consultant: "Consultant",
  marketer: "Marketer",
  copywriter: "Copywriter",
  designer: "Designer",
  hr: "HR Manager",
  client_manager: "Client Manager",
  lawyer: "Lawyer",
};

// The web names two agents differently from the app.
const ALIASES: Record<string, ContextAgent> = { "hr-manager": "hr", "client-manager": "client_manager" };

/** An agent id from either surface. Throws on an id the table does not know: nothing is sent for it. */
export function contextAgent(id: string): ContextAgent {
  const agent = ALIASES[id] ?? (id as ContextAgent);
  if (!(CONTEXT_AGENTS as readonly string[]).includes(agent)) throw new Error(`No context fields for agent "${id}"`);
  return agent;
}

export function fieldSet(agent: ContextAgent): ReadonlySet<ContextField> {
  return new Set(CONTEXT_FIELDS[agent]);
}

/** Agents that receive exactly the same fields, for listing them together. */
export function fieldGroups(): { agents: ContextAgent[]; fields: readonly ContextField[] }[] {
  const groups: { agents: ContextAgent[]; fields: readonly ContextField[] }[] = [];
  for (const agent of CONTEXT_AGENTS) {
    const fields = CONTEXT_FIELDS[agent];
    const same = groups.find((g) => g.fields.length === fields.length && g.fields.every((f, i) => f === fields[i]));
    if (same) same.agents.push(agent);
    else groups.push({ agents: [agent], fields });
  }
  return groups;
}
