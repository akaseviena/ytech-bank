// Asking for a password reset email, from "Forgot password" and from Settings: one call, so the two
// cannot come to differ. The Settings button used to say the email had been sent without asking for
// one; whatever is shown now follows what this returns.
//
// `ok` means Supabase accepted the request, not that the message arrived.
//
// Dependency-free and erasable TypeScript so lib/password-reset.test.mjs can run it.

export interface ResetAuth {
  resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<{ error: { message: string } | null }>;
}

export type ResetRequest = { ok: true } | { ok: false; message: string };

const COULD_NOT = "Could not send the email. Please try again.";

export async function requestPasswordReset(auth: ResetAuth, email: string | null | undefined, origin: string): Promise<ResetRequest> {
  if (!email) return { ok: false, message: "Your account has no email address to send it to." };
  try {
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: `${origin}/reset-password` });
    return error ? { ok: false, message: error.message || COULD_NOT } : { ok: true };
  } catch {
    return { ok: false, message: COULD_NOT };
  }
}
