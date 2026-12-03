"use client";
import dynamic from "next/dynamic";

// WebGL map is client-only.
const Dashboard = dynamic(() => import("@/components/Dashboard"), {
  ssr: false,
  loading: () => <div className="boot">Loading AuroraShield…</div>,
});

export default function Page() {
  return <Dashboard />;
}
