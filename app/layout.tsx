import type { Metadata, Viewport } from "next";
import { Fredoka, Inter, Jost, Pirata_One, Space_Mono } from "next/font/google";
import "./design-system/tokens.css";
import "./design-system/components.css";
import "./design-system/additions.css";
import "./globals.css";
import { launchImages } from "./launch-images";
import { RegisterOffline } from "./register-offline";

// Only used where Helvetica Neue is missing, so it is not preloaded.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  preload: false,
});

// Only for the themes.
const spaceMono = Space_Mono({
  variable: "--font-space-mono",
  subsets: ["latin"],
  weight: "400",
  preload: false,
});

const pirataOne = Pirata_One({
  variable: "--font-pirata",
  subsets: ["latin"],
  weight: "400",
  preload: false,
});
const jost = Jost({
  variable: "--font-jost",
  subsets: ["latin"],
  weight: "900",
  preload: false,
});
const fredoka = Fredoka({
  variable: "--font-fredoka",
  subsets: ["latin"],
  weight: "700",
  preload: false,
});

export const metadata: Metadata = {
  title: "Tap Sabbath",
  description:
    "Find the tempo of any song. Tap along, or let the microphone listen.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
    apple: "/icons/apple-touch-icon.png",
  },
  // A black status bar reads in every look.
  appleWebApp: {
    capable: true,
    title: "Tap Sabbath",
    statusBarStyle: "black",
    startupImage: launchImages,
  },
  // Next writes only the newer name. Older iPhones need this one.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // color.js sets the look before React starts.
    <html lang="en" className={[inter, spaceMono, pirataOne, jost, fredoka].map((font) => font.variable).join(" ")} suppressHydrationWarning>
      <head>
        {/* Runs before the first paint so the page never flashes the wrong color. */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/color.js" />
      </head>
      <body>
        {children}
        <RegisterOffline />
      </body>
    </html>
  );
}
