import type { Metadata } from "next";
import type { CSSProperties } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { APP } from "@/config/app";
import { THEME } from "@/config/theme";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: APP.PRODUCT_NAME,
  description: APP.QUESTION,
};

/** config/theme.ts is the one palette. The stylesheets read it through these variables. */
const themeVars = {
  "--bg": THEME.bg,
  "--border": THEME.border,
  "--panel": THEME.panel,
  "--panel-border": THEME.panelBorder,
  "--text": THEME.text,
  "--text-dim": THEME.textDim,
  "--text-faint": THEME.textFaint,
  "--ramp-0": THEME.ramp[0],
  "--ramp-1": THEME.ramp[1],
  "--ramp-2": THEME.ramp[2],
  "--ramp-3": THEME.ramp[3],
  "--ramp-4": THEME.ramp[4],
  "--sun": THEME.sun,
  "--sun-strong": THEME.sunStrong,
  "--notice": THEME.notice,
  "--source": THEME.source,
  "--ok": THEME.ok,
  "--warn": THEME.warn,
  "--bad": THEME.bad,
  "--natural": THEME.natural,
} as CSSProperties;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`} style={themeVars}>
      <body>{children}</body>
    </html>
  );
}
