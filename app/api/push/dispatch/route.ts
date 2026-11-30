import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { dispatchPush } from "@/lib/push/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Called by the database, not by people: the trigger on `notifications` posts the new row's id here
// (supabase/040_push_dispatch.sql). What is sent, and to whom, is read from the database
// (lib/push/dispatch.ts), so a caller can name a row and nothing else.
//
//   POST /api/push/dispatch   Authorization: Bearer <PUSH_DISPATCH_SECRET>   { "notificationId": uuid }
//
//   200 { outcome }   handled (also when the outcome is that nothing was sent)
//   400 / 401 / 404 / 500
//   503   the secret is not set on this deployment: nothing is accepted

const schema = z.object({ notificationId: z.string().uuid() });

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function POST(request: Request) {
  const secret = process.env.PUSH_DISPATCH_SECRET?.trim();
  if (!secret) {
    console.error("[push] PUSH_DISPATCH_SECRET is not set");
    return Response.json({ error: "not_configured" }, { status: 503 });
  }
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });

  const result = await dispatchPush(
    { db: supabaseAdmin, fetch, expoAccessToken: process.env.EXPO_ACCESS_TOKEN?.trim() || undefined },
    parsed.data.notificationId,
  );
  if (result.kind === "not_found") return Response.json({ error: "not_found" }, { status: 404 });
  if (result.kind === "failed") {
    console.error("[push] could not start on a notification");
    return Response.json({ error: "upstream_error" }, { status: 500 });
  }
  const outcome = result.kind === "duplicate" ? "duplicate" : result.outcome;
  console.log(`push: ${outcome}${result.kind === "done" && result.nameMatch ? ` name=${result.nameMatch}` : ""}`);
  return Response.json({ outcome });
}
