/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@deck.gl/core", "@deck.gl/layers", "@deck.gl/react", "@deck.gl/geo-layers", "@deck.gl/extensions", "@deck.gl/mesh-layers"],
};

export default nextConfig;
