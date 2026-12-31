import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      bodySizeLimit: '12mb',
    },
  },
  async headers() {
    return [
      {
        // Keep HTML fresh after admin photo saves (phones were seeing stale heroes).
        source: '/((?!_next/static|_next/image|photos/|flyers/|favicon|api/).*)',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0, must-revalidate' }],
      },
    ];
  },
  async rewrites() {
    return [
      { source: '/st', destination: '/events/register/simchat-torah' },
      { source: '/ST', destination: '/events/register/simchat-torah' },
      { source: '/simchattorah', destination: '/events/register/simchat-torah' },
      { source: '/simchat-torah', destination: '/events/register/simchat-torah' },
      { source: '/zugot', destination: '/events/register/erev-zugot' },
      { source: '/erev-zugot', destination: '/events/register/erev-zugot' },
      { source: '/erevzugot', destination: '/events/register/erev-zugot' },
      { source: '/skate', destination: '/events/register/fire-on-ice' },
      { source: '/fire-on-ice', destination: '/events/register/fire-on-ice' },
      { source: '/fireonice', destination: '/events/register/fire-on-ice' },
      { source: '/glow', destination: '/events/register/chanukah-glow-party' },
      { source: '/topgolf', destination: '/events/register/teens-topgolf' },
      { source: '/teens-topgolf', destination: '/events/register/teens-topgolf' },
    ];
  },
  async redirects() {
    return [
      {
        source: '/zeffy',
        destination: 'https://www.zeffy.com/donation-form/donate-to-make-a-difference-18721',
        permanent: false,
      },
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'habayitcc.com' }],
        destination: 'https://www.habayitcc.org/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.habayitcc.com' }],
        destination: 'https://www.habayitcc.org/:path*',
        permanent: true,
      },
      // Teens BBQ Kickoff was canceled 2026-11-17; old flyer/QR links land on the events list.
      { source: '/bbq', destination: '/events', permanent: false },
      { source: '/teens-bbq', destination: '/events', permanent: false },
      { source: '/events/register/teens-bbq', destination: '/events', permanent: false },
      { source: '/hebrew-school', destination: '/hebrew-adventure', permanent: true },
      { source: '/hebrew-school/register', destination: '/hebrew-adventure/register', permanent: true },
      { source: '/bat-mitzvah', destination: '/bloom', permanent: true },
      { source: '/rsvp/hebrew-adventure-aug4', destination: '/rsvp/hebrew-adventure', permanent: true },
      { source: '/rsvp/achim-jul28', destination: '/rsvp/achim', permanent: true },
      { source: '/rsvp/bmx-aug13', destination: '/rsvp/bmx', permanent: true },
      { source: '/rsvp/bloom-aug6', destination: '/rsvp/bloom', permanent: true },
      {
        source: '/senior-home-permission',
        destination: '/achim/senior-home-permission',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
