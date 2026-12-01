import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  transpilePackages: ['@nomad/sync'],
  // Dev only: lets a second window on 127.0.0.1 (a separate origin, so no BroadcastChannel) load the app.
  allowedDevOrigins: ['127.0.0.1'],
}

export default nextConfig
