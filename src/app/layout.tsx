import type { Metadata } from "next";
import {
  Hanken_Grotesk,
  IBM_Plex_Mono,
  Space_Grotesk,
} from "next/font/google";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-space-grotesk",
});

const hankenGrotesk = Hanken_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-hanken-grotesk",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-plex-mono",
});

export const metadata: Metadata = {
  title: "PREWISE — Lead Automation & Human Review",
  description:
    "Editorial lead qualification, deterministic compliance guardrails, and human-in-the-loop review console.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${hankenGrotesk.variable} ${ibmPlexMono.variable}`}
    >
      <body className="min-h-screen bg-[#FFFFFF] font-sans text-[#141414] antialiased selection:bg-[#9AE6B4] selection:text-[#141414]">
        {children}
      </body>
    </html>
  );
}
