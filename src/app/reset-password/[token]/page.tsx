import Link from "next/link";
import { inspectPasswordReset } from "@/server/auth";
import { Empty } from "@/components/ui";
import { ResetForm } from "./form";

export const metadata = { title: "Choose a new password", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await inspectPasswordReset(token);
  return (
    <div className="auth">
      <div className="glass auth-card">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">∞</span>
          <span><span className="brand-name">Infinity Web &amp; Apps</span><br /><span className="brand-sub">Project Portal</span></span>
        </div>
        {r.valid ? (
          <>
            <h1 style={{ fontSize: "1.3rem", textAlign: "center" }}>Choose a new password</h1>
            <p className="muted small" style={{ textAlign: "center", margin: "6px 0 22px" }}>For <strong>{r.email}</strong>. You&apos;ll be signed in, and signed out on every other device.</p>
            <ResetForm token={token} email={r.email!} />
          </>
        ) : (
          <Empty icon="link" title="This reset link can't be used" action={<Link href="/forgot-password" className="btn btn-primary">Get a new link</Link>}>
            It has expired, was already used, or a newer link was sent. Links work once, for 30 minutes.
          </Empty>
        )}
      </div>
    </div>
  );
}
