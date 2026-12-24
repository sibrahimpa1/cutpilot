import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CutPilot",
  description: "Cut footage from a transcript, review suggested changes, and export checked videos in several formats.",
};

// The CSP nonce is made per request, so pages cannot be prerendered.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
