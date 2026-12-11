// Installs the packages built by build-npm.ts into a scratch project the way a consumer would, then loads every export
// in Node and type-checks every export's declarations with `exactOptionalPropertyTypes`, which Paseri requires. It does
// this twice: with the newest dependencies, and with the lowest published version of each peer outside the workspace.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { NpmManifest } from './lib/npm-manifest.ts';
import { listPublishableMembers } from './lib/workspace.ts';

// Vite's declarations reference Node's types, so a strict check needs them.
const NODE_TYPES = '@types/node@^26';

const rootUrl = new URL('../', import.meta.url);
const outputRoot = fileURLToPath(new URL('dist/npm/', rootUrl));
const execFileAsync = promisify(execFile);

async function run(cwd: string, command: string, args: readonly string[]): Promise<string> {
    try {
        const { stdout } = await execFileAsync(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
        return stdout;
    } catch (error) {
        const output = error instanceof Error && 'stdout' in error ? `\n${String(error.stdout)}` : '';
        throw new Error(`\`${command} ${args.join(' ')}\` failed.${output}`, { cause: error });
    }
}

async function lowestVersions(cwd: string, peers: ReadonlyMap<string, string>): Promise<string[]> {
    const specifiers: string[] = [];
    for (const [name, range] of peers) {
        const output: unknown = JSON.parse(await run(cwd, 'npm', ['view', `${name}@${range}`, 'version', '--json']));
        const versions = [output].flat().filter((version): version is string => typeof version === 'string');
        const [lowest] = versions.sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
        if (lowest === undefined) {
            throw new Error(`No published version of ${name} satisfies ${range}.`);
        }
        specifiers.push(`${name}@${lowest}`);
    }
    return specifiers;
}

async function checkConsumer(
    project: string,
    tarballs: readonly string[],
    specifiers: readonly string[],
    extraPackages: readonly string[],
): Promise<void> {
    await mkdir(project);
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    await run(project, 'npm', [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        ...tarballs,
        NODE_TYPES,
        ...extraPackages,
    ]);

    const imports = specifiers.map((specifier, index) => `import * as export${index} from '${specifier}';`);
    const names = specifiers.map((_, index) => `export${index}`).join(', ');
    await writeFile(join(project, 'consumer.ts'), `${imports.join('\n')}\n\nexport { ${names} };\n`);
    await writeFile(join(project, 'consumer.mjs'), `${imports.join('\n')}\n`);
    await run(project, 'node', ['consumer.mjs']);

    const tscArgs = [
        join('node_modules', 'typescript', 'bin', 'tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'esnext',
        '--module',
        'nodenext',
        '--lib',
        'esnext,esnext.temporal,dom',
        '--types',
        'node',
        '--exactOptionalPropertyTypes',
        'consumer.ts',
    ];
    await run(project, 'node', tscArgs);
}

async function main(): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'paseri-npm-check-'));
    try {
        const manifests: NpmManifest[] = [];
        const tarballs: string[] = [];
        for (const member of await listPublishableMembers(rootUrl)) {
            const packagePath = join(outputRoot, member.dir);
            manifests.push(JSON.parse(await readFile(join(packagePath, 'package.json'), 'utf8')) as NpmManifest);
            const [packed] = JSON.parse(await run(root, 'npm', ['pack', packagePath, '--json'])) as {
                filename: string;
            }[];
            tarballs.push(join(root, packed.filename));
        }
        const specifiers = manifests.flatMap(({ name, exports }) =>
            Object.keys(exports).map((subpath) => (subpath === '.' ? name : `${name}${subpath.slice(1)}`)),
        );
        const workspaceNames = new Set(manifests.map(({ name }) => name));
        const outsidePeers = new Map(
            manifests
                .flatMap(({ peerDependencies = {} }) => Object.entries(peerDependencies))
                .filter(([name]) => !workspaceNames.has(name)),
        );
        // npm doesn't install an optional peer on its own, so the newest consumer asks for one, at the newest version
        // its range allows.
        const optionalPeers = [...outsidePeers]
            .filter(([name]) =>
                manifests.some(({ peerDependenciesMeta = {} }) => peerDependenciesMeta[name]?.optional === true),
            )
            .map(([name, range]) => `${name}@${range}`);

        await checkConsumer(join(root, 'newest'), tarballs, specifiers, optionalPeers);
        console.log(`Loaded ${specifiers.length} exports in Node: ${specifiers.join(', ')}`);
        console.log('Type-checked every export with exactOptionalPropertyTypes.');

        const lowest = await lowestVersions(root, outsidePeers);
        await checkConsumer(join(root, 'lowest'), tarballs, specifiers, lowest);
        console.log(`Loaded and type-checked them again with the lowest peer versions: ${lowest.join(', ')}`);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

await main();
