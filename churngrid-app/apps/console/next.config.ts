import { join } from 'node:path';
import type { NextConfig } from 'next';

export default {
  output: 'standalone',
  outputFileTracingRoot: join(import.meta.dirname, '../..'),
  turbopack: { root: join(import.meta.dirname, '../..') },
  transpilePackages: ['@churngrid/ui'],
  poweredByHeader: false,
  // Types are checked with everything else, by `pnpm check`
  typescript: { ignoreBuildErrors: true },
  devIndicators: false,
} satisfies NextConfig;
