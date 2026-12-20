import { execFile, spawn } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { afterAll, beforeAll, describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import { quote } from 'shell-quote';
import type { EntryPoint, InputKind, Target } from '../cases/_definition.ts';
import { moduleName } from '../cases/_definition.ts';
import type { Clone } from '../test/clone.ts';
import { cloneCheckout } from '../test/clone.ts';
import { typeThenCloseTerminal } from '../test/terminal.ts';
import type { PerfCase } from './cases.ts';
import { entryFileName, entrySource } from './entry.ts';
import type { MeasurementOutcome } from './process.ts';
import { parseMeasurement, runMeasurement } from './process.ts';
import { addWorktree, assertHasNpmBuild, buildPackages, generateCompiled, installRef, resolveCommit } from './refs.ts';

const runFile = promisify(execFile);
const suiteFolder = fileURLToPath(new URL('../', import.meta.url));
const integration = Deno.env.get('PASERI_PERF_INTEGRATION') === '1';
const TIMEOUT_THAT_WONT_FIRE_MILLISECONDS = 120_000;

const goodLine = '{"mean":1.5,"minimum":1,"maximum":2,"percentile75":1.8,"samples":30}';

describe('parseMeasurement', () => {
    it('reads the last JSON line when other lines come before it', () => {
        expect(parseMeasurement(`warning\n${goodLine}\n\n`)).toEqual({
            mean: 1.5,
            minimum: 1,
            maximum: 2,
            percentile75: 1.8,
            samples: 30,
        });
    });

    it('says the process printed no measurement when its output is empty or only whitespace', () => {
        expect(() => parseMeasurement('')).toThrow('The process printed no measurement');
        expect(() => parseMeasurement('\n  \n')).toThrow('The process printed no measurement');
    });

    it('throws on non-JSON', () => {
        expect(() => parseMeasurement('not json\n')).toThrow();
    });

    const figure = fc.double({ min: 0, minExcluded: true, noDefaultInfinity: true, noNaN: true });
    const sampleCount = fc.integer({ min: 1 });
    const fields = fc.record({
        mean: figure,
        minimum: figure,
        maximum: figure,
        percentile75: figure,
        samples: sampleCount,
    });
    // JSON text, since JSON.stringify writes Infinity as null; undefined leaves the field out.
    const badFigure = fc.oneof(
        fc.constantFrom('0', '-0', '1e999', '-1e999', 'null', '"1"', 'true', undefined),
        fc.double({ max: 0, maxExcluded: true, noDefaultInfinity: true, noNaN: true }).map(String),
    );
    const badSamples = fc.oneof(
        badFigure,
        fc.double({ min: 0, minExcluded: true, noDefaultInfinity: true, noNaN: true, noInteger: true }).map(String),
    );

    function line(values: Record<string, string | undefined>): string {
        const members = Object.entries(values).filter(([, text]) => text !== undefined);
        return `{${members.map(([name, text]) => `"${name}":${text}`).join(',')}}`;
    }

    it('reads every measurement of positive finite figures and a positive whole sample count', () => {
        fc.assert(
            fc.property(fields, (measurement) => {
                expect(parseMeasurement(`${JSON.stringify(measurement)}\n`)).toEqual(measurement);
            }),
        );
    });

    it('rejects a figure or sample count that is zero, negative, not finite, not a number or missing', () => {
        fc.assert(
            fc.property(
                fields,
                fc.oneof(
                    fc.record({
                        field: fc.constantFrom('mean', 'minimum', 'maximum', 'percentile75'),
                        text: badFigure,
                    }),
                    fc.record({ field: fc.constant('samples'), text: badSamples }),
                ),
                (measurement, bad) => {
                    const texts = Object.fromEntries(
                        Object.entries(measurement).map(([name, value]) => [name, JSON.stringify(value)]),
                    );
                    const malformed = line({ ...texts, [bad.field]: bad.text });
                    expect(() => parseMeasurement(malformed)).toThrow(`Malformed measurement: ${malformed}`);
                },
            ),
        );
    });
});

describe('runMeasurement with a process that floods its output', () => {
    async function runScript(source: string): Promise<MeasurementOutcome> {
        const folder = await mkdtemp(join(tmpdir(), 'paseri-perf-flood-'));
        try {
            const script = join(folder, 'flood.ts');
            await writeFile(script, source);
            return await runMeasurement(Deno.execPath(), script, 30_000);
        } finally {
            await rm(folder, { recursive: true, force: true });
        }
    }

    it('stops a process that prints more than 1 MB on stdout', async () => {
        const outcome = await runScript(`
            const line = new TextEncoder().encode(\`\${'x'.repeat(65_535)}\\n\`);
            for (;;) {
                Deno.stdout.writeSync(line);
            }
        `);
        expect(outcome).toEqual({ ok: false, error: 'printed more than 1 MB on stdout' });
    });

    it('keeps reading a measurement after more than 1 MB on stderr', async () => {
        const outcome = await runScript(`
            const line = new TextEncoder().encode(\`\${'x'.repeat(65_535)}\\n\`);
            for (let count = 0; count < 10_240; count++) {
                Deno.stderr.writeSync(line);
            }
            console.log(${JSON.stringify(goodLine)});
        `);
        expect(outcome).toEqual({ ok: true, measurement: parseMeasurement(goodLine) });
    });
});

describe('runMeasurement with an aborted signal', () => {
    it('rejects with the abort reason without starting a process', async () => {
        const reason = new Error('Interrupted');
        await expect(
            runMeasurement('/no/such/node', '/no/such/entry.ts', 1000, AbortSignal.abort(reason)),
        ).rejects.toBe(reason);
    });
});

async function readPid(file: string): Promise<number> {
    for (let attempt = 0; attempt < 400; attempt++) {
        const content = await readFile(file, 'utf8').catch(() => '');
        if (content !== '') {
            return Number(content);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No process id in ${file}`);
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function readLines(file: string, count: number): Promise<string[]> {
    for (let attempt = 0; attempt < 400; attempt++) {
        const lines = (await readFile(file, 'utf8').catch(() => '')).split('\n').filter((line) => line !== '');
        if (lines.length >= count) {
            return lines;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Fewer than ${count} lines in ${file}`);
}

function interruptEntry(pidsFile: string, markerFile: string): string {
    return `import { appendFileSync, writeFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(pidsFile)}, \`\${process.pid}\\n\`);
process.on('SIGINT', () => {
    writeFileSync(${JSON.stringify(markerFile)}, 'SIGINT');
    process.exit(130);
});
setTimeout(() => console.log(JSON.stringify({ mean: 1, minimum: 1, maximum: 1, percentile75: 1, samples: 30 })), 1500);
`;
}

// Wires the runner's interrupt handling the way bin/compare.ts and compare() do, around one slow case.
function interruptDriver(node: string, entry: string, folder: string): string {
    const module = (name: string): string => JSON.stringify(pathToFileURL(join(suiteFolder, 'src', name)).href);
    return `import { appendFileSync } from 'node:fs';
process.on('exit', (code) => appendFileSync(${JSON.stringify(join(folder, 'exit-code.txt'))}, \`\${code}\\n\`));
const { tolerateClosedOutput } = await import(${module('output.ts')});
const { executeColumn, planColumn } = await import(${module('schedule.ts')});
const { runMeasurement } = await import(${module('process.ts')});
const { withResources } = await import(${module('compare.ts')});
const { stopOnInterrupt } = await import(${module('interrupt.ts')});
const { printFailure } = await import(${module('failure.ts')});
const { acquireRunLock } = await import(${module('machine.ts')});
tolerateClosedOutput();
const log = (line) => console.log(line);
const releaseLock = await acquireRunLock(${JSON.stringify(join(folder, 'compare.lock'))});
try {
    const options = { repositoryRoot: ${JSON.stringify(folder)}, log, signals: process, exit: (code) => process.exit(code) };
    await withResources(releaseLock, options, async (resources, signal) => {
        await executeColumn(
            'column',
            planColumn(['case'], 5),
            () => {
                resources.measuring = runMeasurement(${JSON.stringify(node)}, ${JSON.stringify(entry)}, ${TIMEOUT_THAT_WONT_FIRE_MILLISECONDS}, signal);
                return resources.measuring;
            },
            stopOnInterrupt(signal, {
                beforePair: async () => {},
                record: async (run) => {
                    resources.records.push(run);
                    appendFileSync(${JSON.stringify(join(folder, 'records.jsonl'))}, \`\${JSON.stringify({ side: run.side, ok: run.outcome.ok })}\\n\`);
                },
                progress: log,
            }),
        );
    });
} catch (error) {
    printFailure(error, console.error);
    process.exitCode = 1;
}
`;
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

function realWorldCase(target: Target, entry: EntryPoint, input: InputKind, definitionName = 'order'): PerfCase {
    return {
        id: `real-world/${definitionName}/${target}/${entry}/${input}`,
        group: 'real-world',
        definitionName,
        moduleName: moduleName({ group: 'real-world', name: definitionName }),
        target,
        entry,
        input,
        representative: false,
    };
}

describe('runMeasurement on Node, without a build', () => {
    let scratch = '';
    let node = '';

    async function removeScratch(): Promise<void> {
        if (scratch !== '') {
            await rm(scratch, { recursive: true, force: true });
        }
    }

    beforeAll(async () => {
        if (!integration) {
            return;
        }
        // afterAll doesn't run when beforeAll throws, so a failed setup removes its own folder.
        try {
            scratch = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-process-node-')));
            node = await findNodeOnPath();
        } catch (error) {
            await removeScratch();
            throw error;
        }
    });

    afterAll(removeScratch);

    it({
        name: 'kills a process that outlives the timeout',
        ignore: !integration,
        fn: async () => {
            const file = join(scratch, 'sleep.ts');
            await writeFile(file, 'setTimeout(() => {}, 10_000);\n');
            const outcome = await runMeasurement(node, file, 200);
            expect(outcome.ok).toBe(false);
            if (!outcome.ok) {
                expect(outcome.error).toContain('timed out');
            }
        },
    });

    it({
        name: 'names the signal that killed the process',
        ignore: !integration,
        fn: async () => {
            const file = join(scratch, 'terminate.ts');
            await writeFile(file, "process.kill(process.pid, 'SIGTERM');\nsetTimeout(() => {}, 10_000);\n");
            const outcome = await runMeasurement(node, file, TIMEOUT_THAT_WONT_FIRE_MILLISECONDS);
            expect(outcome.ok).toBe(false);
            if (!outcome.ok) {
                expect(outcome.error.split('\n')[0]).toBe('killed by SIGTERM');
            }
        },
    });

    it({
        name: 'stops the process on abort and rejects once it has exited',
        ignore: !integration,
        fn: async () => {
            const pidFile = join(scratch, 'waiting.pid');
            const file = join(scratch, 'waiting.ts');
            await writeFile(
                file,
                `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 60_000);\n`,
            );
            const controller = new AbortController();
            const reason = new Error('Interrupted');
            const running = runMeasurement(node, file, TIMEOUT_THAT_WONT_FIRE_MILLISECONDS, controller.signal);
            const pid = await readPid(pidFile);
            expect(isRunning(pid)).toBe(true);

            controller.abort(reason);

            await expect(running).rejects.toBe(reason);
            expect(isRunning(pid)).toBe(false);
        },
    });
});

describe('running entries on Node', () => {
    let clone: Clone | undefined;
    let scratch = '';
    let node = '';
    let installFolder = '';

    async function removeScratch(): Promise<void> {
        if (scratch !== '') {
            await rm(scratch, { recursive: true, force: true });
        }
        await clone?.remove();
    }

    beforeAll(async () => {
        if (!integration) {
            return;
        }
        // afterAll doesn't run when beforeAll throws, so a failed setup removes its own folders.
        try {
            clone = await cloneCheckout();
            scratch = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-process-')));
            const worktree = join(scratch, 'worktree');
            installFolder = join(scratch, 'install');
            const commit = await resolveCommit(clone.path, 'HEAD');
            await addWorktree(clone.path, commit, worktree);
            await assertHasNpmBuild(worktree, commit);
            await buildPackages(worktree);
            await installRef(worktree, installFolder, suiteFolder);
            node = await findNodeOnPath();
            await generateCompiled(installFolder, node, join(installFolder, 'generated'));
            await mkdir(join(installFolder, 'entries'), { recursive: true });
        } catch (error) {
            await removeScratch();
            throw error;
        }
    });

    afterAll(removeScratch);

    async function measure(perfCase: PerfCase): ReturnType<typeof runMeasurement> {
        const file = join(installFolder, 'entries', entryFileName(perfCase.id));
        await writeFile(file, entrySource(perfCase));
        return runMeasurement(node, file, TIMEOUT_THAT_WONT_FIRE_MILLISECONDS);
    }

    const measured: readonly PerfCase[] = [
        realWorldCase('runtime', 'safeParse', 'valid'),
        realWorldCase('compiled', 'parse', 'extra-keys'),
        realWorldCase('compiled', 'is', 'valid'),
        realWorldCase('runtime', 'standard', 'valid'),
    ];

    for (const perfCase of measured) {
        it({
            name: `measures ${perfCase.id}`,
            ignore: !integration,
            fn: async () => {
                const outcome = await measure(perfCase);
                expect(outcome.ok).toBe(true);
                if (outcome.ok) {
                    expect(outcome.measurement.mean).toBeGreaterThan(0);
                }
            },
        });
    }

    it({
        name: 'reports a missing definition',
        ignore: !integration,
        fn: async () => {
            const outcome = await measure(realWorldCase('runtime', 'safeParse', 'valid', 'no-such-definition'));
            expect(outcome.ok).toBe(false);
            if (!outcome.ok) {
                expect(outcome.error).toContain('exit code 1');
                expect(outcome.error).toContain('No case definition');
            }
        },
    });

    it({
        name: 'fails a case whose input does not give the expected result',
        ignore: !integration,
        fn: async () => {
            // A copy of the install's layout whose definition accepts its invalid input, so the check before timing fails.
            const folder = join(scratch, 'mismatch');
            await mkdir(join(folder, 'entries'), { recursive: true });
            await mkdir(join(folder, 'cases'));
            await symlink(join(installFolder, 'harness'), join(folder, 'harness'));
            await symlink(join(installFolder, 'node_modules'), join(folder, 'node_modules'));
            await copyFile(join(installFolder, 'cases', '_definition.ts'), join(folder, 'cases', '_definition.ts'));
            await writeFile(
                join(folder, 'cases', 'real-world.ts'),
                `import * as p from '@paseri/paseri';
export const definitions = [
    { group: 'real-world', name: 'accepts-invalid', schema: () => p.number(), inputs: { valid: 1, invalid: 2 } },
];
`,
            );
            const perfCase = realWorldCase('runtime', 'safeParse', 'invalid', 'accepts-invalid');
            const file = join(folder, 'entries', entryFileName(perfCase.id));
            await writeFile(file, entrySource(perfCase));

            expect(await runMeasurement(node, file, TIMEOUT_THAT_WONT_FIRE_MILLISECONDS)).toEqual({
                ok: false,
                error: 'exit code 1\nexpected the invalid input to be rejected, but it was accepted',
            });
        },
    });

    async function interruptFolder(name: string): Promise<{ folder: string; pidsFile: string; driver: string }> {
        const folder = join(scratch, name);
        await mkdir(folder);
        const pidsFile = join(folder, 'pids.txt');
        const entry = join(folder, 'entry.mjs');
        const driver = join(folder, 'driver.mjs');
        await writeFile(entry, interruptEntry(pidsFile, join(folder, 'measuring-process-got-sigint')));
        await writeFile(driver, interruptDriver(node, entry, folder));
        return { folder, pidsFile, driver };
    }

    async function expectStoppedCleanly(folder: string, pidsFile: string): Promise<void> {
        const spawned = (await readLines(pidsFile, 2)).map(Number);
        expect(spawned).toHaveLength(2);
        expect(spawned.filter(isRunning)).toEqual([]);
        expect((await readLines(join(folder, 'records.jsonl'), 1)).map((line) => JSON.parse(line))).toEqual([
            { side: 'base', ok: true },
        ]);
        await expect(access(join(folder, 'compare.lock'))).rejects.toThrow();
    }

    it({
        name: 'leaves Ctrl-C to the runner, which stops the measuring process itself',
        ignore: !integration,
        fn: async () => {
            const { folder, pidsFile, driver } = await interruptFolder('interrupt');

            const runner = spawn(node, [driver], { detached: true, stdio: 'ignore' });
            const exitCode = new Promise<number | null>((resolve) => runner.on('close', (code) => resolve(code)));
            await readLines(pidsFile, 2);
            await new Promise((resolve) => setTimeout(resolve, 300));
            await runFile('kill', ['-INT', '--', `-${runner.pid}`]);

            let timer: ReturnType<typeof setTimeout> | undefined;
            const deadline = new Promise<'still running'>((resolve) => {
                timer = setTimeout(() => resolve('still running'), 30_000);
            });
            const outcome = await Promise.race([exitCode, deadline]);
            clearTimeout(timer);
            if (outcome === 'still running') {
                process.kill(-Number(runner.pid), 'SIGKILL');
                throw new Error('the runner was still running 30 s after Ctrl-C');
            }
            expect(outcome).toBe(130);
            await expectStoppedCleanly(folder, pidsFile);
            await expect(access(join(folder, 'measuring-process-got-sigint'))).rejects.toThrow();
        },
    });

    it({
        name: 'stops the measuring process and cleans up when its terminal closes',
        ignore: !integration,
        fn: async () => {
            const { folder, pidsFile, driver } = await interruptFolder('hang-up');
            await writeFile(join(folder, 'deno.json'), JSON.stringify({ tasks: { measure: quote([node, driver]) } }));

            // Closing a terminal sends a burst of SIGHUPs, more of them through deno task, which a lone kill can't.
            await typeThenCloseTerminal(folder, quote([Deno.execPath(), 'task', 'measure']), pidsFile, 2);

            expect(await readLines(join(folder, 'exit-code.txt'), 1)).toEqual(['129']);
            await expectStoppedCleanly(folder, pidsFile);
        },
    });
});
