import type { NextConfig } from 'next'

/**
 * Where the page may open WebSockets: the configured relay, or by default port 1234 on whatever host
 * serves the page (see resolveRelayUrl). CSP can't say "this page's host", so any host on that port.
 */
function relaySources(): string {
  const configured = process.env.NEXT_PUBLIC_RELAY_URL
  if (configured) return new URL(configured).origin.replace(/^http/, 'ws')
  return 'ws://*:1234 wss://*:1234'
}

// Production only: dev mode needs eval and its own hot-reload socket.
// 'unsafe-inline' scripts: Next inlines its bootstrap data; nonces would make every page dynamic.
// img-src without remote hosts also stops CSS in a style attribute from loading anything.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${relaySources()}`,
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const nextConfig: NextConfig = {
  transpilePackages: ['@nomad/sync'],
  // Dev only: lets a second window on 127.0.0.1 (a separate origin, so no BroadcastChannel) load the app.
  allowedDevOrigins: ['127.0.0.1'],
  poweredByHeader: false,
  // Self-contained server bundle for the container image (`next start` refuses it, so only there).
  output: process.env.BUILD_STANDALONE ? 'standalone' : undefined,
  async headers() {
    if (process.env.NODE_ENV !== 'production') return []
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ]
  },
}

export default nextConfig
