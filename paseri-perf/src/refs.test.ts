import { execFile } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import type { Clone } from '../test/clone.ts';
import { cloneCheckout } from '../test/clone.ts';
import {
    addWorktree,
    assertHasNpmBuild,
    assertSameGeneratedOutput,
    buildPackages,
    changedPublishedFiles,
    generateCompiled,
    installRef,
    peerInstallSpecs,
    porcelainPaths,
    removeWorktree,
    resolveCommit,
    runWithInput,
} from './refs.ts';

const runFile = promisify(execFile);

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const suiteFolder = fileURLToPath(new URL('../', import.meta.url));

async function listedWorktrees(repository: string): Promise<string[]> {
    const { stdout } = await runFile('git', ['worktree', 'list', '--porcelain'], { cwd: repository });
    return stdout
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => line.slice('worktree '.length));
}

async function findNodeOnPath(): Promise<string> {
    for (const directory of (Deno.env.get('PATH') ?? '').split(':')) {
        const candidate = join(directory, 'node');
        try {
            if ((await stat(candidate)).isFile()) {
                return candidate;
            }
        } catch {
            // Not in this PATH entry.
        }
    }
    throw new Error('No node on PATH');
}

describe('peerInstallSpecs', () => {
    it('lists each non-Paseri peer once, optional peers included', () => {
        const optionalTypeScript = { typescript: { optional: true } };
        const lib = {
            name: '@paseri/paseri',
            peerDependencies: { typescript: '^6.0.2 || ^7.0.0' },
            peerDependenciesMeta: optionalTypeScript,
        };
        const compiler = {
            name: '@paseri/compiler',
            peerDependencies: { '@paseri/paseri': '^1.11.0', typescript: '^6.0.2 || ^7.0.0' },
            peerDependenciesMeta: optionalTypeScript,
        };

        expect(peerInstallSpecs([lib, compiler])).toEqual(['typescript@^6.0.2 || ^7.0.0']);
    });
});

describe('resolveCommit', () => {
    it('rejects an unknown ref', async () => {
        await expect(resolveCommit(repositoryRoot, 'no-such-ref-for-paseri-perf')).rejects.toThrow(
            'Unknown ref: no-such-ref-for-paseri-perf',
        );
    });
});

describe('changedPublishedFiles', () => {
    it('lists a changed file with a non-ASCII name', async () => {
        const clone = await cloneCheckout();
        try {
            const base = await resolveCommit(clone.path, 'HEAD');
            await writeFile(join(clone.path, 'paseri-lib', 'src', 'café.ts'), 'export {};\n');
            await runFile('git', ['add', 'paseri-lib/src/café.ts'], { cwd: clone.path });
            await runFile(
                'git',
                [
                    '-c',
                    'user.name=Paseri perf test',
                    '-c',
                    'user.email=perf@example.com',
                    '-c',
                    'core.hooksPath=/dev/null',
                    '-c',
                    'commit.gpgsign=false',
                    'commit',
                    '--quiet',
                    '-m',
                    'Add café',
                ],
                { cwd: clone.path },
            );
            const head = await resolveCommit(clone.path, 'HEAD');

            expect(await changedPublishedFiles(clone.path, base, head)).toEqual(['paseri-lib/src/café.ts']);
        } finally {
            await clone.remove();
        }
    });
});

describe('runWithInput', () => {
    it("keeps the child's own failure when it exits before reading a large input", async () => {
        const input = 'paseri-lib/src/x.ts\n'.repeat(250_000);
        const failure = await runWithInput(Deno.execPath(), ['eval', 'Deno.exit(3)'], suiteFolder, input).then(
            () => undefined,
            (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure instanceof Error && 'code' in failure ? failure.code : undefined).toBe(3);
    });

    it('fails when the child exits 0 before reading a large input', async () => {
        const input = 'paseri-lib/src/x.ts\n'.repeat(250_000);
        await expect(runWithInput(Deno.execPath(), ['eval', 'Deno.exit(0)'], suiteFolder, input)).rejects.toThrow(
            `${Deno.execPath()} exited before reading all its input`,
        );
    });
});

describe('assertSameGeneratedOutput', () => {
    async function generatedFolders(
        first: Record<string, string>,
        second: Record<string, string>,
    ): Promise<{ first: string; second: string; remove: () => Promise<void> }> {
        const folders = await Promise.all([first, second].map(() => mkdtemp(join(tmpdir(), 'paseri-perf-generated-'))));
        await Promise.all(
            [first, second].flatMap((files, index) =>
                Object.entries(files).map(([name, content]) => writeFile(join(folders[index], name), content)),
            ),
        );
        const remove = async (): Promise<void> => {
            await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
        };
        return { first: folders[0], second: folders[1], remove };
    }

    it('resolves when both folders hold the same files', async () => {
        const folders = await generatedFolders(
            { 'a.gen.ts': 'one', 'b.gen.ts': 'two' },
            { 'a.gen.ts': 'one', 'b.gen.ts': 'two' },
        );
        try {
            await expect(assertSameGeneratedOutput(folders.first, folders.second)).resolves.toBeUndefined();
        } finally {
            await folders.remove();
        }
    });

    it('names a file whose content differs', async () => {
        const folders = await generatedFolders(
            { 'a.gen.ts': 'one', 'b.gen.ts': 'two' },
            { 'a.gen.ts': 'one', 'b.gen.ts': 'TWO' },
        );
        try {
            await expect(assertSameGeneratedOutput(folders.first, folders.second)).rejects.toThrow(
                `Generated output differs between ${folders.first} and ${folders.second}: b.gen.ts`,
            );
        } finally {
            await folders.remove();
        }
    });

    it('names a file present on one side only', async () => {
        const folders = await generatedFolders({ 'a.gen.ts': 'one' }, { 'a.gen.ts': 'one', 'c.gen.ts': 'three' });
        try {
            await expect(assertSameGeneratedOutput(folders.first, folders.second)).rejects.toThrow(
                `Generated output differs between ${folders.first} and ${folders.second}: c.gen.ts`,
            );
        } finally {
            await folders.remove();
        }
    });
});

describe('porcelainPaths', () => {
    it('lists a modified file, both paths of a staged rename and an untracked name with a space', () => {
        // git status --porcelain -z: "XY path", and for a rename the new path, then the old one as its own entry.
        const output =
            ' M paseri-lib/src/a.ts\0R  paseri-lib/src/new.ts\0paseri-lib/src/old.ts\0?? paseri-lib/src/with space.ts\0';
        expect(porcelainPaths(output)).toEqual([
            'paseri-lib/src/a.ts',
            'paseri-lib/src/new.ts',
            'paseri-lib/src/old.ts',
            'paseri-lib/src/with space.ts',
        ]);
    });
});

describe('assertHasNpmBuild', () => {
    it('rejects a checkout without the npm:build task', async () => {
        const folder = await mkdtemp(join(tmpdir(), 'paseri-perf-refs-'));
        try {
            await writeFile(join(folder, 'deno.json'), JSON.stringify({ tasks: { check: 'biome check' } }));
            await expect(assertHasNpmBuild(folder, 'abc1234')).rejects.toThrow(/abc1234.*predates the npm build/);
        } finally {
            await rm(folder, { recursive: true });
        }
    });

    it('resolves when the npm:build task exists', async () => {
        const folder = await mkdtemp(join(tmpdir(), 'paseri-perf-refs-'));
        try {
            await writeFile(
                join(folder, 'deno.json'),
                JSON.stringify({ tasks: { 'npm:build': 'deno run bin/build-npm.ts' } }),
            );
            await expect(assertHasNpmBuild(folder, 'abc1234')).resolves.toBeUndefined();
        } finally {
            await rm(folder, { recursive: true });
        }
    });
});

describe('building a ref', () => {
    it({
        name: 'builds, installs and compiles HEAD in a detached worktree',
        ignore: Deno.env.get('PASERI_PERF_INTEGRATION') !== '1',
        fn: async () => {
            let clone: Clone | undefined;
            let scratch: string | undefined;
            try {
                clone = await cloneCheckout();
                scratch = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-refs-')));
                const worktree = join(scratch, 'worktree');
                const installFolder = join(scratch, 'install');
                const firstOutput = join(scratch, 'first');
                const secondOutput = join(scratch, 'second');
                const commit = await resolveCommit(clone.path, 'HEAD');
                await addWorktree(clone.path, commit, worktree);
                await assertHasNpmBuild(worktree, commit);
                await buildPackages(worktree);
                await installRef(worktree, installFolder, suiteFolder);

                const installed = await lstat(join(installFolder, 'node_modules', '@paseri', 'paseri'));
                expect(installed.isSymbolicLink()).toBe(false);

                const node = await findNodeOnPath();
                const manifest = await generateCompiled(installFolder, node, firstOutput);
                expect(manifest.generated).toContain('RealWorldOrder');
                expect((await stat(join(firstOutput, 'RealWorldOrder.gen.ts'))).isFile()).toBe(true);

                await generateCompiled(installFolder, node, secondOutput);
                await assertSameGeneratedOutput(firstOutput, secondOutput);

                await removeWorktree(clone.path, worktree);
                expect(await listedWorktrees(clone.path)).not.toContain(worktree);
            } finally {
                if (scratch !== undefined) {
                    await rm(scratch, { recursive: true, force: true });
                }
                await clone?.remove();
            }
        },
    });
});
