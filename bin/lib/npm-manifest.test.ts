import { builtinModules } from 'node:module';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import {
    buildManifest,
    type DependencyContext,
    externalPackageOf,
    forwardWorkspacePeers,
    type NpmManifest,
    publishOrder,
    resolveDependency,
    toNpmExports,
} from './npm-manifest.ts';

const segment = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,12}$/);
// The runtime's own list of built-ins, including the ones Node only loads with the `node:` prefix.
const builtinNames = [...new Set(builtinModules.map((name) => name.replace(/^node:/, '')))];
const subpath = fc.array(segment, { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'));
const scopedName = fc.tuple(segment, segment).map(([scope, name]) => `@${scope}/${name}`);

describe('externalPackageOf', () => {
    it('returns the package name of a scoped specifier, with or without a subpath', () => {
        fc.assert(
            fc.property(segment, segment, fc.option(subpath, { nil: undefined }), (scope, name, rest) => {
                const specifier = rest === undefined ? `@${scope}/${name}` : `@${scope}/${name}/${rest}`;
                expect(externalPackageOf(specifier)).toBe(`@${scope}/${name}`);
            }),
        );
    });

    it('returns the package name of an unscoped specifier, with or without a subpath', () => {
        // `segment` can generate a Node built-in name such as `fs`, which is refused.
        fc.assert(
            fc.property(
                segment.filter((name) => !builtinNames.includes(name)),
                fc.option(subpath, { nil: undefined }),
                (name, rest) => {
                    const specifier = rest === undefined ? name : `${name}/${rest}`;
                    expect(externalPackageOf(specifier)).toBe(name);
                },
            ),
        );
    });

    it('ignores relative, absolute, URL and node: specifiers', () => {
        for (const specifier of ['./a.js', '../a.js', '/a.js', 'node:fs', 'node:sqlite', 'https://example.com/a.js']) {
            expect(externalPackageOf(specifier)).toBeUndefined();
        }
    });

    it('refuses a bare Node built-in name, with or without a subpath', () => {
        fc.assert(
            fc.property(fc.constantFrom(...builtinNames), fc.option(subpath, { nil: undefined }), (name, rest) => {
                const specifier = rest === undefined ? name : `${name}/${rest}`;
                expect(() => externalPackageOf(specifier)).toThrow(/node:/);
            }),
        );
        expect(() => externalPackageOf('sqlite')).toThrow(/node:sqlite/);
    });
});

describe('resolveDependency', () => {
    const packageName = fc.oneof(segment, scopedName);
    const version = fc
        .tuple(fc.nat(99), fc.nat(99), fc.nat(99), fc.option(fc.constantFrom('-beta.1', '-rc.0'), { nil: '' }))
        .map(([major, minor, patch, prerelease]) => `${major}.${minor}.${patch}${prerelease}`);
    const range = fc.oneof(
        fc.tuple(fc.constantFrom('^', '~', '>=', ''), version).map(([operator, base]) => `${operator}${base}`),
        fc.tuple(version, version).map(([lower, upper]) => `>=${lower} <${upper}`),
    );
    const noMaps: DependencyContext = { importMaps: [], workspaceVersions: new Map(), jsrToNpm: new Map() };

    it('depends on a workspace member at a caret range of its current version', () => {
        fc.assert(
            fc.property(packageName, version, (name, current) => {
                const context = { ...noMaps, workspaceVersions: new Map([[name, current]]) };
                expect(resolveDependency(name, context)).toEqual({ name, range: `^${current}` });
            }),
        );
    });

    it('takes the name and range of an npm: specifier from the first import map that maps it', () => {
        fc.assert(
            fc.property(packageName, range, range, (name, first, later) => {
                const context = {
                    ...noMaps,
                    importMaps: [{}, { [name]: `npm:${name}@${first}` }, { [name]: `npm:${name}@${later}` }],
                };
                expect(resolveDependency(name, context)).toEqual({ name, range: first });
            }),
        );
    });

    it('maps a jsr: specifier to its configured npm package, keeping the range', () => {
        fc.assert(
            fc.property(packageName, scopedName, range, (name, jsrName, jsrRange) => {
                const context = {
                    ...noMaps,
                    importMaps: [{ [name]: `jsr:${jsrName}@${jsrRange}` }],
                    jsrToNpm: new Map([[jsrName, name]]),
                };
                expect(resolveDependency(name, context)).toEqual({ name, range: jsrRange });
            }),
        );
    });

    it('throws for a jsr: package with no npm equivalent', () => {
        const context = { ...noMaps, importMaps: [{ '@standard-schema/spec': 'jsr:@standard-schema/spec@^1.1.0' }] };
        expect(() => resolveDependency('@standard-schema/spec', context)).toThrow(/no npm equivalent/);
    });

    it('throws for an import map entry without a version range', () => {
        expect(() => resolveDependency('bare', { ...noMaps, importMaps: [{ bare: 'npm:bare' }] })).toThrow(
            /version range/,
        );
    });

    it('throws for a package no import map maps, including Object.prototype keys', () => {
        const context = { ...noMaps, importMaps: [{ typescript: 'npm:typescript@^6.0.3' }] };
        expect(() => resolveDependency('left-pad', context)).toThrow(/No import map entry/);
        expect(() => resolveDependency('constructor', context)).toThrow(/No import map entry/);
    });

    it('throws when the imported name differs from the npm package it resolves to', () => {
        fc.assert(
            fc.property(segment, segment, fc.boolean(), (imported, target, viaJsr) => {
                fc.pre(imported !== target);
                const aliased = {
                    importMaps: [{ [imported]: viaJsr ? `jsr:@jsr/${target}@^1.0.0` : `npm:${target}@^1.0.0` }],
                    workspaceVersions: new Map<string, string>(),
                    jsrToNpm: new Map([[`@jsr/${target}`, target]]),
                };
                expect(() => resolveDependency(imported, aliased)).toThrow(/import it as/);
            }),
        );
    });
});

describe('toNpmExports', () => {
    // A stem ending in `.d` would name a declaration file, which is not a source.
    const sourcePath = subpath.filter((path) => !path.endsWith('.d'));
    const exportKey = fc.oneof(
        fc.constant('.'),
        subpath.map((path) => `./${path}`),
    );

    it('maps a string export to the package root', () => {
        fc.assert(
            fc.property(sourcePath, (path) => {
                expect(toNpmExports(`./${path}.ts`)).toEqual({
                    '.': { types: `./${path}.d.ts`, default: `./${path}.js` },
                });
            }),
        );
    });

    it('maps every subpath to the .d.ts and .js files tsc emits for its source, types first', () => {
        const entries = fc.uniqueArray(fc.tuple(exportKey, sourcePath), {
            selector: ([key]) => key,
            minLength: 1,
            maxLength: 5,
        });
        fc.assert(
            fc.property(entries, (pairs) => {
                const exports = toNpmExports(Object.fromEntries(pairs.map(([key, path]) => [key, `./${path}.ts`])));
                expect(exports).toEqual(
                    Object.fromEntries(
                        pairs.map(([key, path]) => [key, { types: `./${path}.d.ts`, default: `./${path}.js` }]),
                    ),
                );
                // TypeScript resolves conditions in order and requires `types` before `default`.
                for (const target of Object.values(exports)) {
                    expect(Object.keys(target)).toEqual(['types', 'default']);
                }
            }),
        );
    });

    it('throws for an export that is not a .ts source file', () => {
        const extension = fc.constantFrom('js', 'mjs', 'mts', 'cts', 'tsx', 'json', 'd.ts', 'd.mts');
        fc.assert(
            fc.property(subpath, extension, fc.boolean(), (path, ending, asString) => {
                const target = `./${path}.${ending}`;
                expect(() => toNpmExports(asString ? target : { '.': target })).toThrow(/\.ts source/);
            }),
        );
    });

    it('throws for a subpath that is not "." and does not start with "./"', () => {
        const invalidKey = fc.oneof(
            segment,
            segment.map((name) => `.${name}`),
            subpath.map((path) => `/${path}`),
            subpath.map((path) => `../${path}`),
        );
        fc.assert(
            fc.property(invalidKey, sourcePath, (key, path) => {
                expect(() => toNpmExports({ [key]: `./${path}.ts` })).toThrow(/subpath/);
            }),
        );
    });
});

describe('buildManifest', () => {
    const input = {
        peerDependencies: [],
        name: '@paseri/compiler',
        version: '0.7.7',
        description: 'Ahead-of-time compiler for Paseri schemas.',
        license: 'MIT',
        exports: './src/index.ts',
        dependencies: [
            { name: 'typescript', range: '^6.0.3' },
            { name: '@paseri/paseri', range: '^1.9.7' },
        ],
        repository: { url: 'git+https://github.com/vbudovski/paseri.git', directory: 'paseri-compiler' },
    };

    it('writes a public ES module package with sorted dependencies', () => {
        const manifest = buildManifest(input);
        expect(manifest).toEqual({
            name: '@paseri/compiler',
            version: '0.7.7',
            description: 'Ahead-of-time compiler for Paseri schemas.',
            license: 'MIT',
            type: 'module',
            exports: { '.': { types: './src/index.d.ts', default: './src/index.js' } },
            dependencies: { '@paseri/paseri': '^1.9.7', typescript: '^6.0.3' },
            repository: {
                type: 'git',
                url: 'git+https://github.com/vbudovski/paseri.git',
                directory: 'paseri-compiler',
            },
            publishConfig: { access: 'public' },
        });
        expect(Object.keys(manifest.dependencies ?? {})).toEqual(['@paseri/paseri', 'typescript']);
    });

    it('omits description and dependencies when there are none', () => {
        const manifest = buildManifest({ ...input, description: undefined, dependencies: [] });
        expect('description' in manifest).toBe(false);
        expect('dependencies' in manifest).toBe(false);
        expect('peerDependencies' in manifest).toBe(false);
    });

    it('declares the listed packages as peer dependencies instead of dependencies', () => {
        const manifest = buildManifest({ ...input, peerDependencies: [{ name: '@paseri/paseri' }] });
        expect(manifest.dependencies).toEqual({ typescript: '^6.0.3' });
        expect(manifest.peerDependencies).toEqual({ '@paseri/paseri': '^1.9.7' });
        expect('peerDependenciesMeta' in manifest).toBe(false);
    });

    it('throws when a peer dependency is never imported and gives no range of its own', () => {
        expect(() => buildManifest({ ...input, peerDependencies: [{ name: 'vite' }] })).toThrow(/never imports/);
    });

    it('throws when a required peer is never imported, even with a range of its own', () => {
        expect(() => buildManifest({ ...input, peerDependencies: [{ name: 'vite', range: '^8.0.0' }] })).toThrow(
            /never imports/,
        );
    });

    it('throws when a package imports a peer it declares as optional, which npm would not install', () => {
        expect(() =>
            buildManifest({
                ...input,
                peerDependencies: [{ name: 'typescript', range: '^6.0.3 || ^7.0.0', optional: true }],
            }),
        ).toThrow(/imports "typescript", which it declares as an optional peer/);
    });

    it('declares an optional peer it does not import when the peer gives its own range', () => {
        const manifest = buildManifest({
            ...input,
            dependencies: [{ name: '@typescript/typescript6', range: '^6.0.2' }],
            peerDependencies: [{ name: 'typescript', range: '^6.0.3 || ^7.0.0', optional: true }],
        });
        expect(manifest.dependencies).toEqual({ '@typescript/typescript6': '^6.0.2' });
        expect(manifest.peerDependencies).toEqual({ typescript: '^6.0.3 || ^7.0.0' });
        expect(manifest.peerDependenciesMeta).toEqual({ typescript: { optional: true } });
        expect(Object.keys(manifest)).toEqual([
            'name',
            'version',
            'description',
            'license',
            'type',
            'exports',
            'dependencies',
            'peerDependencies',
            'peerDependenciesMeta',
            'repository',
            'publishConfig',
        ]);
    });

    it("uses a peer's own range instead of the import map's", () => {
        const manifest = buildManifest({ ...input, peerDependencies: [{ name: '@paseri/paseri', range: '^1.0.0' }] });
        expect(manifest.peerDependencies).toEqual({ '@paseri/paseri': '^1.0.0' });
    });
});

describe('publishOrder', () => {
    const packageName = (index: number): string => `@scope/package-${index}`;
    const asRecord = (names: readonly string[]): Record<string, string> =>
        Object.fromEntries(names.map((name) => [name, '^1.0.0']));
    const shuffledIndices = (count: number) =>
        fc.shuffledSubarray(
            Array.from({ length: count }, (_, index) => index),
            { minLength: count },
        );

    // Each package may depend on, or peer with, any package before it, so the workspace has no cycle.
    const workspace = fc.integer({ min: 1, max: 6 }).chain((count) =>
        fc.tuple(
            fc.tuple(
                ...Array.from({ length: count }, (_, index) => {
                    const earlier = Array.from({ length: index }, (_, earlierIndex) => packageName(earlierIndex));
                    return fc.record({
                        dependencies: fc.subarray(earlier),
                        peers: fc.subarray(earlier),
                        external: fc.subarray(['typescript', 'vite']),
                    });
                }),
            ),
            shuffledIndices(count),
        ),
    );

    it('places each package after every workspace package it depends on or peers with', () => {
        fc.assert(
            fc.property(workspace, ([edges, order]) => {
                const packages = edges.map(({ dependencies, peers, external }, index) => ({
                    manifest: {
                        name: packageName(index),
                        dependencies: asRecord([...dependencies, ...external]),
                        peerDependencies: asRecord(peers),
                    },
                }));
                const input = order.map((index) => packages[index]);

                const result = publishOrder(input);

                expect(result).toHaveLength(input.length);
                expect(new Set(result)).toEqual(new Set(input));
                const position = new Map(result.map(({ manifest }, index) => [manifest.name, index]));
                for (const [index, { dependencies, peers }] of edges.entries()) {
                    for (const name of [...dependencies, ...peers]) {
                        expect(position.get(name)).toBeLessThan(position.get(packageName(index)) ?? -1);
                    }
                }
            }),
        );
    });

    it('throws when workspace packages depend on each other in a cycle', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 5 }).chain(shuffledIndices), (order) => {
                const ring = order.map((index) => ({
                    manifest: {
                        name: packageName(index),
                        peerDependencies: asRecord([packageName((index + 1) % order.length)]),
                    },
                }));
                expect(() => publishOrder(ring)).toThrow(/cycle/);
            }),
        );
    });
});

describe('forwardWorkspacePeers', () => {
    const packageName = (index: number): string => `@scope/package-${index}`;
    const manifestOf = (
        name: string,
        dependencies: Readonly<Record<string, string>>,
        peerDependencies: Readonly<Record<string, string>>,
    ): NpmManifest => ({
        name,
        version: '1.0.0',
        license: 'MIT',
        type: 'module',
        exports: { '.': { types: './index.d.ts', default: './index.js' } },
        dependencies,
        peerDependencies,
        ...('react' in peerDependencies ? { peerDependenciesMeta: { react: { optional: true } } } : {}),
        repository: { type: 'git', url: 'git+https://example.com/repo.git', directory: name },
        publishConfig: { access: 'public' },
    });

    // Each package may depend on or peer with packages before it and packages outside the workspace, but never lists
    // one name as both, as buildManifest guarantees. Every peer of a name shares one range, and react is optional
    // wherever it is a peer, so no two dependencies pass on conflicting declarations; dependency ranges vary per
    // package.
    const workspace = fc.integer({ min: 1, max: 6 }).chain((count) =>
        fc.tuple(
            ...Array.from({ length: count }, (_, index) => {
                const candidates = [
                    ...Array.from({ length: index }, (_, earlierIndex) => packageName(earlierIndex)),
                    'react',
                    'vite',
                ];
                return fc
                    .tuple(fc.subarray(candidates), fc.subarray(candidates), fc.constantFrom('^1.0.0', '^2.0.0'))
                    .map(([dependencies, peers, range]) =>
                        manifestOf(
                            packageName(index),
                            Object.fromEntries(dependencies.map((name) => [name, range])),
                            Object.fromEntries(
                                peers
                                    .filter((name) => !dependencies.includes(name))
                                    .map((name) => [name, `^${name.length}.0.0`]),
                            ),
                        ),
                    );
            }),
        ),
    );

    it('lists every peer of the workspace packages a package depends on, and nothing else', () => {
        fc.assert(
            fc.property(workspace, (manifests) => {
                const result = forwardWorkspacePeers(manifests.map((manifest) => ({ manifest }))).map(
                    ({ manifest }) => manifest,
                );
                const byName = new Map(result.map((manifest) => [manifest.name, manifest]));

                for (const [index, manifest] of result.entries()) {
                    const input = manifests[index];
                    expect(manifest.name).toBe(input?.name);
                    expect(manifest.dependencies).toEqual(input?.dependencies);
                    const inherited = Object.keys(manifest.dependencies ?? {}).flatMap((dependency) =>
                        Object.entries(byName.get(dependency)?.peerDependencies ?? {}),
                    );
                    for (const [name, range] of inherited) {
                        const own = input?.dependencies?.[name] ?? input?.peerDependencies?.[name];
                        expect(manifest.dependencies?.[name] ?? manifest.peerDependencies?.[name]).toBe(own ?? range);
                    }
                    const allowed = new Set([
                        ...Object.keys(input?.peerDependencies ?? {}),
                        ...inherited.map(([name]) => name),
                    ]);
                    for (const name of Object.keys(manifest.peerDependencies ?? {})) {
                        expect(allowed.has(name)).toBe(true);
                        expect(manifest.peerDependenciesMeta?.[name]?.optional === true).toBe(name === 'react');
                    }
                    for (const name of Object.keys(manifest.peerDependenciesMeta ?? {})) {
                        expect(name in (manifest.peerDependencies ?? {})).toBe(true);
                    }
                }
            }),
        );
    });

    it("passes the compiler's Paseri peer on to the Vite plugin, keeping the manifest's key order", () => {
        const compiler = manifestOf('@paseri/compiler', { typescript: '^6.0.3' }, { '@paseri/paseri': '^1.9.7' });
        const plugin = manifestOf('@paseri/vite-plugin', { '@paseri/compiler': '^0.7.7' }, { vite: '^8.3.4' });

        const [, result] = forwardWorkspacePeers([{ manifest: compiler }, { manifest: plugin }]);

        expect(result?.manifest.peerDependencies).toEqual({ '@paseri/paseri': '^1.9.7', vite: '^8.3.4' });
        expect(Object.keys(result?.manifest.peerDependencies ?? {})).toEqual(['@paseri/paseri', 'vite']);
        expect(Object.keys(result?.manifest ?? {})).toEqual(Object.keys(plugin));
    });

    it("passes the compiler's optional TypeScript peer on to the Vite plugin as optional", () => {
        const compiler = {
            ...manifestOf(
                '@paseri/compiler',
                { '@typescript/typescript6': '^6.0.2' },
                { '@paseri/paseri': '^1.10.0', typescript: '^6.0.3 || ^7.0.0' },
            ),
            peerDependenciesMeta: { typescript: { optional: true } },
        } as const;
        const plugin = manifestOf('@paseri/vite-plugin', { '@paseri/compiler': '^0.8.0' }, { vite: '^8.0.0' });

        const [, result] = forwardWorkspacePeers([{ manifest: compiler }, { manifest: plugin }]);

        expect(result?.manifest.peerDependencies).toEqual({
            '@paseri/paseri': '^1.10.0',
            typescript: '^6.0.3 || ^7.0.0',
            vite: '^8.0.0',
        });
        expect(result?.manifest.peerDependenciesMeta).toEqual({ typescript: { optional: true } });
        expect(Object.keys(result?.manifest ?? {})).toEqual([
            'name',
            'version',
            'license',
            'type',
            'exports',
            'dependencies',
            'peerDependencies',
            'peerDependenciesMeta',
            'repository',
            'publishConfig',
        ]);
    });

    it('throws when two workspace dependencies pass on one peer at different ranges', () => {
        const first = manifestOf('@scope/first', {}, { vite: '^7.0.0' });
        const second = manifestOf('@scope/second', {}, { vite: '^8.0.0' });
        const both = manifestOf('@scope/both', { '@scope/first': '^1.0.0', '@scope/second': '^1.0.0' }, {});

        expect(() => forwardWorkspacePeers([{ manifest: first }, { manifest: second }, { manifest: both }])).toThrow(
            /declare vite differently/,
        );
    });

    it('throws when one workspace dependency passes on a peer as optional and another as required', () => {
        const first = manifestOf('@scope/first', {}, { vite: '^8.0.0' });
        const second = {
            ...manifestOf('@scope/second', {}, { vite: '^8.0.0' }),
            peerDependenciesMeta: { vite: { optional: true } },
        } as const;
        const both = manifestOf('@scope/both', { '@scope/first': '^1.0.0', '@scope/second': '^1.0.0' }, {});

        expect(() => forwardWorkspacePeers([{ manifest: first }, { manifest: second }, { manifest: both }])).toThrow(
            /declare vite differently/,
        );
    });
});
