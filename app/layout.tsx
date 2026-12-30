import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./design-system/tokens.css";
import "./design-system/components.css";
import "./design-system/additions.css";
import "./globals.css";
import { RegisterOffline } from "./register-offline";

// Only used where Helvetica Neue is missing, so it is not preloaded.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  title: "BPM Reader",
  description:
    "Find the tempo of any song. Tap along, or let the microphone listen.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
    apple: "/icons/apple-touch-icon.png",
  },
  // A black status bar reads in both dark and light mode.
  appleWebApp: { capable: true, title: "BPM Reader", statusBarStyle: "black" },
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
    // mode.js sets data-bs-theme before React starts.
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        {/* Runs before the first paint so the page never flashes the wrong mode. */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/mode.js" />
      </head>
      <body>
        {children}
        <RegisterOffline />
      </body>
    </html>
  );
}
