import { builtinModules } from 'node:module';

// Turns the deno.json fields `deno publish` reads into an npm package.json, so npm ships the same package as JSR.

interface NpmDependency {
    readonly name: string;
    readonly range: string;
}

interface DependencyContext {
    // Searched in order, the way Deno resolves a member's imports before the root's.
    readonly importMaps: readonly Readonly<Record<string, string>>[];
    readonly workspaceVersions: ReadonlyMap<string, string>;
    readonly jsrToNpm: ReadonlyMap<string, string>;
}

interface ExportTarget {
    readonly types: string;
    readonly default: string;
}

interface PeerDependency {
    readonly name: string;
    // The lowest version npm users need, when it differs from the import map's range. Required for an optional peer,
    // which the package must not import.
    readonly range?: string;
    // npm then checks the range against the consumer's copy but doesn't install one on its own.
    readonly optional?: boolean;
}

interface ManifestInput {
    readonly name: string;
    readonly version: string;
    readonly description: string | undefined;
    readonly license: string;
    readonly exports: string | Readonly<Record<string, string>>;
    readonly dependencies: readonly NpmDependency[];
    // Packages to declare as peers. A required peer is imported, so the consumer's copy is used; an optional one only
    // has its version checked.
    readonly peerDependencies: readonly PeerDependency[];
    readonly repository: { readonly url: string; readonly directory: string };
}

interface NpmManifest {
    readonly name: string;
    readonly version: string;
    readonly description?: string;
    readonly license: string;
    readonly type: 'module';
    readonly exports: Readonly<Record<string, ExportTarget>>;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
    readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional: true }>>;
    readonly repository: { readonly type: 'git'; readonly url: string; readonly directory: string };
    readonly publishConfig: { readonly access: 'public' };
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const REGISTRY_SPECIFIER = /^(npm|jsr):((?:@[^/@]+\/)?[^/@]+)@([^/]+)$/;

// Deno, which runs the build, and Node disagree on some bare names (Deno's `isBuiltin` accepts `sqlite`), so a bare
// built-in name is refused rather than guessed.
const BUILTIN_NAMES: ReadonlySet<string> = new Set(builtinModules.map((name) => name.replace(/^node:/, '')));

/**
 * Returns the npm package a bare import specifier loads, or undefined for anything that is not a package. Throws for a
 * bare Node built-in name, which has to be imported with the `node:` prefix.
 */
function externalPackageOf(specifier: string): string | undefined {
    if (specifier.startsWith('.') || specifier.startsWith('/') || URL_SCHEME.test(specifier)) {
        return undefined;
    }
    const segments = specifier.split('/');
    if (BUILTIN_NAMES.has(specifier) || BUILTIN_NAMES.has(segments[0])) {
        throw new Error(`"${specifier}" names a Node built-in; import it as "node:${specifier}".`);
    }
    return specifier.startsWith('@') ? `${segments[0]}/${segments[1]}` : segments[0];
}

/** Resolves an imported package to the npm package and version range that ships it. */
function resolveDependency(packageName: string, context: DependencyContext): NpmDependency {
    const workspaceVersion = context.workspaceVersions.get(packageName);
    if (workspaceVersion !== undefined) {
        return { name: packageName, range: `^${workspaceVersion}` };
    }

    const importMap = context.importMaps.find((candidate) => Object.hasOwn(candidate, packageName));
    if (importMap === undefined) {
        throw new Error(`No import map entry for "${packageName}".`);
    }
    const target = importMap[packageName];
    const match = REGISTRY_SPECIFIER.exec(target);
    if (match === null) {
        throw new Error(
            `"${packageName}" maps to "${target}", which is not an npm: or jsr: package with a version range.`,
        );
    }

    const [, registry, name, range] = match;
    const npmName = registry === 'npm' ? name : context.jsrToNpm.get(name);
    if (npmName === undefined) {
        throw new Error(`JSR package "${name}" has no npm equivalent configured.`);
    }
    if (npmName !== packageName) {
        throw new Error(
            `"${packageName}" maps to the npm package "${npmName}", which npm installs under that name. Published ` +
                `code has to import it as "${npmName}".`,
        );
    }
    return { name: npmName, range };
}

/** Converts a deno.json `exports` field into package.json `exports` pointing at the compiled output. */
function toNpmExports(exports: string | Readonly<Record<string, string>>): Record<string, ExportTarget> {
    const entries = typeof exports === 'string' ? [['.', exports] as const] : Object.entries(exports);
    return Object.fromEntries(
        entries.map(([subpath, target]) => {
            if (subpath !== '.' && !subpath.startsWith('./')) {
                throw new Error(`Export subpath "${subpath}" must be "." or start with "./".`);
            }
            if (!target.endsWith('.ts') || target.endsWith('.d.ts')) {
                throw new Error(`Export "${subpath}" must point at a .ts source file, not "${target}".`);
            }
            const base = target.slice(0, -'.ts'.length);
            return [subpath, { types: `${base}.d.ts`, default: `${base}.js` }];
        }),
    );
}

function optionalMeta(names: readonly string[]): Record<string, { readonly optional: true }> {
    return Object.fromEntries([...names].sort().map((name) => [name, { optional: true }]));
}

function sortedRecord(dependencies: readonly NpmDependency[]): Record<string, string> {
    const sorted = [...dependencies].sort((left, right) => (left.name < right.name ? -1 : 1));
    return Object.fromEntries(sorted.map(({ name, range }) => [name, range]));
}

/** Builds the package.json for one workspace member. */
function buildManifest(input: ManifestInput): NpmManifest {
    const importedRanges = new Map(input.dependencies.map(({ name, range }) => [name, range]));
    const peerDependencies = input.peerDependencies.map(({ name, range, optional }) => {
        if (optional === true && importedRanges.has(name)) {
            throw new Error(
                `${input.name} imports "${name}", which it declares as an optional peer dependency. npm doesn't ` +
                    'install optional peers, so declare it as a dependency or a required peer.',
            );
        }
        const peerRange = range ?? importedRanges.get(name);
        if (peerRange === undefined || (optional !== true && !importedRanges.has(name))) {
            throw new Error(`${input.name} declares "${name}" as a peer dependency but never imports it.`);
        }
        return { name, range: peerRange };
    });
    const peerNames = new Set(peerDependencies.map(({ name }) => name));
    const dependencies = input.dependencies.filter(({ name }) => !peerNames.has(name));
    const optionalPeers = input.peerDependencies.filter(({ optional }) => optional === true).map(({ name }) => name);
    return {
        name: input.name,
        version: input.version,
        ...(input.description === undefined ? {} : { description: input.description }),
        license: input.license,
        type: 'module',
        exports: toNpmExports(input.exports),
        ...(dependencies.length === 0 ? {} : { dependencies: sortedRecord(dependencies) }),
        ...(peerDependencies.length === 0 ? {} : { peerDependencies: sortedRecord(peerDependencies) }),
        ...(optionalPeers.length === 0 ? {} : { peerDependenciesMeta: optionalMeta(optionalPeers) }),
        repository: { type: 'git', url: input.repository.url, directory: input.repository.directory },
        publishConfig: { access: 'public' },
    };
}

interface PublishablePackage {
    readonly manifest: Pick<NpmManifest, 'name' | 'dependencies' | 'peerDependencies'>;
}

// A package published before a workspace package it requires can't be installed until that one is published too.
function publishOrder<T extends PublishablePackage>(packages: readonly T[]): T[] {
    const byName = new Map(packages.map((entry) => [entry.manifest.name, entry]));
    const ordered: T[] = [];
    const placed = new Set<string>();
    const placing = new Set<string>();

    function place(entry: T): void {
        const { name, dependencies, peerDependencies } = entry.manifest;
        if (placed.has(name)) {
            return;
        }
        if (placing.has(name)) {
            throw new Error(`Workspace packages depend on each other in a cycle through ${name}.`);
        }
        placing.add(name);
        for (const dependency of [...Object.keys(dependencies ?? {}), ...Object.keys(peerDependencies ?? {})]) {
            const workspacePackage = byName.get(dependency);
            if (workspacePackage !== undefined) {
                place(workspacePackage);
            }
        }
        placing.delete(name);
        placed.add(name);
        ordered.push(entry);
    }

    for (const entry of packages) {
        place(entry);
    }
    return ordered;
}

interface Peer {
    readonly range: string;
    readonly optional: boolean;
}

function peersOf(manifest: NpmManifest): Map<string, Peer> {
    const { peerDependencies = {}, peerDependenciesMeta = {} } = manifest;
    return new Map(
        Object.entries(peerDependencies).map(([name, range]) => [
            name,
            { range, optional: peerDependenciesMeta[name]?.optional === true },
        ]),
    );
}

function describePeer({ range, optional }: Peer): string {
    return optional ? `${range}, optional` : range;
}

function withPeerDependencies(manifest: NpmManifest, peers: ReadonlyMap<string, Peer>): NpmManifest {
    const { repository, publishConfig, peerDependenciesMeta: _, ...rest } = manifest;
    const peerDependencies = sortedRecord([...peers].map(([name, { range }]) => ({ name, range })));
    const optionalPeers = [...peers].filter(([, { optional }]) => optional).map(([name]) => name);
    return {
        ...rest,
        peerDependencies,
        ...(optionalPeers.length === 0 ? {} : { peerDependenciesMeta: optionalMeta(optionalPeers) }),
        repository,
        publishConfig,
    };
}

// Yarn resolves a peer only from the package that depends on the peer's owner, so a workspace package has to list the
// peers of the workspace packages it depends on.
function forwardWorkspacePeers<T extends { readonly manifest: NpmManifest }>(packages: readonly T[]): T[] {
    const forwarded = new Map<string, NpmManifest>();
    for (const { manifest } of publishOrder(packages)) {
        const { dependencies = {} } = manifest;
        const ownPeers = peersOf(manifest);
        const missing = new Map<string, Peer>();
        for (const dependency of Object.keys(dependencies)) {
            const owner = forwarded.get(dependency);
            for (const [name, peer] of owner === undefined ? [] : peersOf(owner)) {
                if (name in dependencies || ownPeers.has(name)) {
                    continue;
                }
                const other = missing.get(name);
                if (other !== undefined && (other.range !== peer.range || other.optional !== peer.optional)) {
                    throw new Error(
                        `${manifest.name} depends on workspace packages that declare ${name} differently ` +
                            `(${describePeer(other)} and ${describePeer(peer)}). Declare it the same way in each.`,
                    );
                }
                missing.set(name, peer);
            }
        }
        forwarded.set(
            manifest.name,
            missing.size === 0 ? manifest : withPeerDependencies(manifest, new Map([...ownPeers, ...missing])),
        );
    }
    return packages.map((entry) => ({ ...entry, manifest: forwarded.get(entry.manifest.name) ?? entry.manifest }));
}

export type {
    DependencyContext,
    ExportTarget,
    ManifestInput,
    NpmDependency,
    NpmManifest,
    PeerDependency,
    PublishablePackage,
};
export { buildManifest, externalPackageOf, forwardWorkspacePeers, publishOrder, resolveDependency, toNpmExports };
