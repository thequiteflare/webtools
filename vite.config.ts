import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'fs';
import path from 'path';
import packageJson from './package.json';
import { TOOL_METADATA } from './src/config/toolsMeta';

const SITE_URL = 'https://thewebtools.vercel.app';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function generateToolSeoPages(): Plugin {
  return {
    name: 'generate-tool-seo-pages',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const indexHtmlPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) return;

      const baseHtml = fs.readFileSync(indexHtmlPath, 'utf-8');

      for (const tool of TOOL_METADATA) {
        const title = `${tool.title} — Free Online Tool | Webtools`;
        const description = `${tool.description} 100% free, private, and runs locally in your browser with zero file uploads.`;
        const canonicalUrl = `${SITE_URL}/${tool.id}`;
        const keywords = [...tool.keywords, 'online tool', 'free', 'browser', 'client-side', 'no upload'].join(', ');

        const jsonLd = JSON.stringify({
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'SoftwareApplication',
              name: tool.title,
              url: canonicalUrl,
              description,
              applicationCategory: 'UtilitiesApplication',
              operatingSystem: 'Any',
              offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            },
            {
              '@type': 'BreadcrumbList',
              itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'All Utilities', item: `${SITE_URL}/` },
                { '@type': 'ListItem', position: 2, name: tool.title, item: canonicalUrl },
              ],
            },
          ],
        });

        let html = baseHtml
          .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
          .replace(
            /<meta name="description" content="[^"]*"\s*\/?>/,
            `<meta name="description" content="${escapeHtml(description)}" />`
          )
          .replace(
            /<meta name="keywords" content="[^"]*"\s*\/?>/,
            `<meta name="keywords" content="${escapeHtml(keywords)}" />`
          )
          .replace(
            /<link rel="canonical" href="[^"]*"\s*\/?>/,
            `<link rel="canonical" href="${canonicalUrl}" />`
          )
          .replace(
            /<meta property="og:url" content="[^"]*"\s*\/?>/,
            `<meta property="og:url" content="${canonicalUrl}" />`
          )
          .replace(
            /<meta property="og:title" content="[^"]*"\s*\/?>/,
            `<meta property="og:title" content="${escapeHtml(title)}" />`
          )
          .replace(
            /<meta property="og:description" content="[^"]*"\s*\/?>/,
            `<meta property="og:description" content="${escapeHtml(description)}" />`
          )
          .replace(
            /<meta name="twitter:url" content="[^"]*"\s*\/?>/,
            `<meta name="twitter:url" content="${canonicalUrl}" />`
          )
          .replace(
            /<meta name="twitter:title" content="[^"]*"\s*\/?>/,
            `<meta name="twitter:title" content="${escapeHtml(title)}" />`
          )
          .replace(
            /<meta name="twitter:description" content="[^"]*"\s*\/?>/,
            `<meta name="twitter:description" content="${escapeHtml(description)}" />`
          )
          .replace(
            /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
            `<script type="application/ld+json">${jsonLd}</script>`
          )
          .replace(
            /<noscript>[\s\S]*?<\/noscript>/,
            `<noscript><main><h1>${escapeHtml(tool.title)}</h1><p>${escapeHtml(description)}</p><p><a href="/">Browse all Webtools utilities</a></p></main></noscript>`
          );

        const toolDir = path.join(distDir, tool.id);
        fs.mkdirSync(toolDir, { recursive: true });
        fs.writeFileSync(path.join(toolDir, 'index.html'), html, 'utf-8');
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version)
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'favicon.svg',
        'apple-touch-icon.png',
        'robots.txt',
        'sitemap.xml'
      ],
      manifest: {
        id: '/',
        name: 'Webtools - Private Client-side Utilities',
        short_name: 'Webtools',
        description: 'Fast, private, and 100% client-side web utilities for PDFs, images, code, and QR codes.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#0f172a',
        theme_color: '#0f172a',
        orientation: 'portrait-primary',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,mjs}'],
        maximumFileSizeToCacheInBytes: 3000000,
        navigateFallbackDenylist: [/^\/sitemap\.xml$/, /^\/robots\.txt$/]
      },
      devOptions: {
        enabled: true
      }
    }),
    generateToolSeoPages()
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  }
});
