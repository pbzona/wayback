import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Wayback is a transparent router for other sites. The proxy must see each
  // request exactly as it was sent, and rewrite destinations must go out as
  // written, or client-side navigations inside a tracked Next.js app break.
  skipProxyUrlNormalize: true,
  // The tracked site decides its own trailing-slash behaviour.
  skipTrailingSlashRedirect: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
