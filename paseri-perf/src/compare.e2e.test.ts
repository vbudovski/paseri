import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import type { Clone } from '../test/clone.ts';
import { checkout, cloneCheckout } from '../test/clone.ts';
import { isRecord } from './guards.ts';
import { DEFAULT_LOCATIONS } from './node-binaries.ts';
import { CONTROL_CASE_ID } from './schedule.ts';

const runFile = promisify(execFile);

const ignore = Deno.env.get('PASERI_PERF_INTEGRATION') !== '1';
const OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;

const PIPELINE_OPTIONS = {
    baseRef: 'HEAD',
    groups: ['real-world'],
    all: false,
    only: CONTROL_CASE_ID,
    force: true,
    iterations: 2,
    includeIdentical: true,
};

// Runs the checkout's code from the checkout, on the clone's repository.
function driver(repository: string, options: Record<string, unknown> = PIPELINE_OPTIONS): string {
    return `
import { compare } from './paseri-perf/src/compare.ts';

const result = await compare({
    ...${JSON.stringify({ ...options, repositoryRoot: repository })},
    log: (line) => console.error(line),
});
console.log(JSON.stringify(result));
`;
}

async function compareOnNode(
    repository: string,
    options: Record<string, unknown>,
): Promise<{ readonly result: unknown; readonly stderr: string }> {
    await runFile('deno', ['cache', 'paseri-perf/bin/compare.ts'], { cwd: checkout });
    const { stdout, stderr } = await runFile('node', ['--input-type=module', '-e', driver(repository, options)], {
        cwd: checkout,
        maxBuffer: OUTPUT_LIMIT_BYTES,
    });
    return { result: JSON.parse(stdout.trim().split('\n').at(-1) ?? ''), stderr };
}

async function runFolders(repository: string): Promise<string[]> {
    return await readdir(join(repository, 'paseri-perf', '.work', 'runs')).catch(() => []);
}

function runFolderOf(stdout: string): string {
    const result: unknown = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
    if (!isRecord(result) || result.status !== 'measured' || typeof result.runFolder !== 'string') {
        throw new Error(`Unexpected compare result: ${stdout}`);
    }
    return result.runFolder;
}

async function columnLabels(runFolder: string): Promise<string[]> {
    const run: unknown = JSON.parse(await readFile(join(runFolder, 'run.json'), 'utf8'));
    if (!isRecord(run) || !Array.isArray(run.columns)) {
        throw new Error('run.json has no columns');
    }
    return run.columns.map((column: unknown) => {
        if (!isRecord(column) || typeof column.label !== 'string') {
            throw new Error('A run.json column has no label');
        }
        return column.label;
    });
}

// Table cells carry line-break characters (U+200B, U+2060, U+00A0); the checks compare their plain text.
function plainLine(line: string): string {
    return line.replaceAll('\u200B', '').replaceAll('\u2060', '').replaceAll('\u00A0', ' ');
}

function cells(line: string): string[] {
    return line
        .slice(1, -1)
        .split(' | ')
        .map((cell) => cell.trim());
}

async function worktreeList(repository: string): Promise<string> {
    const { stdout } = await runFile('git', ['worktree', 'list', '--porcelain'], { cwd: repository });
    return stdout;
}

describe('bench:compare on Node', () => {
    it({
        name: 'runs the whole pipeline on every column and cleans up',
        ignore,
        fn: async () => {
            let clone: Clone | undefined;
            // A name the prune takes for a Node version, which no column uses; a run on a clone must leave it. A real
            // bench:compare in this checkout during the suite prunes it too and fails this test.
            const plantedVersion = join(DEFAULT_LOCATIONS.cacheDirectory, `v0.0.${Deno.pid}`);
            try {
                await mkdir(plantedVersion, { recursive: true });
                clone = await cloneCheckout();
                const worktreesBefore = await worktreeList(clone.path);
                await runFile('deno', ['cache', 'paseri-perf/bin/compare.ts'], { cwd: checkout });

                const { stdout } = await runFile('node', ['--input-type=module', '-e', driver(clone.path)], {
                    cwd: checkout,
                    maxBuffer: OUTPUT_LIMIT_BYTES,
                });

                const runFolder = runFolderOf(stdout);
                expect(runFolder.startsWith(join(clone.path, 'paseri-perf', '.work', 'runs'))).toBe(true);
                const labels = await columnLabels(runFolder);
                const report = await readFile(join(runFolder, 'report.md'), 'utf8');
                const lines = report.split('\n').map(plainLine);
                const header = cells(lines.find((line) => line.startsWith('| Case |')) ?? '');
                const row = cells(lines.find((line) => line.startsWith(`| ${CONTROL_CASE_ID} |`)) ?? '');
                for (const label of labels) {
                    expect(lines).toContain(`| ${label} | 0 | 1 | 0 | 0 |`);
                    expect(row[header.indexOf(label)]).toMatch(/^[+-]\d+\.\d%$/);
                }

                const results = (await readFile(join(runFolder, 'results.jsonl'), 'utf8')).trim().split('\n');
                expect(results.length).toBe(labels.length * 2 * 2 * 2);

                await expect(stat(join(runFolder, 'install'))).rejects.toThrow();
                expect(await worktreeList(clone.path)).toBe(worktreesBefore);
                expect((await stat(plantedVersion)).isDirectory()).toBe(true);
            } finally {
                await rm(plantedVersion, { recursive: true, force: true });
                await clone?.remove();
            }
        },
    });

    it({
        name: 'removes its run folder when every chosen case runs unchanged code',
        ignore,
        fn: async () => {
            let clone: Clone | undefined;
            try {
                clone = await cloneCheckout();

                const { result, stderr } = await compareOnNode(clone.path, {
                    ...PIPELINE_OPTIONS,
                    includeIdentical: false,
                });

                expect(result).toEqual({ status: 'nothing-to-measure' });
                expect(stderr).toContain(
                    'Nothing to measure: none of the 1 chosen cases runs changed code on both sides. Removed the run folder, which held nothing else.\n',
                );
                expect(stderr).toContain('Run folder: ');
                expect(await runFolders(clone.path)).toEqual([]);
            } finally {
                await clone?.remove();
            }
        },
    });

    it({
        name: 'names the changed files and removes its run folder when none of them is measured',
        ignore,
        fn: async () => {
            let clone: Clone | undefined;
            try {
                clone = await cloneCheckout();
                const message = join(clone.path, 'paseri-lib', 'src', 'message.ts');
                const source = await readFile(message, 'utf8');
                await writeFile(message, source.replace('No messages for codes:', 'No messages for the codes:'));
                await runFile(
                    'git',
                    [
                        '-c',
                        'user.name=Paseri perf test',
                        '-c',
                        'user.email=perf@example.com',
                        '-c',
                        'commit.gpgsign=false',
                        '-c',
                        'core.hooksPath=/dev/null',
                        'commit',
                        '-q',
                        '-m',
                        'Reword a message',
                        '--',
                        'paseri-lib/src/message.ts',
                    ],
                    { cwd: clone.path },
                );

                const { result, stderr } = await compareOnNode(clone.path, {
                    baseRef: 'HEAD~1',
                    groups: [],
                    all: false,
                    force: true,
                    iterations: 2,
                    includeIdentical: false,
                });

                expect(result).toEqual({ status: 'nothing-to-measure' });
                expect(stderr).toContain(
                    'Nothing to measure: every changed file is outside what the suite measures:\n  - paseri-lib/src/message.ts\nRemoved the run folder, which held nothing else.\n',
                );
                expect(await runFolders(clone.path)).toEqual([]);
            } finally {
                await clone?.remove();
            }
        },
    });

    it({
        name: 'loads every runner module with type stripping',
        ignore,
        fn: async () => {
            const sourceFolder = join(checkout, 'paseri-perf', 'src');
            const modules = (await readdir(sourceFolder)).filter(
                (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
            );
            const imports = modules.map((name) => `await import('./paseri-perf/src/${name}');`).join('\n');

            await runFile('deno', ['cache', 'paseri-perf/bin/compare.ts'], { cwd: checkout });
            await expect(
                runFile('node', ['--input-type=module', '-e', imports], { cwd: checkout }),
            ).resolves.toBeDefined();
        },
    });
});
