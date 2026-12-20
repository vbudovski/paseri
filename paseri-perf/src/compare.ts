import { execFile } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { arch, homedir, loadavg, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { GroupName, SchemaDefinition } from '../cases/_definition.ts';
import { ALL_GROUPS, MATRICES } from '../cases/_definition.ts';
import type { CompareArguments } from './arguments.ts';
import type { CaseChoice, PerfCase } from './cases.ts';
import { chooseCases, expandDefinitions } from './cases.ts';
import { entryPath, entrySource } from './entry.ts';
import { ExpectedFailure, errorReason, HttpStatusError, messageOf } from './failure.ts';
import { choiceFromSelection, parseGroupMap, selectGroups } from './groups.ts';
import { isCode, isRecord } from './guards.ts';
import { filesWithChangedJavaScript, identicalCaseIds, loadTypeScript } from './identical.ts';
import { stopOnInterrupt, watchInterrupt } from './interrupt.ts';
import {
    acquireRunLock,
    busiestProcesses,
    describeMachine,
    LOAD_THRESHOLD,
    logLineWidth,
    productionLoadIo,
    startSleepHold,
    waitForQuietMachine,
} from './machine.ts';
import { CACHE_CHECKOUT, DEFAULT_LOCATIONS, readV8Version } from './node-binaries.ts';
import type { ColumnIo, ResolvedColumn } from './node-versions.ts';
import { pruneDownloads, resolveColumns } from './node-versions.ts';
import type { MeasurementOutcome } from './process.ts';
import { PROCESS_TIMEOUT_MILLISECONDS, runMeasurement } from './process.ts';
import type { GenerationManifest } from './refs.ts';
import {
    addWorktree,
    assertHasNpmBuild,
    assertSameGeneratedOutput,
    buildPackages,
    changedPublishedFiles,
    generateCompiled,
    installRef,
    mergeBase,
    removeWorktree,
    resolveCommit,
    uncommittedPublishedFiles,
} from './refs.ts';
import { readRepositoryUrl } from './remote.ts';
import type { ReportInput } from './report.ts';
import { renderReport } from './report.ts';
import type { RunContext } from './report-input.ts';
import { reportInput } from './report-input.ts';
import type { RunRecord, Side } from './schedule.ts';
import { CONTROL_CASE_ID, executeColumn, planColumn } from './schedule.ts';

interface CompareOptions extends CompareArguments {
    readonly repositoryRoot: string;
    readonly iterations: number;
    readonly includeIdentical: boolean;
    readonly log: (line: string) => void;
}

type CompareResult =
    | { readonly status: 'measured'; readonly runFolder: string }
    | { readonly status: 'nothing-to-measure' };

interface Resources {
    readonly releaseLock: () => Promise<void>;
    readonly worktrees: string[];
    readonly records: RunRecord[];
    scratchFolder?: string;
    installFolder?: string;
    stopSleepHold?: () => void;
    measuring?: Promise<MeasurementOutcome>;
}

interface CleanupOptions {
    readonly repositoryRoot: string;
    readonly log: (line: string) => void;
}

interface ResourceOptions extends CleanupOptions {
    readonly signals: Pick<EventEmitter, 'on' | 'off'>;
    readonly exit: (code: number) => void;
}

interface ChosenGroups {
    readonly choice: Omit<CaseChoice, 'only'>;
    readonly notMeasured: readonly string[];
}

const runFile = promisify(execFile);

const WORK_FOLDER = join('paseri-perf', '.work');
const SIDES: readonly Side[] = ['base', 'control', 'head'];

function isSchemaDefinition(value: unknown): value is SchemaDefinition {
    if (!isRecord(value) || !isRecord(value.inputs)) {
        return false;
    }
    const { group, name, schema, matrix, inputs, representative, includeIsAndStandard } = value;
    return (
        ALL_GROUPS.some((known) => known === group) &&
        typeof name === 'string' &&
        typeof schema === 'function' &&
        MATRICES.some((known) => known === matrix) &&
        'valid' in inputs &&
        'invalid' in inputs &&
        (matrix !== 'extra-keys' || 'extraKeys' in inputs) &&
        (representative === undefined ||
            (Array.isArray(representative) && representative.every((key) => typeof key === 'string'))) &&
        (includeIsAndStandard === undefined || includeIsAndStandard === true)
    );
}

async function loadDefinitions(installFolder: string): Promise<readonly SchemaDefinition[]> {
    const loaded: unknown = await import(pathToFileURL(join(installFolder, 'cases', 'index.ts')).href);
    if (!isRecord(loaded) || !Array.isArray(loaded.definitions) || !loaded.definitions.every(isSchemaDefinition)) {
        throw new Error(`${installFolder}/cases/index.ts does not export a list of case definitions`);
    }
    return loaded.definitions;
}

function keepInstalls(records: readonly RunRecord[]): boolean {
    return records.some((record) => !record.outcome.ok);
}

function runStamp(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

async function makeRunFolder(runsFolder: string, name: string): Promise<string> {
    await mkdir(runsFolder, { recursive: true });
    for (let attempt = 1; ; attempt++) {
        const folder = join(runsFolder, attempt === 1 ? name : `${name}-${attempt}`);
        try {
            await mkdir(folder);
            return folder;
        } catch (error) {
            if (!isCode(error, 'EEXIST')) {
                throw error;
            }
        }
    }
}

// A stalled nodejs.org then falls back to the installed versions, as an unreachable one does.
const INDEX_TIMEOUT_MILLISECONDS = 30_000;

async function fetchOk(url: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(url, init);
    if (!response.ok) {
        throw new HttpStatusError(`${url} answered ${response.status}`);
    }
    return response;
}

async function fetchIndexText(url: string, timeoutMilliseconds: number = INDEX_TIMEOUT_MILLISECONDS): Promise<string> {
    return (await fetchOk(url, { signal: AbortSignal.timeout(timeoutMilliseconds) })).text();
}

function productionColumnIo(log: (line: string) => void): ColumnIo {
    return {
        fetchText: (url) => fetchIndexText(url),
        locations: DEFAULT_LOCATIONS,
        platform: platform(),
        arch: arch(),
        download: async (url) => new Uint8Array(await (await fetchOk(url)).arrayBuffer()),
        readV8Version,
        log,
    };
}

async function collectWarnings(options: CompareOptions, base: string, baseTip: string): Promise<string[]> {
    const warnings: string[] = [];
    const uncommitted = await uncommittedPublishedFiles(options.repositoryRoot);
    if (uncommitted.length > 0) {
        warnings.push(`Uncommitted changes to published files are not measured: ${uncommitted.join(', ')}.`);
    }
    const sinceMergeBase = await changedPublishedFiles(options.repositoryRoot, base, baseTip);
    if (sinceMergeBase.length > 0) {
        warnings.push(
            `${options.baseRef} changed published files after the merge-base ${base.slice(0, 7)}, and this run does not measure them: ${sinceMergeBase.join(', ')}. Rebase or merge first to measure them.`,
        );
    }
    return warnings;
}

async function generateSide(installFolder: string, columns: readonly ResolvedColumn[]): Promise<GenerationManifest> {
    const stable = columns.find((column) => column.label === 'newest stable');
    if (stable === undefined) {
        throw new Error('No newest stable column');
    }
    const generated = join(installFolder, 'generated');
    const manifest = await generateCompiled(installFolder, stable.binary, generated);
    for (const other of columns.filter((column) => column !== stable)) {
        const check = join(installFolder, 'generated-check');
        await generateCompiled(installFolder, other.binary, check);
        await assertSameGeneratedOutput(generated, check);
    }
    return manifest;
}

async function chooseGroups(
    options: CompareOptions,
    changedJavaScript: readonly string[],
    groupMapFile: string,
): Promise<ChosenGroups | undefined> {
    const selection = selectGroups(changedJavaScript, parseGroupMap(JSON.parse(await readFile(groupMapFile, 'utf8'))));
    if (options.all || options.groups.length > 0) {
        const fullGroups = new Set<GroupName>(options.all ? ALL_GROUPS : options.groups);
        return { choice: { fullGroups, representativeGroups: new Set() }, notMeasured: selection.notMeasured };
    }
    if (selection.unmapped.length > 0) {
        throw new ExpectedFailure(
            `Unmapped published files:\n${selection.unmapped.join('\n')}\nName the groups to run.`,
        );
    }
    if (changedJavaScript.length === 0) {
        return undefined;
    }
    return { choice: choiceFromSelection(selection), notMeasured: selection.notMeasured };
}

function unmeasuredChangesMessage(chosen: ChosenGroups): readonly string[] | undefined {
    if (chosen.choice.fullGroups.size > 0 || chosen.choice.representativeGroups.size > 0) {
        return undefined;
    }
    return [
        'Nothing to measure: every changed file is outside what the suite measures:',
        ...chosen.notMeasured.map((file) => `  - ${file}`),
    ];
}

const RUN_FOLDER_REMOVED = 'Removed the run folder, which held nothing else.';

// After a file list, the note gets its own line so it doesn't read as part of the last path.
function withRemovalNote(lines: readonly string[]): readonly string[] {
    const [first] = lines;
    if (lines.length === 1 && first !== undefined) {
        return [`${first} ${RUN_FOLDER_REMOVED}`];
    }
    return [...lines, RUN_FOLDER_REMOVED];
}

// The folder holds only run.json and the installs at this point, so nothing in it outlives a run that measures nothing.
async function nothingToMeasure(
    runFolder: string,
    lines: readonly string[],
    log: (line: string) => void,
): Promise<CompareResult> {
    await rm(runFolder, { recursive: true, force: true });
    for (const line of withRemovalNote(lines)) {
        log(line);
    }
    return { status: 'nothing-to-measure' };
}

function newOnHeadIds(cases: readonly PerfCase[], baseManifest: GenerationManifest): Set<string> {
    const failedStages = new Map(baseManifest.failed.map((failure) => [failure.name, failure.stage]));
    const ids = cases.filter((perfCase) => {
        const stage = failedStages.get(perfCase.moduleName);
        return stage === 'construct' || (stage === 'compile' && perfCase.target === 'compiled');
    });
    return new Set(ids.map((perfCase) => perfCase.id));
}

async function moduleSizes(
    installs: Readonly<Record<Side, string>>,
    headManifest: GenerationManifest,
): Promise<ReportInput['moduleSizes']> {
    const sizeOf = async (install: string, name: string): Promise<number | undefined> =>
        (await stat(join(install, 'generated', `${name}.gen.ts`)).catch(() => undefined))?.size;
    return Promise.all(
        headManifest.generated.map(async (name) => ({
            name,
            baseBytes: await sizeOf(installs.base, name),
            headBytes: (await sizeOf(installs.head, name)) ?? 0,
        })),
    );
}

async function writeEntries(cases: readonly PerfCase[], installs: Readonly<Record<Side, string>>): Promise<void> {
    for (const side of SIDES) {
        for (const perfCase of cases) {
            const path = entryPath(installs[side], perfCase.id);
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, entrySource(perfCase));
        }
    }
}

// The list only informs; the go-ahead comes from the load average, so a system without ps still runs.
async function describeBusiestProcesses(listBusiestProcesses: () => Promise<string>): Promise<string> {
    try {
        return `Busiest processes:\n${await listBusiestProcesses()}`;
    } catch (error) {
        return `Busiest processes unavailable: ${errorReason(error)}`;
    }
}

async function checkLoad(
    force: boolean,
    log: (line: string) => void,
    listBusiestProcesses: () => Promise<string>,
): Promise<void> {
    const load = loadavg()[0] ?? 0;
    log(`Load average ${load.toFixed(2)}. ${await describeBusiestProcesses(listBusiestProcesses)}`);
    if (load > LOAD_THRESHOLD && !force) {
        throw new ExpectedFailure(`Machine busy (load ${load.toFixed(2)}). Close other work or pass --force.`);
    }
}

async function measure(
    binary: string,
    installFolder: string,
    caseId: string,
    signal: AbortSignal,
): Promise<MeasurementOutcome> {
    try {
        return await runMeasurement(binary, entryPath(installFolder, caseId), PROCESS_TIMEOUT_MILLISECONDS, signal);
    } catch (error) {
        if (signal.aborted) {
            throw error;
        }
        return { ok: false, error: messageOf(error) };
    }
}

async function attempt(log: (line: string) => void, failure: string, step: () => unknown): Promise<void> {
    try {
        await step();
    } catch (error) {
        log(`Cleanup could not ${failure}: ${messageOf(error)}`);
    }
}

async function releaseResources(resources: Resources, options: CleanupOptions): Promise<void> {
    const { log } = options;
    await attempt(log, 'stop the sleep hold', () => resources.stopSleepHold?.());
    await resources.measuring?.catch(() => undefined);
    for (const worktree of resources.worktrees) {
        await attempt(log, `remove the worktree ${worktree}, so it is left behind`, () =>
            removeWorktree(options.repositoryRoot, worktree),
        );
    }
    const { scratchFolder, installFolder } = resources;
    if (scratchFolder !== undefined) {
        await attempt(log, `remove ${scratchFolder}, so it is left behind`, () =>
            rm(scratchFolder, { recursive: true, force: true }),
        );
    }
    if (installFolder !== undefined && keepInstalls(resources.records)) {
        log(`Kept the installs to re-run the failed processes: ${installFolder}`);
    } else if (installFolder !== undefined) {
        await attempt(log, `remove ${installFolder}, so it is left behind`, () =>
            rm(installFolder, { recursive: true, force: true }),
        );
    }
    await attempt(log, 'release the lock', resources.releaseLock);
}

async function withResources<Result>(
    releaseLock: () => Promise<void>,
    options: ResourceOptions,
    run: (resources: Resources, signal: AbortSignal) => Promise<Result>,
): Promise<Result> {
    const resources: Resources = { releaseLock, worktrees: [], records: [] };
    let cleaning: Promise<void> | undefined;
    const cleanup = (): Promise<void> => {
        cleaning ??= releaseResources(resources, options);
        return cleaning;
    };
    const interruption = watchInterrupt(options.signals, cleanup, options.exit, options.log);
    try {
        return await run(resources, interruption.signal);
    } finally {
        await cleanup();
        interruption.remove();
    }
}

// Every worktree of a repository shares its common git folder, so a run in one worktree blocks a run in another.
async function runLockFile(repositoryRoot: string): Promise<string> {
    const { stdout } = await runFile('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
        cwd: repositoryRoot,
    });
    return join(stdout.trim(), 'paseri-perf-compare.lock');
}

async function compare(options: CompareOptions): Promise<CompareResult> {
    const releaseLock = await acquireRunLock(await runLockFile(options.repositoryRoot));
    return withResources(
        releaseLock,
        { ...options, signals: process, exit: (code) => process.exit(code) },
        (resources, signal) => runComparison(options, resources, signal),
    );
}

async function runComparison(
    options: CompareOptions,
    resources: Resources,
    signal: AbortSignal,
): Promise<CompareResult> {
    const { repositoryRoot, log } = options;
    const head = await resolveCommit(repositoryRoot, 'HEAD');
    const baseTip = await resolveCommit(repositoryRoot, options.baseRef);
    const base = await mergeBase(repositoryRoot, baseTip, head);
    const repositoryUrl = await readRepositoryUrl(repositoryRoot);
    const warnings = await collectWarnings(options, base, baseTip);
    for (const warning of warnings) {
        log(`Warning: ${warning}`);
    }

    const changed = await changedPublishedFiles(repositoryRoot, base, head);
    if (changed.length === 0 && options.groups.length === 0 && !options.all && !options.includeIdentical) {
        log(`Nothing to measure: no published file changed between ${base.slice(0, 7)} and ${head.slice(0, 7)}.`);
        return { status: 'nothing-to-measure' };
    }
    await checkLoad(options.force, log, () =>
        busiestProcesses(logLineWidth(process.stdout.columns, process.stderr.columns)),
    );

    const resolution = await resolveColumns(productionColumnIo(log));
    const { columns, versionCheckSkip } = resolution;
    await pruneDownloads(
        {
            cacheDirectory: DEFAULT_LOCATIONS.cacheDirectory,
            cacheCheckout: CACHE_CHECKOUT,
            comparedRepository: repositoryRoot,
        },
        resolution,
    );
    for (const column of columns) {
        log(`${column.label}: Node ${column.version}, V8 ${column.v8}`);
    }

    const startedAt = new Date();
    const runFolder = await makeRunFolder(
        join(repositoryRoot, WORK_FOLDER, 'runs'),
        `${runStamp(startedAt)}-${base.slice(0, 7)}-${head.slice(0, 7)}`,
    );
    const baseHeader = { ref: options.baseRef, tip: baseTip, mergeBase: base };
    const runJson = { base: baseHeader, head, startedAt: startedAt.toISOString(), columns };
    await writeFile(join(runFolder, 'run.json'), `${JSON.stringify(runJson, null, 4)}\n`);
    log(`Run folder: ${runFolder}`);

    resources.scratchFolder = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-')));
    const commits: Record<Side, string> = { base, control: base, head };
    const worktrees = { base: '', control: '', head: '' };
    for (const side of SIDES) {
        worktrees[side] = join(resources.scratchFolder, side);
        await addWorktree(repositoryRoot, commits[side], worktrees[side]);
        resources.worktrees.push(worktrees[side]);
    }

    resources.installFolder = join(runFolder, 'install');
    const installs = { base: '', control: '', head: '' };
    await assertHasNpmBuild(worktrees.base, base);
    for (const side of SIDES) {
        log(`Building and installing ${side} (${commits[side].slice(0, 7)})`);
        installs[side] = join(resources.installFolder, side);
        await buildPackages(worktrees[side]);
        await installRef(worktrees[side], installs[side], join(worktrees.head, 'paseri-perf'));
    }

    log('Generating compiled modules');
    const baseManifest = await generateSide(installs.base, columns);
    const headManifest = await generateSide(installs.head, columns);
    await generateSide(installs.control, columns);

    const definitions = await loadDefinitions(installs.head);
    const typescript = loadTypeScript(installs.head);
    const changedJavaScript = await filesWithChangedJavaScript(changed, worktrees.base, worktrees.head, typescript);
    const groupMapFile = join(worktrees.head, 'paseri-perf', 'groups.json');
    const chosenGroups = await chooseGroups(options, changedJavaScript, groupMapFile);
    if (chosenGroups === undefined) {
        return nothingToMeasure(
            runFolder,
            [
                `Nothing to measure: no published file's JavaScript changed between ${base.slice(0, 7)} and ${head.slice(0, 7)}.`,
            ],
            log,
        );
    }
    const unmeasured = unmeasuredChangesMessage(chosenGroups);
    if (unmeasured !== undefined) {
        return nothingToMeasure(runFolder, unmeasured, log);
    }

    const allCases = expandDefinitions(definitions);
    const only = options.only === undefined ? {} : { only: options.only };
    const cases = chooseCases(allCases, { ...chosenGroups.choice, ...only });
    const skipped = options.includeIdentical
        ? new Set<string>()
        : await identicalCaseIds(cases, worktrees, installs, typescript);
    const newOnHead = newOnHeadIds(cases, baseManifest);
    const measured = cases.filter((perfCase) => !skipped.has(perfCase.id) && !newOnHead.has(perfCase.id));
    if (measured.length === 0) {
        return nothingToMeasure(
            runFolder,
            [`Nothing to measure: none of the ${cases.length} chosen cases runs changed code on both sides.`],
            log,
        );
    }

    const control = allCases.find((perfCase) => perfCase.id === CONTROL_CASE_ID);
    if (control === undefined) {
        throw new Error(`Head has no control case ${CONTROL_CASE_ID}`);
    }
    await writeEntries([control, ...measured.filter((perfCase) => perfCase !== control)], installs);

    resources.stopSleepHold = startSleepHold();

    const context: RunContext = {
        baseRef: options.baseRef,
        repositoryRoot: options.repositoryRoot,
        homeFolder: homedir(),
        installs,
        header: {
            base: baseHeader,
            head,
            repositoryUrl,
            date: startedAt.toISOString(),
            machine: await describeMachine(),
            versionCheckSkip,
        },
        warnings,
        columns,
        cases,
        skipped,
        newOnHead,
        moduleSizes: await moduleSizes(installs, headManifest),
        notMeasured: chosenGroups.notMeasured,
        iterations: options.iterations,
    };
    const measuredIds = measured.map((perfCase) => perfCase.id);
    const pausedMilliseconds = new Map<string, number>();
    const loadIo = { ...productionLoadIo(), log };
    const runStart = Date.now();
    for (const [index, column] of columns.entries()) {
        log(`Measuring ${measuredIds.length} cases on ${column.label} (Node ${column.version})`);
        let paused = 0;
        const failuresBefore = resources.records.filter((record) => !record.outcome.ok).length;
        await executeColumn(
            column.label,
            planColumn(measuredIds, options.iterations),
            (caseId, side) => {
                resources.measuring = measure(column.binary, installs[side], caseId, signal);
                return resources.measuring;
            },
            stopOnInterrupt(signal, {
                beforePair: async () => {
                    paused += await waitForQuietMachine(LOAD_THRESHOLD, loadIo);
                },
                record: async (run) => {
                    resources.records.push(run);
                    await appendFile(join(runFolder, 'results.jsonl'), `${JSON.stringify(run)}\n`);
                },
                progress: log,
            }),
            { index, count: columns.length, runStart, failuresBefore },
        );
        pausedMilliseconds.set(column.label, paused);
        await writeFile(
            join(runFolder, 'report.md'),
            renderReport(reportInput(context, resources.records, pausedMilliseconds)),
        );
    }
    log(`Report: ${join(runFolder, 'report.md')}`);
    return { status: 'measured', runFolder };
}

export {
    type CleanupOptions,
    type CompareOptions,
    type CompareResult,
    checkLoad,
    compare,
    fetchIndexText,
    keepInstalls,
    makeRunFolder,
    newOnHeadIds,
    type ResourceOptions,
    type Resources,
    unmeasuredChangesMessage,
    withRemovalNote,
    withResources,
};
