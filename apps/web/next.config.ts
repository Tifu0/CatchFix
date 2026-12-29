import type { NextConfig } from 'next';

const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // The panel is private, and nothing here should appear in a search engine.
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@catchfix/adapters', '@catchfix/contracts', '@catchfix/domain'],
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
};

export default config;
