import type { Metadata, Viewport } from "next";
import type { PropsWithChildren } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Melody",
  description: "Melody for Web: local and online music in your browser",
  // Matches the desktop client, which loads media without a Referer; some CDNs reject foreign referers.
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  themeColor: "#121214",
};

export default function RootLayout({ children }: PropsWithChildren) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
