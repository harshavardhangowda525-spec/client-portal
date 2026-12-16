"use client";

import { ActionForm, Submit } from "@/components/forms";
import { resetPasswordAction } from "@/app/actions/auth";

export function ResetForm({ token, email }: { token: string; email: string }) {
  return (
    <ActionForm action={resetPasswordAction.bind(null, token)} className="stack">
      <input type="email" name="username" value={email} readOnly hidden autoComplete="username" />
      <div className="field">
        <label htmlFor="password">New password</label>
        <input id="password" name="password" type="password" className="input" required minLength={10} autoComplete="new-password" autoFocus />
        <span className="hint">At least 10 characters, with letters and numbers.</span>
      </div>
      <div className="field">
        <label htmlFor="confirm">Confirm new password</label>
        <input id="confirm" name="confirm" type="password" className="input" required autoComplete="new-password" />
      </div>
      <Submit className="btn btn-primary btn-lg btn-block" pendingText="Saving…">Save password &amp; sign in</Submit>
    </ActionForm>
  );
}
