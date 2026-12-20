import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import type { MeasuredPair, Verdict } from './verdict.ts';
import { controlIsUnreliable, summarize } from './verdict.ts';

function repeat(count: number, base: number, head: number): MeasuredPair[] {
    return Array.from({ length: count }, () => ({ base, head }));
}

const pairArbitrary = fc.record({
    base: fc.double({ min: 1, max: 1e6, noNaN: true }),
    head: fc.double({ min: 1, max: 1e6, noNaN: true }),
});

// The spec's rule (design, Verdicts): the median of head / base - 1 over the pairs, the mean of the two middle values
// for an even count; ties count for neither side.
function specVerdict(pairs: readonly MeasuredPair[]): Verdict {
    const differences = pairs.map((pair) => pair.head / pair.base - 1).toSorted((left, right) => left - right);
    const middle = Math.floor(differences.length / 2);
    const median =
        differences.length % 2 === 1
            ? (differences[middle] as number)
            : ((differences[middle - 1] as number) + (differences[middle] as number)) / 2;
    const headFaster = pairs.filter((pair) => pair.head < pair.base).length;
    const baseFaster = pairs.filter((pair) => pair.base < pair.head).length;
    if (median <= -0.02 && headFaster >= 15) {
        return 'faster';
    }
    if (median >= 0.02 && baseFaster >= 15) {
        return 'slower';
    }
    return 'level';
}

// Each run leans faster, slower or neither, with ratios around the 2% thresholds and some ties, so every verdict and
// both pair-count sides of 15 come up often. Ratios are whole basis points: fc.double crowds toward the lower bound.
function leaningPair(lean: -1 | 0 | 1): fc.Arbitrary<MeasuredPair> {
    const near = fc.integer({ min: 100, max: 350 }).map((basisPoints) => basisPoints / 10_000);
    const against = fc.integer({ min: 1, max: 300 }).map((basisPoints) => basisPoints / 10_000);
    const ratio =
        lean === 0
            ? fc.oneof(
                  near,
                  near.map((value) => -value),
                  fc.constant(0),
              )
            : fc.oneof(
                  { weight: 9, arbitrary: near.map((value) => lean * value) },
                  { weight: 1, arbitrary: fc.constant(0) },
                  { weight: 1, arbitrary: against.map((value) => -lean * value) },
              );
    return fc
        .record({ base: fc.integer({ min: 100, max: 1_000_000 }).map((hundredths) => hundredths / 100), ratio })
        .map(({ base, ratio: difference }) => ({ base, head: base * (1 + difference) }));
}

const runArbitrary = fc
    .tuple(fc.integer({ min: 15, max: 20 }), fc.constantFrom<-1 | 0 | 1>(-1, 0, 1))
    .chain(([count, lean]) => fc.array(leaningPair(lean), { minLength: count, maxLength: count }));

function assertWithEveryVerdict(check: (pairs: readonly MeasuredPair[], expected: Verdict) => void): void {
    const seen = new Map<Verdict, number>();
    fc.assert(
        fc.property(runArbitrary, (pairs) => {
            const expected = specVerdict(pairs);
            seen.set(expected, (seen.get(expected) ?? 0) + 1);
            check(pairs, expected);
        }),
        { numRuns: 500 },
    );
    expect([...seen.keys()].toSorted()).toEqual(['faster', 'level', 'slower']);
}

describe('summarize', () => {
    it('is faster at a -2% median with head faster in 15 pairs', () => {
        const summary = summarize([...repeat(15, 100, 98), ...repeat(5, 100, 101)]);
        expect(summary.medianDifference).toBeCloseTo(-0.02, 10);
        expect(summary.pairs).toBe(20);
        expect(summary.headFasterPairs).toBe(15);
        expect(summary.verdict).toBe('faster');
    });
    it('is level with head faster in only 14 pairs', () => {
        expect(summarize([...repeat(14, 100, 96), ...repeat(6, 100, 101)]).verdict).toBe('level');
    });
    it('is level at a -1.99% median', () => {
        expect(summarize([...repeat(15, 100, 98.01), ...repeat(5, 100, 101)]).verdict).toBe('level');
    });
    it("gives the verdict the spec's rule gives, for generated runs of 15 to 20 pairs", () => {
        assertWithEveryVerdict((pairs, expected) => {
            expect(summarize(pairs).verdict).toBe(expected);
        });
    });
    it('is slower at a +2% median with base faster in 15 pairs', () => {
        expect(summarize([...repeat(15, 100, 102), ...repeat(5, 100, 99)]).verdict).toBe('slower');
    });
    it('keeps a slowdown that one slow base process hides from the means', () => {
        const summary = summarize([...repeat(19, 100, 103), { base: 140, head: 103 }]);
        expect(summary.difference).toBeCloseTo(103 / 102 - 1, 10);
        expect(summary.verdict).toBe('slower');
    });
    it('averages the two middle values for an even count', () => {
        expect(summarize([...repeat(10, 100, 96), ...repeat(10, 100, 102)]).medianDifference).toBeCloseTo(-0.01, 10);
    });
    it('counts ties for neither side', () => {
        const summary = summarize(repeat(20, 100, 100));
        expect([summary.headFasterPairs, summary.baseFasterPairs, summary.baseVariation]).toEqual([0, 0, 0]);
    });
    it('takes the median of per-pair differences', () => {
        expect(summarize([...repeat(15, 100, 96), ...repeat(5, 100, 104)]).medianDifference).toBeCloseTo(-0.04, 10);
    });
    it('throws a RangeError for no pairs', () => {
        expect(() => summarize([])).toThrow(RangeError);
    });
    it('reports no variation for a single pair', () => {
        const summary = summarize([{ base: 100, head: 90 }]);
        expect([summary.baseVariation, summary.headVariation]).toEqual([0, 0]);
    });
    it('reports variation as the sample standard deviation over the mean', () => {
        const summary = summarize([
            { base: 90, head: 100 },
            { base: 110, head: 100 },
        ]);
        expect(summary.baseVariation).toBeCloseTo(Math.sqrt(200) / 100, 10);
        expect(summary.headVariation).toBe(0);
    });

    it('is always level with fewer than 15 pairs', () => {
        fc.assert(
            fc.property(fc.array(pairArbitrary, { minLength: 1, maxLength: 14 }), (pairs) => {
                expect(summarize(pairs).verdict).toBe('level');
            }),
        );
    });
    it('keeps the verdict when every value is scaled by a power of two', () => {
        fc.assert(
            fc.property(
                fc.array(pairArbitrary, { minLength: 1, maxLength: 30 }),
                fc.integer({ min: -10, max: 10 }),
                (pairs, exponent) => {
                    const scale = 2 ** exponent;
                    const scaled = pairs.map((pair) => ({ base: pair.base * scale, head: pair.head * scale }));
                    expect(summarize(scaled).verdict).toBe(summarize(pairs).verdict);
                },
            ),
        );
    });
});

describe('controlIsUnreliable', () => {
    it("is true exactly when the spec's rule gives a faster or slower verdict", () => {
        assertWithEveryVerdict((pairs, expected) => {
            expect(controlIsUnreliable(summarize(pairs))).toBe(expected !== 'level');
        });
    });
});
