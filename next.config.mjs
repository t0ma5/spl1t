import createNextIntlPlugin from 'next-intl/plugin'

// Relative path required for next-intl with Turbopack
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

// The API is not part of the Next app: it runs as Pages Functions
// (functions/api). `npm run dev` starts it with wrangler on this port.
const apiOrigin = `http://127.0.0.1:${process.env.SPL1T_API_PORT ?? '8788'}`

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [],
  },
  experimental: {
    serverActions: {
      allowedOrigins: ['localhost:3000'],
    },
  },
  // Development only: send /api/* to the local Functions, so the browser
  // sees one origin and the PIN cookie works. In production Cloudflare Pages
  // routes /api/* to the Functions itself (static/_routes.json).
  async rewrites() {
    if (process.env.NODE_ENV !== 'development') return []
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }]
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
          },
        ],
      },
    ]
  },
}

export default withNextIntl(nextConfig)
