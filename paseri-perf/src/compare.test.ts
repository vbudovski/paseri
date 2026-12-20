import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCall, assertSpyCalls, spy } from '@std/testing/mock';
import { moduleName } from '../cases/_definition.ts';
import type { Clone } from '../test/clone.ts';
import { cloneCheckout } from '../test/clone.ts';
import type { PerfCase } from './cases.ts';
import type { CompareOptions } from './compare.ts';
import {
    checkLoad,
    compare,
    fetchIndexText,
    keepInstalls,
    makeRunFolder,
    newOnHeadIds,
    unmeasuredChangesMessage,
    withRemovalNote,
    withResources,
} from './compare.ts';
import { ExpectedFailure, HttpStatusError } from './failure.ts';
import { choiceFromSelection, parseGroupMap, selectGroups } from './groups.ts';
import { acquireRunLock } from './machine.ts';
import type { RunRecord } from './schedule.ts';

const runFile = promisify(execFile);

// Cleanup's worktree removal fails here, which is what the withResources tests need, without touching a repository.
const NO_REPOSITORY = join(tmpdir(), 'paseri-perf-no-repository');

async function worktreeList(repository: string): Promise<string> {
    const { stdout } = await runFile('git', ['worktree', 'list', '--porcelain'], { cwd: repository });
    return stdout;
}

function sameCommitOptions(clone: string, log: (line: string) => void): CompareOptions {
    return {
        baseRef: 'HEAD',
        groups: [],
        all: false,
        force: false,
        repositoryRoot: clone,
        iterations: 20,
        includeIdentical: false,
        log,
    };
}

function record(side: RunRecord['side'], ok: boolean): RunRecord {
    return {
        column: 'newest stable',
        iteration: 0,
        caseId: 'string/email/runtime/safeParse/valid',
        pair: 'case',
        side,
        outcome: ok
            ? { ok: true, measurement: { mean: 10, minimum: 9, maximum: 11, percentile75: 10.5, samples: 30 } }
            : { ok: false, error: 'exit code 1' },
    };
}

describe('keepInstalls', () => {
    it('is false when no run failed', () => {
        expect(keepInstalls([record('base', true), record('head', true)])).toBe(false);
    });

    it('is true when one run failed', () => {
        expect(keepInstalls([record('base', true), record('head', false)])).toBe(true);
    });
});

describe('withResources', () => {
    const LEFT_BEHIND = '/no/such/paseri-perf-worktree';

    function setUp() {
        const log = spy((_line: string) => {});
        const releaseLock = spy(() => Promise.resolve());
        const exit = spy((_code: number) => {});
        const options = { repositoryRoot: NO_REPOSITORY, log, signals: new EventEmitter(), exit };
        return { log, releaseLock, exit, options };
    }

    function failingCleanup(resources: { worktrees: string[]; stopSleepHold?: () => void }): void {
        resources.worktrees.push(LEFT_BEHIND);
        resources.stopSleepHold = () => {
            throw new Error('kill failed');
        };
    }

    it("throws the run's error, not the cleanup's, and still releases the lock", async () => {
        const { log, releaseLock, options } = setUp();

        await expect(
            withResources(releaseLock, options, (resources) => {
                failingCleanup(resources);
                return Promise.reject(new Error('build failed'));
            }),
        ).rejects.toThrow('build failed');

        expect(log.calls.some((call) => call.args[0].includes(LEFT_BEHIND))).toBe(true);
        expect(log.calls.some((call) => call.args[0].includes('kill failed'))).toBe(true);
        assertSpyCalls(releaseLock, 1);
    });

    it("returns the run's result when cleanup partly fails, and still releases the lock", async () => {
        const { log, releaseLock, options } = setUp();

        const result = await withResources(releaseLock, options, (resources) => {
            failingCleanup(resources);
            return Promise.resolve('measured');
        });

        expect(result).toBe('measured');
        expect(log.calls.some((call) => call.args[0].includes(LEFT_BEHIND))).toBe(true);
        assertSpyCalls(releaseLock, 1);
    });

    it('handles a signal that arrives during teardown with that teardown, then exits for the signal', async () => {
        const { log, exit, options } = setUp();
        const lockRequested = Promise.withResolvers<void>();
        const lockReleased = Promise.withResolvers<void>();
        const releaseLock = spy(() => {
            lockRequested.resolve();
            return lockReleased.promise;
        });

        const running = withResources(releaseLock, options, () => Promise.resolve('measured'));
        await lockRequested.promise;
        options.signals.emit('SIGHUP');
        options.signals.emit('SIGHUP');

        assertSpyCalls(exit, 0);
        lockReleased.resolve();
        expect(await running).toBe('measured');
        // The exit follows teardown a few promise steps later; one macrotask lets them all run.
        await new Promise((resolve) => setTimeout(resolve, 0));

        assertSpyCalls(releaseLock, 1);
        assertSpyCalls(exit, 1);
        assertSpyCall(exit, 0, { args: [129] });
        expect(log.calls.filter((call) => call.args[0].startsWith('Received SIGHUP'))).toHaveLength(1);
    });

    it('keeps the signal handlers through teardown and removes them after it, with no exit', async () => {
        const { exit, options } = setUp();
        const listenersDuringTeardown: number[] = [];
        const releaseLock = spy(() => {
            listenersDuringTeardown.push(options.signals.listenerCount('SIGHUP'));
            return Promise.resolve();
        });

        expect(await withResources(releaseLock, options, () => Promise.resolve('measured'))).toBe('measured');

        expect(listenersDuringTeardown).toEqual([1]);
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
            expect(options.signals.listenerCount(signal)).toBe(0);
        }
        assertSpyCalls(exit, 0);
    });
});

describe('unmeasuredChangesMessage', () => {
    async function chosen(files: readonly string[]) {
        const groupMap = parseGroupMap(JSON.parse(await readFile(new URL('../groups.json', import.meta.url), 'utf8')));
        const selection = selectGroups(files, groupMap);
        return { choice: choiceFromSelection(selection), notMeasured: selection.notMeasured };
    }

    it('lists the changed files when every one is outside what the suite measures', async () => {
        const files = ['paseri-lib/src/message.ts', 'paseri-compiler/src/register.ts'];

        expect(unmeasuredChangesMessage(await chosen(files))).toEqual([
            'Nothing to measure: every changed file is outside what the suite measures:',
            '  - paseri-lib/src/message.ts',
            '  - paseri-compiler/src/register.ts',
        ]);
    });

    it('says nothing when a changed file chooses a group', async () => {
        const files = ['paseri-lib/src/message.ts', 'paseri-lib/src/schemas/string.ts'];

        expect(unmeasuredChangesMessage(await chosen(files))).toBeUndefined();
    });
});

describe('withRemovalNote', () => {
    it('ends a one-line message with the note', () => {
        expect(
            withRemovalNote(['Nothing to measure: none of the 3 chosen cases runs changed code on both sides.']),
        ).toEqual([
            'Nothing to measure: none of the 3 chosen cases runs changed code on both sides. Removed the run folder, which held nothing else.',
        ]);
    });

    it('puts the note on a line of its own after a file list', () => {
        expect(
            withRemovalNote([
                'Nothing to measure: every changed file is outside what the suite measures:',
                '  - paseri-lib/src/message.ts',
            ]),
        ).toEqual([
            'Nothing to measure: every changed file is outside what the suite measures:',
            '  - paseri-lib/src/message.ts',
            'Removed the run folder, which held nothing else.',
        ]);
    });
});

describe('makeRunFolder', () => {
    const NAME = '2026-12-19-1700-cee9f41-bf27faf';

    it('takes the name as is, then the first free numbered name, leaving existing folders alone', async () => {
        const runs = join(await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-runs-'))), 'runs');
        try {
            const first = await makeRunFolder(runs, NAME);
            await writeFile(join(first, 'report.md'), 'first');
            const second = await makeRunFolder(runs, NAME);
            await writeFile(join(second, 'report.md'), 'second');
            const third = await makeRunFolder(runs, NAME);

            expect(first).toBe(join(runs, NAME));
            expect(second).toBe(join(runs, `${NAME}-2`));
            expect(third).toBe(join(runs, `${NAME}-3`));
            expect(await readFile(join(first, 'report.md'), 'utf8')).toBe('first');
            expect(await readFile(join(second, 'report.md'), 'utf8')).toBe('second');
            expect(await readdir(third)).toEqual([]);
        } finally {
            await rm(join(runs, '..'), { recursive: true, force: true });
        }
    });
});

describe('newOnHeadIds', () => {
    function stringCase(name: string, target: PerfCase['target']): PerfCase {
        return {
            id: `string/${name}/${target}/safeParse/valid`,
            group: 'string',
            definitionName: name,
            moduleName: moduleName({ group: 'string', name }),
            target,
            entry: 'safeParse',
            input: 'valid',
            representative: false,
        };
    }

    const cases = ['email', 'url', 'uuid'].flatMap((name) => [
        stringCase(name, 'runtime'),
        stringCase(name, 'compiled'),
    ]);

    it('marks every case of a definition that fails to construct on base', () => {
        const manifest = {
            generated: [],
            failed: [{ name: 'StringEmail', stage: 'construct' as const, message: 'x' }],
        };

        expect(newOnHeadIds(cases, manifest)).toEqual(
            new Set(['string/email/runtime/safeParse/valid', 'string/email/compiled/safeParse/valid']),
        );
    });

    it('marks only the compiled cases of a definition that fails to compile on base', () => {
        const manifest = { generated: [], failed: [{ name: 'StringUrl', stage: 'compile' as const, message: 'x' }] };

        expect(newOnHeadIds(cases, manifest)).toEqual(new Set(['string/url/compiled/safeParse/valid']));
    });

    it('marks nothing when every definition is fine on base', () => {
        const manifest = { generated: ['StringEmail', 'StringUrl', 'StringUuid'], failed: [] };

        expect(newOnHeadIds(cases, manifest)).toEqual(new Set());
    });
});

describe('compare', () => {
    it('reports nothing to measure when base and head are the same commit', async () => {
        let clone: Clone | undefined;
        try {
            clone = await cloneCheckout();
            const worktreesBefore = await worktreeList(clone.path);
            const log = spy((_line: string) => {});

            const result = await compare(sameCommitOptions(clone.path, log));

            expect(result.status).toBe('nothing-to-measure');
            expect(log.calls.some((call) => call.args[0].includes('Nothing to measure'))).toBe(true);
            expect(await worktreeList(clone.path)).toBe(worktreesBefore);
        } finally {
            await clone?.remove();
        }
    });

    it('takes the lock of the repository it compares', async () => {
        let clone: Clone | undefined;
        let releaseCloneLock: (() => Promise<void>) | undefined;
        try {
            clone = await cloneCheckout();
            const cloneLock = join(clone.path, '.git', 'paseri-perf-compare.lock');
            releaseCloneLock = await acquireRunLock(cloneLock);

            const comparing = compare(sameCommitOptions(clone.path, () => {}));

            await expect(comparing).rejects.toThrow(ExpectedFailure);
            await expect(comparing).rejects.toThrow(
                `Another comparison is running (pid ${process.pid}, lock ${cloneLock})`,
            );
        } finally {
            await releaseCloneLock?.();
            await clone?.remove();
        }
    });

    it({
        name: 'shares the lock between the worktrees of one repository',
        ignore: Deno.env.get('PASERI_PERF_INTEGRATION') !== '1',
        fn: async () => {
            let clone: Clone | undefined;
            let releaseCloneLock: (() => Promise<void>) | undefined;
            let secondWorktree: string | undefined;
            try {
                clone = await cloneCheckout();
                const sharedLock = join(clone.path, '.git', 'paseri-perf-compare.lock');
                secondWorktree = join(dirname(clone.path), 'second-worktree');
                await runFile('git', ['worktree', 'add', '--quiet', '--detach', secondWorktree, 'HEAD'], {
                    cwd: clone.path,
                });
                releaseCloneLock = await acquireRunLock(sharedLock);

                const comparing = compare(sameCommitOptions(secondWorktree, () => {}));

                await expect(comparing).rejects.toThrow(ExpectedFailure);
                await expect(comparing).rejects.toThrow(
                    `Another comparison is running (pid ${process.pid}, lock ${sharedLock})`,
                );
            } finally {
                await releaseCloneLock?.();
                if (clone !== undefined && secondWorktree !== undefined) {
                    await runFile('git', ['worktree', 'remove', '--force', secondWorktree], { cwd: clone.path }).catch(
                        () => undefined,
                    );
                }
                await clone?.remove();
            }
        },
    });

    it('stops before building when the repository has no origin remote', async () => {
        const scratch = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-compare-')));
        try {
            await runFile('git', ['init', '-q', scratch]);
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
                    '--allow-empty',
                    '-m',
                    'Initial',
                ],
                { cwd: scratch },
            );

            await expect(
                compare({
                    baseRef: 'HEAD',
                    groups: ['string'],
                    all: false,
                    force: true,
                    repositoryRoot: scratch,
                    iterations: 20,
                    includeIdentical: false,
                    log: () => {},
                }),
            ).rejects.toThrow('No origin remote');

            const work = join(scratch, 'paseri-perf', '.work');
            await expect(access(join(work, 'runs'))).rejects.toThrow();
            await expect(access(join(scratch, '.git', 'paseri-perf-compare.lock'))).rejects.toThrow();
            const worktrees = (await worktreeList(scratch)).split('\n');
            expect(worktrees.filter((line) => line.startsWith('worktree '))).toHaveLength(1);
        } finally {
            await rm(scratch, { recursive: true, force: true });
        }
    });
});

describe('fetchIndexText', () => {
    it('rejects with an HTTP status error, naming the address and status, when the server answers 503', async () => {
        const server = Deno.serve(
            { hostname: '127.0.0.1', port: 0, onListen: () => {} },
            () => new Response('Service unavailable', { status: 503 }),
        );
        try {
            const url = `http://127.0.0.1:${server.addr.port}/index.json`;
            const error = await fetchIndexText(url).then(
                () => undefined,
                (reason: unknown) => reason,
            );
            expect(error).toBeInstanceOf(HttpStatusError);
            expect(error instanceof Error ? error.message : error).toBe(`${url} answered 503`);
        } finally {
            await server.shutdown();
        }
    });

    it('gives up on a server that accepts the connection and never answers', async () => {
        const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
        const connections: Deno.Conn[] = [];
        const accepting = (async () => {
            for await (const connection of listener) {
                connections.push(connection);
            }
        })();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const outcome = await Promise.race([
                fetchIndexText(`http://127.0.0.1:${listener.addr.port}/index.json`, 200).then(
                    () => 'answered',
                    (error: unknown) => (error instanceof Error ? error.name : String(error)),
                ),
                new Promise<string>((resolve) => {
                    timer = setTimeout(() => resolve('still waiting after 5 s'), 5_000);
                }),
            ]);
            expect(outcome).toBe('TimeoutError');
        } finally {
            clearTimeout(timer);
            listener.close();
            for (const connection of connections) {
                connection.close();
            }
            await accepting;
        }
    });
});

describe('checkLoad', () => {
    async function unavailableLine(error: Error): Promise<string | undefined> {
        const log = spy((_line: string) => {});
        await checkLoad(true, log, () => Promise.reject(error));
        assertSpyCalls(log, 1);
        const [line] = log.calls[0]?.args ?? [];
        expect(line).toMatch(/^Load average \d+\.\d{2}\. /);
        return line?.replace(/^Load average \d+\.\d{2}\. /, '');
    }

    it('names the reason and carries on when the process list cannot be read', async () => {
        expect(await unavailableLine(new Error('spawn ps ENOENT'))).toBe(
            'Busiest processes unavailable: spawn ps ENOENT',
        );
    });

    it("joins the error's non-empty lines, so a failed ps says why", async () => {
        const error = new Error('Command failed: ps -A -o pcpu= -o pid= -o args=\nps: weird failure  \n\n');
        expect(await unavailableLine(error)).toBe(
            'Busiest processes unavailable: Command failed: ps -A -o pcpu= -o pid= -o args=; ps: weird failure',
        );
    });
});
