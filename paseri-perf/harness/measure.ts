interface Measurement {
    readonly mean: number;
    readonly minimum: number;
    readonly maximum: number;
    readonly percentile75: number;
    readonly samples: number;
}

const WARM_UP_MILLISECONDS = 500;
const INITIAL_BATCH = 1000;
const MINIMUM_BATCH_MILLISECONDS = 15;
const SAMPLE_COUNT = 30;

// biome-ignore lint/correctness/noUnusedVariables: storing each result keeps V8 from dropping the call as dead code.
let sink: unknown;

function measureCall<Input>(input: Input, call: (input: Input) => unknown): Measurement {
    const inputs: readonly [Input, Input] = [input, input];

    function loop(count: number): void {
        for (let index = 0; index < count; index++) {
            sink = call(inputs[index & 1]);
        }
    }

    const warmUpEnd = performance.now() + WARM_UP_MILLISECONDS;
    while (performance.now() < warmUpEnd) {
        loop(INITIAL_BATCH);
    }

    let batch = INITIAL_BATCH;
    for (;;) {
        const start = performance.now();
        loop(batch);
        if (performance.now() - start >= MINIMUM_BATCH_MILLISECONDS) {
            break;
        }
        batch *= 2;
    }

    const samples: number[] = [];
    for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
        const start = performance.now();
        loop(batch);
        samples.push(((performance.now() - start) * 1e6) / batch);
    }
    samples.sort((left, right) => left - right);

    return {
        mean: samples.reduce((total, value) => total + value, 0) / samples.length,
        minimum: samples[0],
        maximum: samples[samples.length - 1],
        percentile75: samples[Math.floor(0.75 * (samples.length - 1))],
        samples: samples.length,
    };
}

export { type Measurement, measureCall };
