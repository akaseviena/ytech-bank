import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { requestPasswordReset } from "./password-reset.ts";

// "Password reset email sent" may be shown only after a reset was really asked for and accepted.

const fakeAuth = (answer) => {
  const calls = [];
  return {
    calls,
    resetPasswordForEmail: async (email, options) => {
      calls.push([email, options]);
      if (answer instanceof Error) throw answer;
      return answer ?? { error: null };
    },
  };
};

test("asks for the reset of that address, leading back to this site's /reset-password", async () => {
  const auth = fakeAuth();
  assert.deepEqual(await requestPasswordReset(auth, "a@example.com", "https://app.example.test"), { ok: true });
  assert.deepEqual(auth.calls, [["a@example.com", { redirectTo: "https://app.example.test/reset-password" }]]);
});

test("a refusal is not success, and its words are passed on", async () => {
  const auth = fakeAuth({ error: { message: "For security purposes, you can only request this after 42 seconds." } });
  assert.deepEqual(await requestPasswordReset(auth, "a@example.com", "https://x.test"), {
    ok: false,
    message: "For security purposes, you can only request this after 42 seconds.",
  });
});

test("a call that throws (no network) is not success", async () => {
  const r = await requestPasswordReset(fakeAuth(new Error("fetch failed")), "a@example.com", "https://x.test");
  assert.equal(r.ok, false);
});

test("no email address: nothing is asked and it is not success", async () => {
  for (const email of [undefined, null, ""]) {
    const auth = fakeAuth();
    assert.equal((await requestPasswordReset(auth, email, "https://x.test")).ok, false);
    assert.equal(auth.calls.length, 0);
  }
});

// Both screens go through the one function; neither says "sent" on its own.
test("Settings and Forgot password both ask through requestPasswordReset", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  for (const page of ["../app/(dashboard)/settings/page.tsx", "../app/(auth)/forgot-password/page.tsx"]) {
    const source = read(page);
    assert.match(source, /await requestPasswordReset\(/, page);
    assert.ok(!source.includes(".resetPasswordForEmail("), page);
  }
  const settings = read("../app/(dashboard)/settings/page.tsx");
  assert.equal(settings.split("Password reset email sent").length - 1, 1);
  assert.match(settings, /if \(result\.ok\)[\s\S]{0,120}Password reset email sent/, "said only on success");
});
