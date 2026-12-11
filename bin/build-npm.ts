// Builds an npm package for each JSR-publishable workspace member into dist/npm/<dir>/. It compiles the same files
// `deno publish` ships and reads the same deno.json fields, so npm and JSR get the same package at the same version.

import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import {
    buildManifest,
    externalPackageOf,
    forwardWorkspacePeers,
    type NpmManifest,
    type PeerDependency,
    resolveDependency,
} from './lib/npm-manifest.ts';
import { listPublishableMembers, type PublishableMember, publishedChanges, readJson } from './lib/workspace.ts';

const REPOSITORY_URL = 'git+https://github.com/vbudovski/paseri.git';
// JSR packages we import, mapped to the npm package that ships the same code.
const JSR_TO_NPM = new Map([['@standard-schema/spec', '@standard-schema/spec']]);
// Peer dependencies on npm, which JSR cannot express. A range is kept apart from the import map, whose floor
// Dependabot raises with every bump; check-npm-packages.ts tests its lowest version.
// The parser comes from @typescript/typescript6; the optional typescript peer makes npm refuse a project on TypeScript
// 5 or older, whose types can't read Paseri's declarations.
const TYPESCRIPT_PEER: PeerDependency = { name: 'typescript', range: '^6.0.2 || ^7.0.0', optional: true };
const PEER_DEPENDENCIES: ReadonlyMap<string, readonly PeerDependency[]> = new Map([
    ['@paseri/paseri', [TYPESCRIPT_PEER]],
    ['@paseri/compiler', [{ name: '@paseri/paseri' }, TYPESCRIPT_PEER]],
    ['@paseri/vite-plugin', [{ name: 'vite', range: '^8.0.0' }]],
]);

interface MemberConfig {
    readonly description?: string;
    readonly license: string;
    readonly exports: string | Record<string, string>;
    readonly imports?: Record<string, string>;
}

const rootUrl = new URL('../', import.meta.url);
const rootPath = fileURLToPath(rootUrl);
const outputRoot = join(rootPath, 'dist', 'npm');
const execFileAsync = promisify(execFile);

const formatHost: ts.FormatDiagnosticsHost = {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => rootPath,
    getNewLine: () => '\n',
};

// Type-checking is `deno check`'s job; `isolatedDeclarations` lets declarations be emitted without it.
function compilerOptions(memberPath: string, outputPath: string): ts.CompilerOptions {
    return {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noResolve: true,
        noCheck: true,
        isolatedModules: true,
        isolatedDeclarations: true,
        declaration: true,
        allowImportingTsExtensions: true,
        rewriteRelativeImportExtensions: true,
        rootDir: memberPath,
        outDir: outputPath,
        types: [],
        newLine: ts.NewLineKind.LineFeed,
    };
}

// Tracked files only: `deno publish` also leaves out what git ignores.
async function trackedFiles(directory: string): Promise<string[]> {
    const { stdout } = await execFileAsync('git', ['ls-files', '-z', '--', directory], {
        cwd: rootPath,
        maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.split('\0').filter((path) => path !== '');
}

async function emittedFiles(outputPath: string): Promise<string[]> {
    const entries = await readdir(outputPath, { recursive: true, withFileTypes: true });
    return entries
        .filter((entry) => entry.isFile() && /\.(js|d\.ts)$/.test(entry.name))
        .map((entry) => join(entry.parentPath, entry.name));
}

async function importedPackages(outputPath: string): Promise<Set<string>> {
    const packages = new Set<string>();
    for (const file of await emittedFiles(outputPath)) {
        const { importedFiles } = ts.preProcessFile(await readFile(file, 'utf8'), true, true);
        for (const { fileName } of importedFiles) {
            const packageName = externalPackageOf(fileName);
            if (packageName !== undefined) {
                packages.add(packageName);
            }
        }
    }
    return packages;
}

interface BuiltPackage {
    readonly outputPath: string;
    readonly manifest: NpmManifest;
}

async function buildMember(
    member: PublishableMember,
    workspaceVersions: ReadonlyMap<string, string>,
    rootImports: Readonly<Record<string, string>>,
): Promise<BuiltPackage> {
    const config = await readJson<MemberConfig>(member.denoJsonUrl);
    const memberPath = join(rootPath, member.dir);
    const outputPath = join(outputRoot, member.dir);
    const published = await publishedChanges(rootUrl, await trackedFiles(member.dir));

    const sources = published.filter((path) => path.endsWith('.ts')).map((path) => join(rootPath, path));
    const program = ts.createProgram({ rootNames: sources, options: compilerOptions(memberPath, outputPath) });
    const result = program.emit();
    const diagnostics = [
        ...program.getOptionsDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...result.diagnostics,
    ];
    if (result.emitSkipped || diagnostics.length > 0) {
        throw new Error(`Compiling ${member.name} failed:\n${ts.formatDiagnostics(diagnostics, formatHost)}`);
    }

    for (const asset of published.filter((path) => !path.endsWith('.ts'))) {
        const target = join(outputRoot, asset);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(rootPath, asset), target);
    }

    const context = {
        importMaps: [config.imports ?? {}, rootImports],
        workspaceVersions,
        jsrToNpm: JSR_TO_NPM,
    };
    const imported = [...(await importedPackages(outputPath))].filter((name) => name !== member.name);
    const manifest = buildManifest({
        name: member.name,
        version: member.version,
        description: config.description,
        license: config.license,
        exports: config.exports,
        dependencies: imported.map((name) => resolveDependency(name, context)),
        peerDependencies: PEER_DEPENDENCIES.get(member.name) ?? [],
        repository: { url: REPOSITORY_URL, directory: member.dir },
    });
    return { outputPath, manifest };
}

async function main(): Promise<void> {
    const members = await listPublishableMembers(rootUrl);
    const { imports = {} } = await readJson<{ imports?: Record<string, string> }>(new URL('deno.json', rootUrl));
    const workspaceVersions = new Map(members.map((member) => [member.name, member.version]));

    await rm(outputRoot, { recursive: true, force: true });
    const built: BuiltPackage[] = [];
    for (const member of members) {
        built.push(await buildMember(member, workspaceVersions, imports));
    }
    for (const { outputPath, manifest } of forwardWorkspacePeers(built)) {
        await writeFile(join(outputPath, 'package.json'), `${JSON.stringify(manifest, null, 4)}\n`);
        console.log(`Built ${manifest.name}@${manifest.version} in ${relative(rootPath, outputPath)}`);
    }
}

await main();
