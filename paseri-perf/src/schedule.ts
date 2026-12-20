import type { MeasurementOutcome } from './process.ts';

type Side = 'base' | 'head' | 'control';
type PairKind = 'control' | 'case';

const CONTROL_CASE_ID = 'real-world/order/compiled/safeParse/valid';
const PROGRESS_INTERVAL_MILLISECONDS = 120_000;

interface PlannedPair {
    readonly iteration: number;
    readonly caseId: string;
    readonly pair: PairKind;
    readonly first: Side;
    readonly second: Side;
}

interface RunRecord {
    readonly column: string;
    readonly iteration: number;
    readonly caseId: string;
    readonly pair: PairKind;
    readonly side: Side;
    readonly outcome: MeasurementOutcome;
}

interface ExecutionHooks {
    beforePair(): Promise<void>;
    record(run: RunRecord): Promise<void>;
    progress(line: string): void;
    readonly now?: () => number;
}

/** Where a column sits in the run, so its progress lines can count and estimate over the whole run. */
interface ColumnPlace {
    readonly index: number;
    readonly count: number;
    readonly runStart: number;
    readonly failuresBefore: number;
}

interface Progress {
    readonly column: string;
    readonly index: number;
    readonly count: number;
    readonly done: number;
    readonly total: number;
    readonly failures: number;
    readonly elapsedMilliseconds: number;
}

function planColumn(caseIds: readonly string[], iterations: number): PlannedPair[] {
    const planned: PlannedPair[] = [];
    for (let iteration = 0; iteration < iterations; iteration++) {
        const baseFirst = iteration % 2 === 0;
        planned.push({
            iteration,
            caseId: CONTROL_CASE_ID,
            pair: 'control',
            first: baseFirst ? 'base' : 'control',
            second: baseFirst ? 'control' : 'base',
        });
        for (const caseId of caseIds) {
            planned.push({
                iteration,
                caseId,
                pair: 'case',
                first: baseFirst ? 'base' : 'head',
                second: baseFirst ? 'head' : 'base',
            });
        }
    }
    return planned;
}

function formatDuration(milliseconds: number): string {
    const totalSeconds = Math.round(milliseconds / 1000);
    if (totalSeconds < 3600) {
        return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
    }
    const totalMinutes = Math.round(totalSeconds / 60);
    return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}

function progressLine(progress: Progress): string {
    const { column, index, count, done, total, failures, elapsedMilliseconds } = progress;
    const remainingMilliseconds = done === 0 ? 0 : (elapsedMilliseconds / done) * (total - done);
    return (
        `${column} (column ${index + 1} of ${count}): ${done}/${total} runs, ${failures} failed, ` +
        `${formatDuration(elapsedMilliseconds)} elapsed, about ${formatDuration(remainingMilliseconds)} left in total`
    );
}

async function executeColumn(
    column: string,
    pairs: readonly PlannedPair[],
    measure: (caseId: string, side: Side) => Promise<MeasurementOutcome>,
    hooks: ExecutionHooks,
    place?: ColumnPlace,
): Promise<RunRecord[]> {
    const now = hooks.now ?? Date.now;
    const records: RunRecord[] = [];
    const failedPairs = new Set<string>();
    const columnStart = now();
    // Every column runs the same planned pairs, so the columns before this one did exactly as many runs.
    const { index, count, runStart, failuresBefore } = place ?? {
        index: 0,
        count: 1,
        runStart: columnStart,
        failuresBefore: 0,
    };
    const total = pairs.length * 2 * count;
    let lastProgress = columnStart;
    let lastReportedDone = -1;
    let done = pairs.length * 2 * index;
    let failures = failuresBefore;
    const line = (current: number): string =>
        progressLine({ column, index, count, done, total, failures, elapsedMilliseconds: current - runStart });

    for (const planned of pairs) {
        const key = `${planned.pair}\u0000${planned.caseId}`;
        if (failedPairs.has(key)) {
            done += 2;
            continue;
        }
        await hooks.beforePair();
        for (const side of [planned.first, planned.second]) {
            const outcome = await measure(planned.caseId, side);
            const run: RunRecord = {
                column,
                iteration: planned.iteration,
                caseId: planned.caseId,
                pair: planned.pair,
                side,
                outcome,
            };
            records.push(run);
            await hooks.record(run);
            done++;
            if (!outcome.ok) {
                failures++;
                failedPairs.add(key);
            }
        }
        const current = now();
        if (current - lastProgress >= PROGRESS_INTERVAL_MILLISECONDS) {
            lastProgress = current;
            lastReportedDone = done;
            hooks.progress(line(current));
        }
    }
    if (lastReportedDone !== done) {
        hooks.progress(line(now()));
    }
    return records;
}

export {
    CONTROL_CASE_ID,
    type ColumnPlace,
    type ExecutionHooks,
    executeColumn,
    type PlannedPair,
    type Progress,
    planColumn,
    progressLine,
    type RunRecord,
    type Side,
};
