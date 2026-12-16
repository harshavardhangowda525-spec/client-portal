"use client";

import { ActionForm, Submit } from "@/components/forms";
import { forgotPasswordAction } from "@/app/actions/auth";

export function ForgotForm() {
  return (
    <ActionForm action={forgotPasswordAction} className="stack" resetOnSuccess>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" className="input" autoComplete="email" required autoFocus />
      </div>
      <Submit className="btn btn-primary btn-lg btn-block" pendingText="Sending…">Email me a reset link</Submit>
    </ActionForm>
  );
}
