import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import type { Spy } from '@std/testing/mock';
import { assertSpyCalls, spy } from '@std/testing/mock';
import type { MeasurementOutcome } from './process.ts';
import type { ExecutionHooks, PlannedPair, RunRecord, Side } from './schedule.ts';
import { CONTROL_CASE_ID, executeColumn, planColumn, progressLine } from './schedule.ts';

const success: MeasurementOutcome = {
    ok: true,
    measurement: { mean: 1, minimum: 1, maximum: 1, percentile75: 1, samples: 1 },
};
const failed: MeasurementOutcome = { ok: false, error: 'boom' };

function pair(iteration: number, caseId: string, kind: 'control' | 'case', first: Side, second: Side): PlannedPair {
    return { iteration, caseId, pair: kind, first, second };
}

function makeHooks(now?: () => number): {
    hooks: ExecutionHooks;
    records: RunRecord[];
    beforePair: Spy<unknown, [], Promise<void>>;
    progress: Spy<unknown, [line: string], void>;
} {
    const records: RunRecord[] = [];
    const beforePair = spy(() => Promise.resolve());
    const progress = spy((_line: string) => {});
    const hooks: ExecutionHooks = {
        beforePair,
        record: (run) => {
            records.push(run);
            return Promise.resolve();
        },
        progress,
        ...(now === undefined ? {} : { now }),
    };
    return { hooks, records, beforePair, progress };
}

describe('planColumn', () => {
    it('puts the control pair first and alternates the side order', () => {
        expect(planColumn(['a', 'b'], 2)).toEqual([
            pair(0, CONTROL_CASE_ID, 'control', 'base', 'control'),
            pair(0, 'a', 'case', 'base', 'head'),
            pair(0, 'b', 'case', 'base', 'head'),
            pair(1, CONTROL_CASE_ID, 'control', 'control', 'base'),
            pair(1, 'a', 'case', 'head', 'base'),
            pair(1, 'b', 'case', 'head', 'base'),
        ]);
    });
});

describe('executeColumn', () => {
    it('records both sides of each pair in order and calls beforePair once per pair', async () => {
        const plan = planColumn(['a'], 1);
        const { hooks, records, beforePair } = makeHooks();
        const measure = spy((_caseId: string, _side: Side) => Promise.resolve(success));
        await executeColumn('node-26', plan, measure, hooks);
        expect(records.map((run) => [run.column, run.caseId, run.pair, run.side])).toEqual([
            ['node-26', CONTROL_CASE_ID, 'control', 'base'],
            ['node-26', CONTROL_CASE_ID, 'control', 'control'],
            ['node-26', 'a', 'case', 'base'],
            ['node-26', 'a', 'case', 'head'],
        ]);
        assertSpyCalls(beforePair, 2);
        assertSpyCalls(measure, 4);
    });

    it('skips the later pairs of a case that failed, and keeps running the others', async () => {
        const plan = planColumn(['a', 'b'], 2);
        const { hooks, records } = makeHooks();
        const measure = spy((caseId: string, _side: Side) => Promise.resolve(caseId === 'a' ? failed : success));
        await executeColumn('node-26', plan, measure, hooks);
        const calledCases = measure.calls.map((call) => call.args[0]);
        expect(calledCases.filter((caseId) => caseId === 'a')).toHaveLength(2);
        expect(calledCases.filter((caseId) => caseId === 'b')).toHaveLength(4);
        expect(records.filter((run) => run.caseId === 'a' && run.iteration === 1)).toEqual([]);
    });

    it('does not let a control pair failure skip the ordinary case of the same id, nor the reverse', async () => {
        const plan = planColumn([CONTROL_CASE_ID], 2);
        const controlFails = spy((_caseId: string, side: Side) =>
            Promise.resolve(side === 'control' ? failed : success),
        );
        await executeColumn('c', plan, controlFails, makeHooks().hooks);
        const controlPairs = controlFails.calls.length;
        expect(controlPairs).toBe(2 + 4);

        const caseFails = spy((_caseId: string, side: Side) => Promise.resolve(side === 'head' ? failed : success));
        await executeColumn('c', plan, caseFails, makeHooks().hooks);
        expect(caseFails.calls.length).toBe(4 + 2);
    });

    it('sends progress at least 120 s apart and the final line once', async () => {
        let clock = 0;
        const { hooks, progress } = makeHooks(() => clock);
        const measure = spy((_caseId: string, _side: Side) => {
            clock += 50_000;
            return Promise.resolve(success);
        });
        await executeColumn('c', planColumn(['a'], 3), measure, hooks);
        expect(progress.calls.map((call) => call.args[0])).toEqual([
            'c (column 1 of 1): 4/12 runs, 0 failed, 3m 20s elapsed, about 6m 40s left in total',
            'c (column 1 of 1): 8/12 runs, 0 failed, 6m 40s elapsed, about 3m 20s left in total',
            'c (column 1 of 1): 12/12 runs, 0 failed, 10m 0s elapsed, about 0m 0s left in total',
        ]);
    });

    it('adds a final line when the last throttled line was for an earlier state', async () => {
        let clock = 0;
        const { hooks, progress } = makeHooks(() => clock);
        const measure = spy((_caseId: string, _side: Side) => {
            clock += 20_000;
            return Promise.resolve(success);
        });
        await executeColumn('c', planColumn(['a'], 2), measure, hooks);
        expect(progress.calls.map((call) => call.args[0])).toEqual([
            'c (column 1 of 1): 6/8 runs, 0 failed, 2m 0s elapsed, about 0m 40s left in total',
            'c (column 1 of 1): 8/8 runs, 0 failed, 2m 40s elapsed, about 0m 0s left in total',
        ]);
    });

    it('counts and estimates over the whole run, naming the column and its place', async () => {
        let clock = 1_000_000;
        const runStart = clock;
        const { hooks, progress } = makeHooks(() => clock);
        const measure = spy((_caseId: string, _side: Side) => {
            clock += 60_000;
            return Promise.resolve(success);
        });
        const plan = planColumn([], 3);

        await executeColumn('newest line', plan, measure, hooks, { index: 0, count: 2, runStart, failuresBefore: 0 });
        await executeColumn('newest stable', plan, measure, hooks, { index: 1, count: 2, runStart, failuresBefore: 0 });

        expect(progress.calls.map((call) => call.args[0])).toEqual([
            'newest line (column 1 of 2): 2/12 runs, 0 failed, 2m 0s elapsed, about 10m 0s left in total',
            'newest line (column 1 of 2): 4/12 runs, 0 failed, 4m 0s elapsed, about 8m 0s left in total',
            'newest line (column 1 of 2): 6/12 runs, 0 failed, 6m 0s elapsed, about 6m 0s left in total',
            'newest stable (column 2 of 2): 8/12 runs, 0 failed, 8m 0s elapsed, about 4m 0s left in total',
            'newest stable (column 2 of 2): 10/12 runs, 0 failed, 10m 0s elapsed, about 2m 0s left in total',
            'newest stable (column 2 of 2): 12/12 runs, 0 failed, 12m 0s elapsed, about 0m 0s left in total',
        ]);
    });

    it('counts the failures of earlier columns', async () => {
        let clock = 10_000;
        const { hooks, progress } = makeHooks(() => clock);
        const measure = spy((_caseId: string, _side: Side) => {
            clock += 1000;
            return Promise.resolve(success);
        });

        await executeColumn('newest stable', planColumn([], 1), measure, hooks, {
            index: 1,
            count: 2,
            runStart: 8000,
            failuresBefore: 2,
        });

        expect(progress.calls.map((call) => call.args[0])).toEqual([
            'newest stable (column 2 of 2): 4/4 runs, 2 failed, 0m 4s elapsed, about 0m 0s left in total',
        ]);
    });
});

describe('progressLine', () => {
    it('names the column and estimates the whole run from the time per run so far', () => {
        expect(
            progressLine({
                column: 'newest line',
                index: 0,
                count: 2,
                done: 3,
                total: 12,
                failures: 0,
                elapsedMilliseconds: 3000,
            }),
        ).toBe('newest line (column 1 of 2): 3/12 runs, 0 failed, 0m 3s elapsed, about 0m 9s left in total');
        expect(
            progressLine({
                column: 'newest stable',
                index: 1,
                count: 2,
                done: 9,
                total: 12,
                failures: 1,
                elapsedMilliseconds: 9000,
            }),
        ).toBe('newest stable (column 2 of 2): 9/12 runs, 1 failed, 0m 9s elapsed, about 0m 3s left in total');
    });

    it('gives hours and minutes from an hour up', () => {
        expect(
            progressLine({
                column: 'newest line',
                index: 0,
                count: 2,
                done: 120,
                total: 2640,
                failures: 0,
                elapsedMilliseconds: 360_000,
            }),
        ).toBe('newest line (column 1 of 2): 120/2640 runs, 0 failed, 6m 0s elapsed, about 2h 6m left in total');
    });
});
