import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

// next/font downloads the fonts at build time and serves them from the app, so
// there's no runtime request to Google and no layout shift.
const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: "Investment Analyst",
  description:
    "Ask a market question and get a sourced research report from a team of AI analysts working on live market data.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="bg-white font-sans text-neutral-900 antialiased">{children}</body>
    </html>
  );
}
