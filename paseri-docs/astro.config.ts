import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { satteri } from '@astrojs/markdown-satteri';
import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { visualizer } from 'rollup-plugin-visualizer';
import externalLinks from 'satteri-external-links';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// https://astro.build/config
const config: ReturnType<typeof defineConfig> = defineConfig({
    site: 'https://paseri.dev',
    integrations: [
        starlight({
            title: 'Paseri',
            customCss: ['./src/styles/custom.css'],
            social: [
                {
                    icon: 'github',
                    label: 'GitHub',
                    href: 'https://github.com/vbudovski/paseri',
                },
            ],
            sidebar: [
                {
                    label: 'About',
                    items: [
                        // Each item here is one entry in the navigation menu.
                        { label: 'Introduction', slug: 'guides/introduction' },
                        { label: 'Getting Started', slug: 'guides/getting-started' },
                        { label: 'Tutorial: Pokémon API', slug: 'guides/tutorial-pokemon-api' },
                    ],
                },
                {
                    label: 'Reference',
                    items: [
                        { label: 'Messages', slug: 'reference/messages' },
                        { label: 'Schema', items: [{ autogenerate: { directory: 'reference/Schema' } }] },
                        { label: 'Ahead-of-time Compiler', slug: 'reference/compiler' },
                    ],
                },
            ],
        }),
        preact(),
        sitemap(),
    ],
    markdown: {
        processor: satteri({
            hastPlugins: [externalLinks({ content: { type: 'text', value: '\u00a0🔗' } })],
        }),
    },
    vite: {
        // Vite's dependency scan doesn't read deno.json's `jsxImportSource`, and @preact/preset-vite
        // doesn't set one for it, so without this the scan looks for React and fails.
        optimizeDeps: { rolldownOptions: { transform: { jsx: { runtime: 'automatic', importSource: 'preact' } } } },
        css: {
            // charts.css has `@property` rules that lightningcss rejects; errorRecovery drops them with a warning
            // instead of failing the build.
            lightningcss: { errorRecovery: true },
        },
        resolve: {
            alias: {
                '@paseri/paseri/locales': path.resolve(__dirname, '../paseri-lib/src/locales/index.ts'),
                '@paseri/paseri': path.resolve(__dirname, '../paseri-lib/src/index.ts'),
            },
            // Dev-time SSR otherwise loads two `preact` instances (one via
            // `@astrojs/preact`'s renderer, one via the page's component
            // graph), so `preact/hooks` runs against a `currentComponent`
            // that was never set, blowing up with `Cannot read … '__H'`.
            dedupe: ['preact', '@preact/signals', '@preact/signals-core'],
        },
        server: {
            fs: {
                allow: [path.resolve(__dirname, '..')],
            },
        },
        plugins: [
            visualizer({
                filename: 'dist/stats.html',
                template: 'treemap',
                gzipSize: true,
                brotliSize: true,
            }),
            {
                // Deno's ESM loader can't resolve Astro's virtual `astro:*`
                // imports, and Astro picks the packages Vite inlines by reading
                // package.json, which this Deno project doesn't have. Builds
                // inline everything. Dev can't, because CJS deps break under
                // Vite's SSR transform (e.g. `cookie`), so it inlines the Astro
                // and Preact families by pattern, leaving out Astro's compiler,
                // which loads a native binding the same way Sätteri does.
                name: 'inline-deps-for-deno-prerender',
                enforce: 'post',
                configEnvironment(name, _config, { command }) {
                    if (name === 'prerender' || name === 'ssr') {
                        return {
                            resolve: {
                                // Sätteri `require`s a platform-specific `.node`
                                // binding, which it can't find once inlined.
                                external: ['satteri'],
                                noExternal:
                                    command === 'build'
                                        ? true
                                        : [
                                              /^@astrojs\/(?!compiler-)/,
                                              /^@preact\//,
                                              /^preact(-render-to-string)?(\/|$)/,
                                          ],
                            },
                        };
                    }
                },
            },
        ],
    },
});

export default config;
