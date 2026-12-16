import Link from "next/link";
import { ForgotForm } from "./form";

export const metadata = { title: "Forgot password" };

export default function ForgotPasswordPage() {
  return (
    <div className="auth">
      <div className="glass auth-card">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">∞</span>
          <span><span className="brand-name">Infinity Web &amp; Apps</span><br /><span className="brand-sub">Project Portal</span></span>
        </div>
        <h1 style={{ fontSize: "1.3rem", textAlign: "center" }}>Forgot your password?</h1>
        <p className="muted small" style={{ textAlign: "center", margin: "6px 0 22px" }}>Enter the email you sign in with and we&apos;ll email you a link to choose a new one.</p>
        <ForgotForm />
        <p className="small" style={{ textAlign: "center", marginTop: 20 }}><Link href="/login">← Back to sign in</Link></p>
      </div>
    </div>
  );
}
