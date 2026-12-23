import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

// Which build this is: the commit Railway deploys, or the time of the build. Baked into the server and the browser alike,
// so a screen opened before a new version went up can tell (src/components/VersionWatch.tsx) and refresh itself.
const BUILD = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_DEPLOYMENT_ID || String(Date.now())).slice(0, 40);

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { APP_BUILD: BUILD },
  // Next's own protection: a navigation from an old screen to a new version loads the page afresh
  deploymentId: BUILD,
  serverExternalPackages: ["pg", "@prisma/adapter-pg", "web-push"],
  // the Fireberry import sends the whole file to the server
  experimental: { serverActions: { bodySizeLimit: "15mb" } },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // the service worker for phone reminders: always the newest version
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
