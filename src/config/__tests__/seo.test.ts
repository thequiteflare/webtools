import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { TOOL_METADATA } from '../toolsMeta';
import { getSeoForTool, SITE_URL } from '../../lib/seo';

describe('SEO & Sitemap coverage', () => {
  it('includes the homepage and every tool in public/sitemap.xml', () => {
    const sitemapPath = path.resolve(process.cwd(), 'public/sitemap.xml');
    const sitemap = fs.readFileSync(sitemapPath, 'utf-8');

    expect(sitemap).toContain(`<loc>${SITE_URL}/</loc>`);
    for (const tool of TOOL_METADATA) {
      expect(sitemap).toContain(`<loc>${SITE_URL}/${tool.id}</loc>`);
    }
  });

  it('references the sitemap in public/robots.txt', () => {
    const robotsPath = path.resolve(process.cwd(), 'public/robots.txt');
    const robots = fs.readFileSync(robotsPath, 'utf-8');

    expect(robots).toContain('Allow: /');
    expect(robots).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
  });

  it('generates distinct SEO metadata for homepage and each tool', () => {
    const homeSeo = getSeoForTool(null);
    expect(homeSeo.canonicalUrl).toBe(`${SITE_URL}/`);
    expect(homeSeo.title.length).toBeGreaterThan(10);
    expect(homeSeo.description.length).toBeGreaterThan(30);

    const titles = new Set<string>([homeSeo.title]);
    const canonicals = new Set<string>([homeSeo.canonicalUrl]);

    for (const meta of TOOL_METADATA) {
      const seo = getSeoForTool({ ...meta, component: (() => null) as any });
      expect(seo.canonicalUrl).toBe(`${SITE_URL}/${meta.id}`);
      expect(seo.title).toContain(meta.title);
      expect(seo.description).toContain(meta.description);
      expect(titles.has(seo.title)).toBe(false);
      expect(canonicals.has(seo.canonicalUrl)).toBe(false);
      titles.add(seo.title);
      canonicals.add(seo.canonicalUrl);
    }
  });
});
