import type { ToolDefinition } from '../types/tool';

export const SITE_URL = 'https://thewebtools.vercel.app';
export const SITE_NAME = 'Webtools';
export const DEFAULT_TITLE = 'Webtools — Fast, Private, 100% Client-Side Online Utilities';
export const DEFAULT_DESCRIPTION =
  'Free browser-based tools to merge, compress, sign, redact, and protect PDFs, resize and convert images, generate/decode QR codes, and convert JSON/YAML/TypeScript—100% client-side with zero uploads.';
export const DEFAULT_OG_IMAGE = `${SITE_URL}/icon-512.png`;

export interface PageSeo {
  title: string;
  description: string;
  canonicalUrl: string;
  keywords: string;
}

export function getSeoForTool(tool: ToolDefinition | null | undefined): PageSeo {
  if (!tool) {
    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      canonicalUrl: `${SITE_URL}/`,
      keywords:
        'online web tools, free pdf tools, merge pdf, compress pdf, image resizer, image converter, qr code generator, json to typescript, client-side utilities',
    };
  }

  return {
    title: `${tool.title} — Free Online Tool | ${SITE_NAME}`,
    description: `${tool.description} 100% free, private, and runs locally in your browser with zero file uploads.`,
    canonicalUrl: `${SITE_URL}/${tool.id}`,
    keywords: [...tool.keywords, 'online tool', 'free', 'browser', 'client-side', 'no upload'].join(', '),
  };
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href: string): void {
  if (typeof document === 'undefined') return;
  let el = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

export function applyDocumentSeo(tool: ToolDefinition | null | undefined): void {
  if (typeof document === 'undefined') return;
  const seo = getSeoForTool(tool);

  document.title = seo.title;
  upsertCanonical(seo.canonicalUrl);

  upsertMeta('name', 'description', seo.description);
  upsertMeta('name', 'keywords', seo.keywords);

  upsertMeta('property', 'og:title', seo.title);
  upsertMeta('property', 'og:description', seo.description);
  upsertMeta('property', 'og:url', seo.canonicalUrl);
  upsertMeta('property', 'og:image', DEFAULT_OG_IMAGE);

  upsertMeta('name', 'twitter:title', seo.title);
  upsertMeta('name', 'twitter:description', seo.description);
  upsertMeta('name', 'twitter:url', seo.canonicalUrl);
  upsertMeta('name', 'twitter:image', DEFAULT_OG_IMAGE);
}
