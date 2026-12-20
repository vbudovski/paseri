const DIFFERENCE_THRESHOLD = 0.02;
const PAIR_THRESHOLD = 15;
const ITERATIONS = 20;

interface MeasuredPair {
    readonly base: number;
    readonly head: number;
}

type Verdict = 'faster' | 'slower' | 'level';

interface CaseSummary {
    readonly baseMean: number;
    readonly headMean: number;
    readonly difference: number;
    readonly pairs: number;
    readonly headFasterPairs: number;
    readonly baseFasterPairs: number;
    readonly medianDifference: number;
    readonly baseVariation: number;
    readonly headVariation: number;
    readonly verdict: Verdict;
}

function mean(values: readonly number[]): number {
    let total = 0;
    for (const value of values) {
        total += value;
    }
    return total / values.length;
}

function variation(values: readonly number[]): number {
    if (values.length < 2) {
        return 0;
    }
    const center = mean(values);
    let squares = 0;
    for (const value of values) {
        squares += (value - center) ** 2;
    }
    return Math.sqrt(squares / (values.length - 1)) / center;
}

function median(values: readonly number[]): number {
    const sorted = values.toSorted((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) {
        return sorted[middle];
    }
    return (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(pairs: readonly MeasuredPair[]): CaseSummary {
    if (pairs.length === 0) {
        throw new RangeError('Cannot summarise zero pairs');
    }
    const bases = pairs.map((pair) => pair.base);
    const heads = pairs.map((pair) => pair.head);
    const baseMean = mean(bases);
    const headMean = mean(heads);
    const medianDifference = median(pairs.map((pair) => pair.head / pair.base - 1));
    const headFasterPairs = pairs.filter((pair) => pair.head < pair.base).length;
    const baseFasterPairs = pairs.filter((pair) => pair.base < pair.head).length;

    let verdict: Verdict = 'level';
    if (medianDifference <= -DIFFERENCE_THRESHOLD && headFasterPairs >= PAIR_THRESHOLD) {
        verdict = 'faster';
    } else if (medianDifference >= DIFFERENCE_THRESHOLD && baseFasterPairs >= PAIR_THRESHOLD) {
        verdict = 'slower';
    }

    return {
        baseMean,
        headMean,
        difference: headMean / baseMean - 1,
        pairs: pairs.length,
        headFasterPairs,
        baseFasterPairs,
        medianDifference,
        baseVariation: variation(bases),
        headVariation: variation(heads),
        verdict,
    };
}

function controlIsUnreliable(summary: CaseSummary): boolean {
    return summary.verdict !== 'level';
}

export {
    type CaseSummary,
    controlIsUnreliable,
    DIFFERENCE_THRESHOLD,
    ITERATIONS,
    type MeasuredPair,
    PAIR_THRESHOLD,
    summarize,
    type Verdict,
};
