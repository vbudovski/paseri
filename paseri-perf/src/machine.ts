import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { cpus, loadavg, platform, release } from 'node:os';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { ExpectedFailure } from './failure.ts';
import { isCode } from './guards.ts';

const run = promisify(execFile);

const LOAD_THRESHOLD = 4;
const POLL_MILLISECONDS = 10_000;
const BUSIEST_PROCESS_COUNT = 5;
const DEFAULT_LINE_WIDTH = 160;
// macOS cuts ucomm to MAXCOMLEN, 16 bytes, and Linux to 15; a column of 16 characters holds either.
const NAME_WIDTH = 16;

interface LoadIo {
    readLoad(): number;
    sleep(milliseconds: number): Promise<void>;
    log(line: string): void;
}

interface MachineDescription {
    readonly model: string;
    readonly cpu: string;
    readonly os: string;
}

function productionLoadIo(): Omit<LoadIo, 'log'> {
    return {
        readLoad: () => loadavg()[0] ?? 0,
        sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    };
}

async function waitForQuietMachine(threshold: number, io: LoadIo): Promise<number> {
    let paused = 0;
    let load = io.readLoad();
    while (load > threshold) {
        io.log(`Machine busy (load ${load.toFixed(2)} above ${threshold}), pausing ${POLL_MILLISECONDS / 1000}s`);
        await io.sleep(POLL_MILLISECONDS);
        paused += POLL_MILLISECONDS;
        load = io.readLoad();
    }
    return paused;
}

function startSleepHold(): () => void {
    if (platform() !== 'darwin') {
        return () => {};
    }
    const child = spawn('caffeinate', ['-is', '-w', String(process.pid)], { stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return () => {
        child.kill();
    };
}

async function describeMachine(): Promise<MachineDescription> {
    const cpu = cpus()[0]?.model ?? 'unknown';
    if (platform() === 'darwin') {
        const model = await run('sysctl', ['-n', 'hw.model']);
        const version = await run('sw_vers', ['-productVersion']);
        return { model: model.stdout.trim(), cpu, os: `macOS ${version.stdout.trim()}` };
    }
    return { model: platform(), cpu, os: release() };
}

interface ProcessRow {
    readonly cpu: string;
    readonly pid: string;
    readonly name: string;
    readonly command: string;
}

// Each output has no header and puts the variable-width text last, so no column position is needed: macOS pads
// names in bytes, and a CPU of 1000% or more overflows its column.
function joinProcesses(usageOutput: string, namesOutput: string): ProcessRow[] {
    const names = new Map<string, string>();
    for (const line of namesOutput.split('\n')) {
        const match = /^\s*(\S+)(?: (.*))?$/s.exec(line);
        if (match?.[1] !== undefined) {
            names.set(match[1], (match[2] ?? '').trimEnd());
        }
    }
    const rows: ProcessRow[] = [];
    for (const line of usageOutput.split('\n')) {
        const match = /^\s*(\S+)\s+(\S+) *(.*)$/s.exec(line);
        if (match?.[1] !== undefined && match[2] !== undefined) {
            rows.push({ cpu: match[1], pid: match[2], name: names.get(match[2]) ?? '', command: match[3] ?? '' });
        }
    }
    return rows;
}

// procps-ng has no -r, so the rows are sorted here. The sort is stable, so equal ones keep ps's order.
function sortByCpu(rows: readonly ProcessRow[]): ProcessRow[] {
    return [...rows].sort((left, right) => Number(right.cpu) - Number(left.cpu));
}

function fitLine(line: string, width: number): string {
    const characters = Array.from(line);
    return characters.length <= width ? line : `${characters.slice(0, width - 1).join('')}…`;
}

// bench:compare logs to stdout; when that is piped (`| tee`), stderr's terminal is usually the one showing it. A
// terminal with no size set reports 0 columns, which says nothing about the width.
function logLineWidth(stdoutColumns: number | undefined, stderrColumns: number | undefined): number {
    return [stdoutColumns, stderrColumns].find((columns) => columns !== undefined && columns > 0) ?? DEFAULT_LINE_WIDTH;
}

function fitProcessTable(rows: readonly ProcessRow[], width: number): string {
    const cpuWidth = Math.max('%CPU'.length, ...rows.map((row) => row.cpu.length));
    const pidWidth = Math.max('PID'.length, ...rows.map((row) => row.pid.length));
    const header = { cpu: '%CPU', pid: 'PID', name: 'NAME', command: 'COMMAND' };
    return [header, ...rows]
        .map((row) =>
            fitLine(
                `${row.cpu.padStart(cpuWidth)} ${row.pid.padStart(pidWidth)} ${row.name.padEnd(NAME_WIDTH)} ${row.command}`,
                width,
            ),
        )
        .join('\n');
}

async function readProcesses(): Promise<ProcessRow[]> {
    // macOS ps prints %CPU with the locale's decimal separator, which Number() can't read if it's a comma. C.UTF-8
    // gives a point everywhere, and unlike C it doesn't escape non-ASCII bytes in a command line.
    const options = { env: { ...process.env, LC_ALL: 'C.UTF-8' } };
    const [usage, names] = await Promise.all([
        run('ps', ['-A', '-o', 'pcpu=', '-o', 'pid=', '-o', 'args='], options),
        run('ps', ['-A', '-o', 'pid=', '-o', 'ucomm='], options),
    ]);
    return joinProcesses(usage.stdout, names.stdout);
}

async function busiestProcesses(width: number): Promise<string> {
    return fitProcessTable(sortByCpu(await readProcesses()).slice(0, BUSIEST_PROCESS_COUNT), width);
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error instanceof Error && 'code' in error && error.code === 'EPERM';
    }
}

function parsePid(content: string): number | undefined {
    const trimmed = content.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
        return undefined;
    }
    return Number(trimmed);
}

function linkFailure(error: unknown, lockFile: string): unknown {
    if (isCode(error, 'ENOTSUP') || isCode(error, 'EPERM')) {
        return new ExpectedFailure(
            `The run lock needs hard links, which the file system holding ${dirname(lockFile)} doesn't support. ` +
                'Clone the repository onto APFS or another file system with hard links.',
        );
    }
    return error;
}

async function linkLock(lockFile: string): Promise<boolean> {
    const temporary = `${lockFile}.${process.pid}.${randomUUID()}`;
    await writeFile(temporary, String(process.pid));
    try {
        await link(temporary, lockFile);
        return true;
    } catch (error) {
        if (isCode(error, 'EEXIST')) {
            return false;
        }
        throw linkFailure(error, lockFile);
    } finally {
        await rm(temporary, { force: true });
    }
}

async function acquireRunLock(lockFile: string): Promise<() => Promise<void>> {
    await mkdir(dirname(lockFile), { recursive: true });
    for (;;) {
        if (await linkLock(lockFile)) {
            return () => rm(lockFile, { force: true });
        }
        const content = await readFile(lockFile, 'utf8').catch(() => undefined);
        if (content === undefined) {
            continue;
        }
        const holder = parsePid(content);
        if (holder !== undefined && isAlive(holder)) {
            throw new ExpectedFailure(`Another comparison is running (pid ${holder}, lock ${lockFile})`);
        }
        const claimed = `${lockFile}.stale.${process.pid}.${randomUUID()}`;
        try {
            await rename(lockFile, claimed);
        } catch (error) {
            if (isCode(error, 'ENOENT')) {
                continue;
            }
            throw error;
        }
        try {
            const claimedContent = await readFile(claimed, 'utf8');
            if (claimedContent !== content) {
                await link(claimed, lockFile);
            }
        } catch (error) {
            if (!isCode(error, 'EEXIST')) {
                throw error;
            }
        } finally {
            await rm(claimed, { force: true });
        }
    }
}

export {
    acquireRunLock,
    busiestProcesses,
    describeMachine,
    fitProcessTable,
    joinProcesses,
    LOAD_THRESHOLD,
    type LoadIo,
    linkFailure,
    logLineWidth,
    type MachineDescription,
    type ProcessRow,
    productionLoadIo,
    readProcesses,
    sortByCpu,
    startSleepHold,
    waitForQuietMachine,
};
