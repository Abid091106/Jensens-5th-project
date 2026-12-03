import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "AuroraShield: GNSS integrity for the Arctic",
  description: "Multi-scale 3D GNSS integrity picture of Finland: Keenable evidence × NOAA MHD space-weather model, metered with CREEM credits.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
