import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ExpectedFailure } from './failure.ts';
import { isCode, isRecord } from './guards.ts';

interface GenerationFailure {
    readonly name: string;
    readonly stage: 'construct' | 'compile';
    readonly message: string;
}

interface GenerationManifest {
    readonly generated: readonly string[];
    readonly failed: readonly GenerationFailure[];
}

const runFile = promisify(execFile);

const OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;

async function run(command: string, args: readonly string[], cwd: string): Promise<string> {
    const { stdout } = await runFile(command, args, { cwd, maxBuffer: OUTPUT_LIMIT_BYTES });
    return stdout;
}

async function runWithInput(command: string, args: readonly string[], cwd: string, input: string): Promise<string> {
    const pending = runFile(command, args, { cwd, maxBuffer: OUTPUT_LIMIT_BYTES });
    const { stdin } = pending.child;
    if (stdin === null) {
        throw new Error(`${command} has no standard input`);
    }
    // A child that exits before reading closes the pipe; its own failure, with its stderr, says more than EPIPE.
    let inputCutShort = false;
    const inputClosed = new Promise<void>((resolve, reject) => {
        stdin.on('error', (error) => {
            if (isCode(error, 'EPIPE')) {
                inputCutShort = true;
            } else {
                reject(error);
            }
        });
        stdin.on('close', () => resolve());
    });
    stdin.end(input);
    const [{ stdout }] = await Promise.all([pending, inputClosed]);
    if (inputCutShort) {
        throw new Error(`${command} exited before reading all its input`);
    }
    return stdout;
}

function nonEmptyLines(text: string): string[] {
    return text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
}

async function resolveCommit(repositoryRoot: string, ref: string): Promise<string> {
    try {
        return (await run('git', ['rev-parse', '--verify', `${ref}^{commit}`], repositoryRoot)).trim();
    } catch {
        throw new ExpectedFailure(`Unknown ref: ${ref}`);
    }
}

async function mergeBase(repositoryRoot: string, left: string, right: string): Promise<string> {
    return (await run('git', ['merge-base', left, right], repositoryRoot)).trim();
}

async function filterPublished(repositoryRoot: string, paths: readonly string[]): Promise<string[]> {
    const script = join(repositoryRoot, 'bin', 'published-changes.ts');
    const output = await runWithInput('deno', ['run', '--allow-read', script], repositoryRoot, paths.join('\n'));
    return nonEmptyLines(output);
}

async function changedPublishedFiles(repositoryRoot: string, from: string, to: string): Promise<string[]> {
    // Without -z, git quotes a non-ASCII name, and the filter doesn't recognise the quoted form.
    const changed = await run('git', ['diff', '--name-only', '-z', `${from}...${to}`], repositoryRoot);
    return filterPublished(
        repositoryRoot,
        changed.split('\0').filter((path) => path.length > 0),
    );
}

function porcelainPaths(output: string): string[] {
    const entries = output.split('\0').filter((entry) => entry.length > 0);
    const paths: string[] = [];
    for (let index = 0; index < entries.length; index++) {
        const status = entries[index].slice(0, 2);
        paths.push(entries[index].slice(3));
        if (/[RC]/.test(status)) {
            index++;
            paths.push(entries[index]);
        }
    }
    return paths;
}

async function uncommittedPublishedFiles(repositoryRoot: string): Promise<string[]> {
    const status = await run('git', ['status', '--porcelain', '-z'], repositoryRoot);
    return filterPublished(repositoryRoot, porcelainPaths(status));
}

async function addWorktree(repositoryRoot: string, commit: string, folder: string): Promise<void> {
    await run('git', ['worktree', 'add', '--detach', folder, commit], repositoryRoot);
}

async function removeWorktree(repositoryRoot: string, folder: string): Promise<void> {
    await run('git', ['worktree', 'remove', '--force', folder], repositoryRoot);
}

async function assertHasNpmBuild(worktree: string, commit: string): Promise<void> {
    const config: unknown = JSON.parse(await readFile(join(worktree, 'deno.json'), 'utf8'));
    const tasks = isRecord(config) ? config.tasks : undefined;
    if (!isRecord(tasks) || tasks['npm:build'] === undefined) {
        throw new ExpectedFailure(`${commit} predates the npm build (b2a80df, 2026-12-10)`);
    }
}

async function buildPackages(worktree: string): Promise<void> {
    await run('deno', ['task', 'npm:build'], worktree);
}

function peerInstallSpecs(manifests: readonly unknown[]): string[] {
    const specs = new Set<string>();
    for (const manifest of manifests) {
        if (!isRecord(manifest)) {
            throw new Error('A package manifest is not an object');
        }
        const peers = manifest.peerDependencies ?? {};
        if (!isRecord(peers)) {
            throw new Error('peerDependencies is not an object');
        }
        for (const [name, range] of Object.entries(peers)) {
            if (typeof range !== 'string') {
                throw new Error(`Peer ${name} has no version range`);
            }
            if (!name.startsWith('@paseri/')) {
                specs.add(`${name}@${range}`);
            }
        }
    }
    return [...specs];
}

async function readManifest(packageFolder: string): Promise<unknown> {
    return JSON.parse(await readFile(join(packageFolder, 'package.json'), 'utf8'));
}

function isNotTestFile(path: string): boolean {
    return !path.endsWith('.test.ts');
}

async function installRef(worktree: string, installFolder: string, suiteFolder: string): Promise<void> {
    const packageFolders = [
        join(worktree, 'dist', 'npm', 'paseri-lib'),
        join(worktree, 'dist', 'npm', 'paseri-compiler'),
    ];
    const peers = peerInstallSpecs(await Promise.all(packageFolders.map(readManifest)));

    await mkdir(installFolder, { recursive: true });
    await writeFile(
        join(installFolder, 'package.json'),
        `${JSON.stringify({ private: true, type: 'module' }, null, 4)}\n`,
    );
    await writeFile(join(installFolder, '.npmrc'), 'install-links=true\n');
    await run('npm', ['install', '--install-links', ...packageFolders, ...peers], installFolder);

    for (const folder of ['harness', 'cases']) {
        await cp(join(suiteFolder, folder), join(installFolder, folder), { recursive: true, filter: isNotTestFile });
    }
}

function isGenerationFailure(value: unknown): value is GenerationFailure {
    return (
        isRecord(value) &&
        typeof value.name === 'string' &&
        (value.stage === 'construct' || value.stage === 'compile') &&
        typeof value.message === 'string'
    );
}

function isGenerationManifest(value: unknown): value is GenerationManifest {
    return (
        isRecord(value) &&
        Array.isArray(value.generated) &&
        value.generated.every((name) => typeof name === 'string') &&
        Array.isArray(value.failed) &&
        value.failed.every(isGenerationFailure)
    );
}

async function generateCompiled(
    installFolder: string,
    nodeBinary: string,
    outputFolder: string,
): Promise<GenerationManifest> {
    await run(nodeBinary, [join('harness', 'generate.ts'), outputFolder], installFolder);
    const manifest: unknown = JSON.parse(await readFile(resolve(installFolder, outputFolder, 'manifest.json'), 'utf8'));
    if (!isGenerationManifest(manifest)) {
        throw new Error(`Malformed generation manifest in ${outputFolder}`);
    }
    return manifest;
}

async function assertSameGeneratedOutput(first: string, second: string): Promise<void> {
    const names = new Set([...(await readdir(first)), ...(await readdir(second))]);
    const differing: string[] = [];
    for (const name of [...names].sort()) {
        const [left, right] = await Promise.all([
            readFile(join(first, name)).catch(() => undefined),
            readFile(join(second, name)).catch(() => undefined),
        ]);
        if (left === undefined || right === undefined || !left.equals(right)) {
            differing.push(name);
        }
    }
    if (differing.length > 0) {
        throw new Error(`Generated output differs between ${first} and ${second}: ${differing.join(', ')}`);
    }
}

export {
    addWorktree,
    assertHasNpmBuild,
    assertSameGeneratedOutput,
    buildPackages,
    changedPublishedFiles,
    type GenerationFailure,
    type GenerationManifest,
    generateCompiled,
    installRef,
    mergeBase,
    peerInstallSpecs,
    porcelainPaths,
    removeWorktree,
    resolveCommit,
    runWithInput,
    uncommittedPublishedFiles,
};
