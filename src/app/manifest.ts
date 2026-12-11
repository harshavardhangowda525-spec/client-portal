import type { MetadataRoute } from "next";

/** Installable portal (Add to Home Screen). Needed for web push on iPhone/iPad (iOS 16.4+). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Infinity Web & Apps — Client Portal",
    short_name: "Infinity",
    description: "Your projects, offers and Infinity Credits.",
    id: "/portal",
    start_url: "/portal?source=pwa",
    scope: "/",
    display: "standalone",
    background_color: "#050a18",
    theme_color: "#050a18",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
