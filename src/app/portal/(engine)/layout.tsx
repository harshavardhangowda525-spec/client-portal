import { requireClient } from "@/lib/session";
import { ClientShell } from "@/components/client-shell";

/** Growth Engine pages (offers, wallet) share the client shell. */
export default async function EngineLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireClient();
  return <ClientShell actor={actor}>{children}</ClientShell>;
}
