import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";

/** Shown when a client link is opened in a browser that is signed in as the admin. */
export function AdminSignedIn({ email }: { email: string }) {
  return (
    <div className="auth">
      <div className="glass auth-card" style={{ textAlign: "center" }}>
        <h1 style={{ fontSize: "1.3rem" }}>This is a client link</h1>
        <p className="muted small" style={{ margin: "6px 0 22px" }}>
          This browser is signed in as the admin ({email}). Clients who open this link on their own device see the client sign-in page and only their own projects.
        </p>
        <div className="stack">
          <Link href="/admin" className="btn btn-primary btn-block">Go to admin dashboard</Link>
          <form action={logoutAction}><button type="submit" className="btn btn-block">Sign out and use a client login</button></form>
        </div>
      </div>
    </div>
  );
}
