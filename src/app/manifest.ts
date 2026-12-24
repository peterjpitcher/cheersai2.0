import type { MetadataRoute } from 'next';

/** What a phone uses when Cheers is added to the home screen. Colours match --c-paper and --c-orange. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Cheers by Orange Jelly',
    short_name: 'Cheers',
    start_url: '/planner',
    display: 'standalone',
    background_color: '#F6F7F9',
    theme_color: '#DC6803',
    icons: [
      { src: '/favicon.ico', sizes: '48x48', type: 'image/x-icon' },
      { src: '/brand/cheers-icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/cheers-icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
