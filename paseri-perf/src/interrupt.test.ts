import { EventEmitter } from 'node:events';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCall, assertSpyCalls, spy } from '@std/testing/mock';
import { keepInstalls } from './compare.ts';
import { cleanupOnInterrupt, stopOnInterrupt, watchInterrupt } from './interrupt.ts';
import type { MeasurementOutcome } from './process.ts';
import type { ExecutionHooks, RunRecord, Side } from './schedule.ts';
import { executeColumn, planColumn } from './schedule.ts';

describe('cleanupOnInterrupt', () => {
    const EXIT_CODES = [
        ['SIGINT', 130],
        ['SIGTERM', 143],
        ['SIGHUP', 129],
        ['SIGQUIT', 131],
    ] as const;

    for (const [signal, code] of EXIT_CODES) {
        it(`cleans up once and exits with ${code} on ${signal}`, async () => {
            const signals = new EventEmitter();
            const exited = Promise.withResolvers<void>();
            const cleanup = spy(() => Promise.resolve());
            const exit = spy((_code: number) => exited.resolve());
            cleanupOnInterrupt(signals, cleanup, exit, () => {});

            signals.emit(signal);
            await exited.promise;

            assertSpyCalls(cleanup, 1);
            assertSpyCalls(exit, 1);
            assertSpyCall(exit, 0, { args: [code] });
        });
    }

    it('ignores every later signal until cleanup has finished, then exits for the first', async () => {
        const signals = new EventEmitter();
        const cleaning = Promise.withResolvers<void>();
        const exited = Promise.withResolvers<void>();
        const cleanup = spy(() => cleaning.promise);
        const exit = spy((_code: number) => exited.resolve());
        const log = spy((_line: string) => {});
        const remove = cleanupOnInterrupt(signals, cleanup, exit, log);

        signals.emit('SIGHUP');
        signals.emit('SIGHUP');
        signals.emit('SIGINT');
        // After a signal, remove() leaves the listeners in place, so a later signal still meets a handler.
        remove();

        assertSpyCalls(cleanup, 1);
        assertSpyCalls(log, 1);
        assertSpyCalls(exit, 0);
        for (const [signal] of EXIT_CODES) {
            expect(signals.listenerCount(signal)).toBe(1);
        }

        cleaning.resolve();
        await exited.promise;

        assertSpyCalls(exit, 1);
        assertSpyCall(exit, 0, { args: [129] });
    });

    it('returns a function that removes the listeners', () => {
        const signals = new EventEmitter();
        const remove = cleanupOnInterrupt(
            signals,
            () => Promise.resolve(),
            () => {},
            () => {},
        );

        remove();

        for (const [signal] of EXIT_CODES) {
            expect(signals.listenerCount(signal)).toBe(0);
        }
    });
});

describe('interrupting a column', () => {
    const success: MeasurementOutcome = {
        ok: true,
        measurement: { mean: 1, minimum: 1, maximum: 1, percentile75: 1, samples: 30 },
    };

    function setUp() {
        const signals = new EventEmitter();
        const exited = Promise.withResolvers<void>();
        const cleanup = spy(() => Promise.resolve());
        const exit = spy((_code: number) => exited.resolve());
        const interruption = watchInterrupt(signals, cleanup, exit, () => {});
        const records: RunRecord[] = [];
        const hooks: ExecutionHooks = {
            beforePair: () => Promise.resolve(),
            record: (run) => {
                records.push(run);
                return Promise.resolve();
            },
            progress: () => {},
        };
        return { signals, exited, cleanup, exit, interruption, records, hooks };
    }

    it('starts no measurement after an interrupt mid-run and records no failure for that run', async () => {
        const { signals, exited, cleanup, exit, interruption, records, hooks } = setUp();
        // Like runMeasurement: a run in flight when the signal aborts rejects with the abort reason.
        const measure = spy((caseId: string, side: Side): Promise<MeasurementOutcome> => {
            if (caseId === 'b' && side === 'head') {
                signals.emit('SIGINT');
            }
            return interruption.signal.aborted ? Promise.reject(interruption.signal.reason) : Promise.resolve(success);
        });

        await expect(
            executeColumn(
                'newest stable',
                planColumn(['a', 'b'], 3),
                measure,
                stopOnInterrupt(interruption.signal, hooks),
            ),
        ).rejects.toThrow('Interrupted');
        await exited.promise;

        assertSpyCalls(measure, 6);
        expect(records).toHaveLength(5);
        expect(keepInstalls(records)).toBe(false);
        assertSpyCalls(cleanup, 1);
        assertSpyCall(exit, 0, { args: [130] });
    });

    it('starts no measurement after an interrupt while waiting for a quiet machine', async () => {
        const { signals, exited, interruption, records, hooks } = setUp();
        const measure = spy((_caseId: string, _side: Side): Promise<MeasurementOutcome> => Promise.resolve(success));
        const waiting: ExecutionHooks = {
            ...hooks,
            beforePair: () => {
                if (measure.calls.length === 4) {
                    signals.emit('SIGTERM');
                }
                return Promise.resolve();
            },
        };

        await expect(
            executeColumn(
                'newest stable',
                planColumn(['a', 'b'], 3),
                measure,
                stopOnInterrupt(interruption.signal, waiting),
            ),
        ).rejects.toThrow('Interrupted');
        await exited.promise;

        assertSpyCalls(measure, 4);
        expect(keepInstalls(records)).toBe(false);
    });
});
