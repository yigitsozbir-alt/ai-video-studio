import { networkInterfaces } from 'node:os';
import type { NextConfig } from 'next';

/**
 * Next.js blocks dev assets for any host other than localhost. Listing this
 * machine's own addresses lets a phone on the same network open the dev server.
 */
const localAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((address) => address !== undefined && address.family === 'IPv4' && !address.internal)
  .map((address) => address!.address);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: localAddresses,
  // The badge would cover the toolbar on phones. Errors are still shown.
  devIndicators: false,
  // Keeps `next dev` from writing instructions for coding agents into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        // Another website could lay the app under a page of its own and have people click on things they do not see.
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
      ],
    },
  ],
};

export default nextConfig;
