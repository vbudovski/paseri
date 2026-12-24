import { isDeepStrictEqual } from 'node:util';
import { expect } from '@std/expect';
import { PaseriError } from '../src/index.ts';
import type { AnySchema } from './kind.ts';

function printed(value: unknown): string {
    return Deno.inspect(value, { depth: 20, sorted: true, iterableLimit: 100, strAbbreviateSize: 1000 });
}

/**
 * Deep equality that treats `-0` and `0` as different. `@std/expect` does not. `isDeepStrictEqual` treats all Temporal
 * values of one type as equal, so this also compares the printed text.
 */
function sameValue(left: unknown, right: unknown): boolean {
    return isDeepStrictEqual(left, right) && printed(left) === printed(right);
}

type Message = { readonly path: readonly PropertyKey[]; readonly message: string };
type Expected =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly messages: readonly Message[] };

// The documentation gives no order for sibling issues.
function sortedMessages(messages: readonly Message[]): string[] {
    return messages.map(({ path, message }) => `${Deno.inspect(path)} ${message}`).sort();
}

function expectOutcome(schema: AnySchema, input: unknown, expected: Expected): void {
    const result = schema.safeParse(input);
    expect(schema.is(input)).toBe(expected.ok);
    if (!expected.ok) {
        expect(result.ok ? 'accepted' : sortedMessages(result.messages())).toEqual(sortedMessages(expected.messages));
        expect(() => schema.parse(input)).toThrow(PaseriError);
        return;
    }
    expect(result.ok ? [] : result.messages()).toEqual([]);
    for (const value of [result.ok ? result.value : undefined, schema.parse(input)]) {
        if (!sameValue(value, expected.value)) {
            throw new Error(`Expected ${printed(expected.value)}, got ${printed(value)}`);
        }
    }
}

let share = 1;

function drawShareOfRuns(newShare: number): void {
    share = newShare;
}

function propertyOptions(defaultRuns: number): { numRuns: number } {
    const override = Deno.env.get('PASERI_PROPERTY_RUNS');
    if (override === undefined) {
        return { numRuns: Math.ceil(defaultRuns * share) };
    }
    const numRuns = Number(override);
    if (!Number.isSafeInteger(numRuns) || numRuns < 1) {
        throw new Error(`PASERI_PROPERTY_RUNS must be a positive integer, got '${override}'.`);
    }
    return { numRuns };
}

export { drawShareOfRuns, type Expected, expectOutcome, type Message, printed, propertyOptions, sameValue };
