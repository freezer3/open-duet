import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { PhoneViewport } from "./phone-viewport";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Agency",
  description: "A private workspace for finished work, evidence and decisions.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.svg", apple: "/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Agency", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  // vinext does not render viewportFit, and without it iOS reports no safe areas.
  width: "device-width, viewport-fit=cover",
  initialScale: 1,
  themeColor: "#f7f6f3",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className={`${geistSans.variable} ${geistMono.variable}`}><PhoneViewport />{children}</body></html>;
}
