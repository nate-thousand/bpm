import type { MetadataRoute } from "next";

/** Lets a phone or computer install Tap Sabbath as an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Tap Sabbath",
    short_name: "Tap Sabbath",
    description: "Find the tempo of any song. Tap along, or let the microphone listen.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    lang: "en",
    background_color: "#000000",
    theme_color: "#000000",
    categories: ["music", "utilities"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
