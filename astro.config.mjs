// @ts-check
import { defineConfig } from 'astro/config';

// SITE_URL and SITE_BASE are set by the hosting workflow. For GitHub Pages project sites the
// base is "/chisai-fantasy/"; on Netlify, Vercel or a custom domain it stays "/".
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base: process.env.SITE_BASE || '/',
  // Every page is a folder with index.html, so URLs always end in "/" and never redirect.
  trailingSlash: 'always',
  build: { format: 'directory' },
});
