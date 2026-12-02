import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "ClipFlow AI — YouTube Shorts Automation",
  description:
    "Turn long-form YouTube videos into viral 9:16 Shorts with AI hook detection, animated captions, and peak-time scheduling.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.className} min-h-screen bg-[#08090d] text-zinc-100 antialiased`}>
        {children}
      </body>
    </html>
  );
}
