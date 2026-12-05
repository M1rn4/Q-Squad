import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const service = route => `/api/handler?__route=${route}`;

const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: root,
  turbopack: { root },
  async rewrites() {
    return [
      { source: '/health', destination: service('health') },
      { source: '/.well-known/agent-card.json', destination: service('api/agent/card') },
      { source: '/scan', destination: service('scan') },
      { source: '/mcp', destination: service('mcp') },
      { source: '/mcp/:label', destination: service('mcp/:label') },
      { source: '/auth/:path*', destination: service('auth/:path*') },
      { source: '/api/:path*', destination: service('api/:path*') },
      { source: '/r/:file([0-9a-f-]+\\.json)', destination: service('r/:file') },
      { source: '/:page(login|reports|connect|agent)', destination: '/' },
      { source: '/r/:id([0-9a-f-]{36})', destination: '/' },
    ];
  },
  async headers() {
    return [{
      source: '/((?!_next/).*)',
      headers: [
        { key: 'Cache-Control', value: 'no-store' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
      ],
    }];
  },
};

export default nextConfig;
