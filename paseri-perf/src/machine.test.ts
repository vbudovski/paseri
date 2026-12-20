import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { afterAll, beforeAll, describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import fc from 'fast-check';
import { ExpectedFailure } from './failure.ts';
import {
    acquireRunLock,
    busiestProcesses,
    describeMachine,
    fitProcessTable,
    joinProcesses,
    LOAD_THRESHOLD,
    linkFailure,
    logLineWidth,
    readProcesses,
    sortByCpu,
    startSleepHold,
    waitForQuietMachine,
} from './machine.ts';

const run = promisify(execFile);
const integration = Deno.env.get('PASERI_PERF_INTEGRATION') === '1';

describe('waitForQuietMachine', () => {
    it('sleeps 10 s per busy reading and returns the paused time', async () => {
        const loads = [3, 3, 0.5];
        const sleep = spy((_milliseconds: number) => Promise.resolve());
        const log = spy((_line: string) => {});
        const paused = await waitForQuietMachine(2, {
            readLoad: () => loads.shift() ?? 0,
            sleep,
            log,
        });
        expect(paused).toBe(20_000);
        assertSpyCalls(sleep, 2);
        expect(sleep.calls.map((call) => call.args[0])).toEqual([10_000, 10_000]);
        assertSpyCalls(log, 2);
    });

    it('returns 0 without sleeping when the machine is quiet', async () => {
        const sleep = spy((_milliseconds: number) => Promise.resolve());
        const paused = await waitForQuietMachine(2, { readLoad: () => 0.5, sleep, log: () => {} });
        expect(paused).toBe(0);
        assertSpyCalls(sleep, 0);
    });

    it('uses the threshold the README names', async () => {
        const readme = (await readFile(new URL('../README.md', import.meta.url), 'utf8')).replaceAll(/\s+/g, ' ');
        const named = [...readme.matchAll(/(?:above a load of|load is above|threshold of) (\d+(?:\.\d+)?)/g)].map(
            (match) => Number(match[1]),
        );

        expect(named.length).toBeGreaterThan(0);
        expect(named).toEqual(named.map(() => LOAD_THRESHOLD));
    });
});

describe('machine description', () => {
    it('describes the machine with non-empty fields', async () => {
        const description = await describeMachine();
        expect(description.model).not.toBe('');
        expect(description.cpu).not.toBe('');
        expect(description.os).not.toBe('');
    });

    it('returns the header plus up to the five busiest processes, within 160 characters without a terminal', async () => {
        const lines = (await busiestProcesses(logLineWidth(undefined, undefined))).split('\n');
        // At least this test's own process is listed.
        expect(lines.length).toBeGreaterThanOrEqual(2);
        expect(lines.length).toBeLessThanOrEqual(6);
        expect(lines.every((line) => line.trim() !== '')).toBe(true);
        expect(lines[0]?.trim()).toMatch(/^%CPU +PID NAME +COMMAND$/);
        expect(lines.every((line) => Array.from(line).length <= 160)).toBe(true);
    });

    it('reads every CPU share and lists the busiest first under a locale with a decimal comma', async () => {
        // The locale is set only in a child: test files share this process's environment under --parallel.
        const listing = [
            `import { busiestProcesses, logLineWidth } from '${new URL('./machine.ts', import.meta.url).href}';`,
            'console.log(await busiestProcesses(logLineWidth(undefined, undefined)));',
        ].join('\n');
        const { stdout } = await run(Deno.execPath(), ['eval', listing], {
            env: { ...process.env, LC_ALL: 'de_DE.UTF-8' },
        });
        const rows = stdout.trimEnd().split('\n').slice(1);
        const shares = rows.map((row) => Number(row.trim().split(/ +/)[0]));
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows.length).toBeLessThanOrEqual(5);
        expect(shares.every((share) => Number.isFinite(share))).toBe(true);
        expect(shares).toEqual([...shares].sort((left, right) => right - left));
    });

    it('reads a command line with non-ASCII arguments as it was given', async () => {
        const argument = 'Café Ü';
        const child = spawn(Deno.execPath(), ['eval', 'setTimeout(() => {}, 60_000);', argument], { stdio: 'ignore' });
        // Listening from the start, an exit before the finally block is still heard.
        const exited = once(child, 'exit');
        try {
            await once(child, 'spawn');
            const row = (await readProcesses()).find((candidate) => candidate.pid === String(child.pid));
            expect(row?.command).toContain(argument);
        } finally {
            child.kill();
            await exited;
        }
    });
});

describe('busy process table', () => {
    const LINE_BREAK = /[\n\r]/;
    // Characters a command or a name can hold, with spaces and accents drawn often.
    const character = fc.oneof(
        fc.constantFrom(' ', 'é', 'Ü', '中', '(', ')', '\u2028', '\u2029'),
        fc.string({ unit: 'grapheme-composite', minLength: 1, maxLength: 1 }),
    );
    // ps prints neither with \n, \r or leading whitespace; ucomm has no trailing whitespace of its own either.
    const command = fc
        .string({ unit: character, minLength: 1, maxLength: 40 })
        .filter((text) => !LINE_BREAK.test(text) && !/^\s/.test(text));
    const name = fc
        .string({ unit: character, minLength: 1, maxLength: 16 })
        .filter((text) => !LINE_BREAK.test(text) && !/^\s|\s$/.test(text));
    // One decimal, as ps prints it, with ties and values wider than the column drawn often.
    const cpu = fc.oneof(
        fc.constantFrom('0.0', '0.5', '12.5', '1234.5'),
        fc
            .tuple(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 0, max: 9 }))
            .map(([whole, tenth]) => `${whole}.${tenth}`),
    );
    const pid = fc.integer({ min: 1, max: 9_999_999 }).map(String);
    // Wide enough for macOS's 5-wide and procps-ng's 7-wide pid columns, and narrower than some values.
    const columnWidth = fc.oneof(fc.constantFrom(4, 5, 7), fc.integer({ min: 1, max: 8 }));
    const listedProcess = fc.record({
        cpu,
        pid,
        name,
        command,
        listedByName: fc.boolean(),
        nameOrder: fc.nat(),
        namePadding: fc.nat({ max: 4 }),
    });

    it('reads every row back from the two outputs, with an empty name for a pid missing from the second', () => {
        const outcomes = new Set<string>();
        fc.assert(
            fc.property(
                fc.uniqueArray(listedProcess, { selector: (listed) => listed.pid, minLength: 1, maxLength: 12 }),
                columnWidth,
                columnWidth,
                columnWidth,
                (processes, cpuWidth, usagePidWidth, namesPidWidth) => {
                    const usageOutput = processes
                        .map((listed) => {
                            const pidText = listed.pid.padStart(usagePidWidth);
                            return `${listed.cpu.padStart(cpuWidth)} ${pidText} ${listed.command}\n`;
                        })
                        .join('');
                    const namesOutput = processes
                        .filter((listed) => listed.listedByName)
                        .toSorted((left, right) => left.nameOrder - right.nameOrder)
                        .map((listed) => {
                            const padding = ' '.repeat(listed.namePadding);
                            return `${listed.pid.padStart(namesPidWidth)} ${listed.name}${padding}\n`;
                        })
                        .join('');
                    for (const listed of processes) {
                        outcomes.add(listed.listedByName ? 'named' : 'unnamed');
                    }

                    expect(joinProcesses(usageOutput, namesOutput)).toEqual(
                        processes.map((listed) => ({
                            cpu: listed.cpu,
                            pid: listed.pid,
                            name: listed.listedByName ? listed.name : '',
                            command: listed.command,
                        })),
                    );
                },
            ),
            { numRuns: 500 },
        );
        expect([...outcomes].toSorted()).toEqual(['named', 'unnamed']);
    });

    it('sorts the rows by CPU, highest first, keeping the order of equal ones', () => {
        fc.assert(
            fc.property(fc.array(fc.record({ cpu, pid, name, command }), { maxLength: 12 }), (rows) => {
                // Ties broken by position, so the expected order doesn't rely on a stable sort.
                const expected = rows
                    .map((row, index) => ({ row, index }))
                    .toSorted((left, right) => Number(right.row.cpu) - Number(left.row.cpu) || left.index - right.index)
                    .map(({ row }) => row);

                expect(sortByCpu(rows)).toEqual(expected);
            }),
            { numRuns: 500 },
        );
    });

    it('keeps short lines as they are, with every name in its column', () => {
        const rows = [
            { cpu: '17.9', pid: '413', name: 'WindowServer', command: '/System/Library/WindowServer -daemon' },
            {
                cpu: '0.3',
                pid: '66473',
                name: 'cmux Helper (Ren',
                command: '/Applications/cmux.app/cmux --type=renderer',
            },
            { cpu: '0.0', pid: '32716', name: 'Café Ü sleeper', command: '/private/tmp/Café Ü sleeper' },
        ];

        expect(fitProcessTable(rows, 160).split('\n')).toEqual([
            '%CPU   PID NAME             COMMAND',
            '17.9   413 WindowServer     /System/Library/WindowServer -daemon',
            ' 0.3 66473 cmux Helper (Ren /Applications/cmux.app/cmux --type=renderer',
            ' 0.0 32716 Café Ü sleeper   /private/tmp/Café Ü sleeper',
        ]);
    });

    it('keeps a line that fits and cuts a longer one to the width, ending it with an ellipsis', () => {
        // The row's text before its command, laid out as the test above shows: CPU in 4, PID in 3, name in 16.
        const prefix = ` 1.0   1 ${'n'.padEnd(16)} `;
        // Printable code points, with spaces, accents, CJK and an emoji (two UTF-16 units) drawn often.
        const character = fc.oneof(
            fc.constantFrom(' ', 'é', 'Ü', '中', '😀'),
            fc.string({ unit: 'grapheme-composite', minLength: 1, maxLength: 1 }),
        );
        const outcomes = new Set<string>();
        fc.assert(
            fc.property(
                fc.string({ unit: character, maxLength: 200 }),
                fc.integer({ min: 1, max: 200 }),
                (command, width) => {
                    const full = Array.from(`${prefix}${command}`);
                    const [, line = ''] = fitProcessTable([{ cpu: '1.0', pid: '1', name: 'n', command }], width).split(
                        '\n',
                    );
                    const fitted = Array.from(line);

                    expect(fitted.length).toBeLessThanOrEqual(width);
                    if (full.length <= width) {
                        outcomes.add('kept');
                        expect(fitted).toEqual(full);
                    } else {
                        outcomes.add('cut');
                        expect(fitted).toHaveLength(width);
                        expect(fitted.slice(0, width - 1)).toEqual(full.slice(0, width - 1));
                        expect(fitted.at(-1)).toBe('…');
                    }
                },
            ),
            { numRuns: 500 },
        );
        expect([...outcomes].toSorted()).toEqual(['cut', 'kept']);
    });
});

describe('logLineWidth', () => {
    it("takes stdout's width when both streams are terminals", () => {
        expect(logLineWidth(120, 90)).toBe(120);
    });

    it("takes stderr's width when only stderr is a terminal", () => {
        expect(logLineWidth(undefined, 90)).toBe(90);
    });

    it('takes 160 when neither stream is a terminal', () => {
        expect(logLineWidth(undefined, undefined)).toBe(160);
    });

    it("takes stderr's width when stdout is a terminal without a size", () => {
        expect(logLineWidth(0, 90)).toBe(90);
    });

    it('takes 160 when neither terminal has a size', () => {
        expect(logLineWidth(0, 0)).toBe(160);
    });
});

describe('linkFailure', () => {
    const lockFile = '/Volumes/exfat/paseri/.git/paseri-perf-compare.lock';

    function codedError(code: string): Error {
        return Object.assign(new Error(`${code}: link failed`), { code });
    }

    for (const code of ['ENOTSUP', 'EPERM']) {
        it(`says the lock needs hard links on ${code}`, () => {
            const failure = linkFailure(codedError(code), lockFile);
            expect(failure).toBeInstanceOf(ExpectedFailure);
            expect(failure instanceof Error ? failure.message : failure).toBe(
                "The run lock needs hard links, which the file system holding /Volumes/exfat/paseri/.git doesn't support. " +
                    'Clone the repository onto APFS or another file system with hard links.',
            );
        });
    }

    it('passes any other error on as it is', () => {
        const error = codedError('EIO');
        expect(linkFailure(error, lockFile)).toBe(error);
    });
});

describe('acquireRunLock', () => {
    let folder = '';
    beforeAll(async () => {
        folder = await mkdtemp(join(tmpdir(), 'paseri-perf-lock-'));
    });
    afterAll(async () => {
        await rm(folder, { recursive: true, force: true });
    });

    it('rejects a second acquire naming this process and the lock file', async () => {
        const lockFile = join(folder, 'held.lock');
        const release = await acquireRunLock(lockFile);
        await expect(acquireRunLock(lockFile)).rejects.toThrow(
            `Another comparison is running (pid ${process.pid}, lock ${lockFile})`,
        );
        await release();
    });

    it('takes over a lock whose process has exited', async () => {
        const lockFile = join(folder, 'stale.lock');
        const child = spawn('true');
        const deadPid = child.pid;
        await new Promise((resolve) => child.on('close', resolve));
        await writeFile(lockFile, String(deadPid));
        const release = await acquireRunLock(lockFile);
        expect(await readFile(lockFile, 'utf8')).toBe(String(process.pid));
        await release();
    });

    it('leaves no stale or temporary files after taking over a dead lock', async () => {
        const own = await mkdtemp(join(folder, 'clean-'));
        const lockFile = join(own, 'dead.lock');
        const child = spawn('true');
        await new Promise((resolve) => child.on('close', resolve));
        await writeFile(lockFile, String(child.pid));
        const release = await acquireRunLock(lockFile);
        expect(await readdir(own)).toEqual(['dead.lock']);
        await release();
        expect(await readdir(own)).toEqual([]);
    });

    it('takes over a lock that does not hold a pid', async () => {
        const lockFile = join(folder, 'garbage.lock');
        await writeFile(lockFile, 'not a pid');
        const release = await acquireRunLock(lockFile);
        expect(await readFile(lockFile, 'utf8')).toBe(String(process.pid));
        await release();
    });

    it('deletes the file on release', async () => {
        const lockFile = join(folder, 'released.lock');
        const release = await acquireRunLock(lockFile);
        await release();
        await expect(access(lockFile)).rejects.toThrow();
    });
});

describe('startSleepHold', () => {
    it({
        name: 'holds a caffeinate process until stopped',
        ignore: !integration || process.platform !== 'darwin',
        fn: async () => {
            const pattern = `caffeinate -is -w ${process.pid}`;
            const found = async (): Promise<boolean> => {
                try {
                    await run('pgrep', ['-f', pattern]);
                    return true;
                } catch {
                    return false;
                }
            };
            const stop = startSleepHold();
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(await found()).toBe(true);
            stop();
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(await found()).toBe(false);
        },
    });
});
