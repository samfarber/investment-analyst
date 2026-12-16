import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Investment Analyst · Vercel AI",
  description: "Multi-agent investment research on Vercel AI SDK, Workflows and AI Gateway, with data services on AWS.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-neutral-950 text-neutral-100 antialiased">{children}</body>
    </html>
  );
}
