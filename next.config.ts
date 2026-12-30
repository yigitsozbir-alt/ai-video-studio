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
};

export default nextConfig;
