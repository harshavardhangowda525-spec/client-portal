import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import "./growth.css";
import { Snow } from "@/components/growth/snow";
import { seasonalThemeActive } from "@/server/seasonal";

export const metadata: Metadata = {
  title: { default: "Project Portal — Infinity Web & Apps", template: "%s · Infinity Web & Apps" },
  description: "Private client project portal for Infinity Web & Apps.",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Infinity", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export async function generateViewport(): Promise<Viewport> {
  const light = (await cookies()).get("theme")?.value === "light";
  return { themeColor: light ? "#f4f6fb" : "#050a18", width: "device-width", initialScale: 1 };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("theme")?.value === "light" ? "light" : "dark";
  const season = (await seasonalThemeActive()) ? "xmas" : undefined;   // Christmas look: snow on every page while the offer's theme runs
  return (
    <html lang="en" data-theme={theme} data-season={season} suppressHydrationWarning>
      <body>{children}{season && <Snow />}</body>
    </html>
  );
}
