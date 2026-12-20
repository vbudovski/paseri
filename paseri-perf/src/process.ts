import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import type { Measurement } from '../harness/measure.ts';
import { messageOf } from './failure.ts';

type MeasurementOutcome =
    | { readonly ok: true; readonly measurement: Measurement }
    | { readonly ok: false; readonly error: string };

const PROCESS_TIMEOUT_MILLISECONDS = 30_000;
const STDERR_LINES = 20;
// A result is one small JSON line; past this, a stream is a runaway, and keeping it all would exhaust the runner.
const OUTPUT_LIMIT_BYTES = 1024 * 1024;
const FIGURE_FIELDS = ['mean', 'minimum', 'maximum', 'percentile75'] as const;

function isPositiveFigure(value: unknown): boolean {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isMeasurement(value: unknown): value is Measurement {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record: Record<string, unknown> = { ...value };
    return (
        FIGURE_FIELDS.every((field) => isPositiveFigure(record[field])) &&
        Number.isInteger(record.samples) &&
        isPositiveFigure(record.samples)
    );
}

function parseMeasurement(stdout: string): Measurement {
    const lines = stdout.split('\n').filter((line) => line.trim() !== '');
    const last = lines[lines.length - 1];
    if (last === undefined) {
        throw new Error('The process printed no measurement');
    }
    const parsed: unknown = JSON.parse(last);
    if (!isMeasurement(parsed)) {
        throw new Error(`Malformed measurement: ${last}`);
    }
    return {
        mean: parsed.mean,
        minimum: parsed.minimum,
        maximum: parsed.maximum,
        percentile75: parsed.percentile75,
        samples: parsed.samples,
    };
}

function failure(reason: string, stderr: string): MeasurementOutcome {
    const excerpt = stderr.split('\n').slice(0, STDERR_LINES).join('\n').trimEnd();
    return { ok: false, error: excerpt === '' ? reason : `${reason}\n${excerpt}` };
}

// Keeps whole chunks up to OUTPUT_LIMIT_BYTES and nothing from the first chunk that would pass it.
// Dropped chunks are still read, so the child can write and exit.
class OutputCollector {
    readonly #chunks: Buffer[] = [];
    #bytes = 0;
    #full = false;

    /** Returns false once the stream has gone past the limit. */
    add(chunk: Buffer): boolean {
        if (this.#full) {
            return false;
        }
        if (this.#bytes + chunk.length > OUTPUT_LIMIT_BYTES) {
            this.#full = true;
            return false;
        }
        this.#chunks.push(chunk);
        this.#bytes += chunk.length;
        return true;
    }

    text(): string {
        return Buffer.concat(this.#chunks).toString('utf8');
    }
}

function runMeasurement(
    nodeBinary: string,
    entryFile: string,
    timeoutMilliseconds: number,
    signal?: AbortSignal,
): Promise<MeasurementOutcome> {
    if (signal?.aborted) {
        return Promise.reject(signal.reason);
    }
    return new Promise((resolve, reject) => {
        // Its own process group keeps Ctrl-C away from it; the runner stops it on an abort or a timeout.
        const child = spawn(nodeBinary, [entryFile], {
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: true,
            ...(signal === undefined ? {} : { signal }),
        });
        const stdout = new OutputCollector();
        const stderr = new OutputCollector();
        let timedOut = false;
        let stdoutOverflowed = false;
        child.stdout.on('data', (chunk: Buffer) => {
            if (!stdout.add(chunk) && !stdoutOverflowed) {
                stdoutOverflowed = true;
                child.kill('SIGKILL');
            }
        });
        child.stderr.on('data', (chunk: Buffer) => {
            stderr.add(chunk);
        });
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
        }, timeoutMilliseconds);

        function settle(outcome: MeasurementOutcome): void {
            clearTimeout(timer);
            if (signal?.aborted) {
                reject(signal.reason);
            } else {
                resolve(outcome);
            }
        }

        child.on('error', (error) => {
            // An abort kills a running child; settling on 'close' tells the caller it has exited.
            if (signal?.aborted && child.pid !== undefined) {
                return;
            }
            settle({ ok: false, error: error.message });
        });
        child.on('close', (code, closeSignal) => {
            const stderrText = stderr.text();
            if (stdoutOverflowed) {
                settle(failure(`printed more than ${OUTPUT_LIMIT_BYTES / (1024 * 1024)} MB on stdout`, stderrText));
                return;
            }
            if (timedOut) {
                settle(failure(`timed out after ${timeoutMilliseconds / 1000} s`, stderrText));
                return;
            }
            if (closeSignal !== null) {
                settle(failure(`killed by ${closeSignal}`, stderrText));
                return;
            }
            if (code !== 0) {
                settle(failure(`exit code ${code}`, stderrText));
                return;
            }
            try {
                settle({ ok: true, measurement: parseMeasurement(stdout.text()) });
            } catch (error) {
                settle(failure(messageOf(error), stderrText));
            }
        });
    });
}

export { type MeasurementOutcome, PROCESS_TIMEOUT_MILLISECONDS, parseMeasurement, runMeasurement };
