import type { NextConfig } from "next";

// Every API route here is dynamic and the page is rendered in the browser,
// so the scaffold's cache-components options are left off.
const nextConfig: NextConfig = {
  devIndicators: false,
};

export default nextConfig;
