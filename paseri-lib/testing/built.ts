import fc from 'fast-check';
import type { Message } from './assertions.ts';
import type { BuiltValue, Fault, Nested, Spec } from './kind.ts';
import { defineValue, type Field, type Mode } from './object-input.ts';
import type { SizeCheck } from './sizes.ts';

function unchanged(values: fc.Arbitrary<unknown>): fc.Arbitrary<BuiltValue> {
    return values.map((value) => ({ input: value, output: value }));
}

function eitherOf<T>(...choices: readonly (fc.Arbitrary<T> | undefined)[]): fc.Arbitrary<T> | undefined {
    const known = choices.filter((choice) => choice !== undefined);
    return known.length === 0 ? undefined : fc.oneof(...known);
}

/** The one value that a wrapper itself accepts and returns unchanged, or a value for its inner schema. */
function alsoAccepting(
    value: null | undefined,
    inner: fc.Arbitrary<BuiltValue> | undefined,
): fc.Arbitrary<BuiltValue> | undefined {
    return eitherOf(
        unchanged(fc.constant(value)),
        onlyWhere(inner, ({ input }) => input !== value),
    );
}

/** Undefined if no value in a sample passes, because the filter would then never end. */
function onlyWhere<T>(values: fc.Arbitrary<T> | undefined, passes: (value: T) => boolean): fc.Arbitrary<T> | undefined {
    if (values === undefined || !fc.sample(values, { numRuns: 20, seed: 1 }).some(passes)) {
        return undefined;
    }
    return values.filter(passes);
}

const sizeRanges: Record<SizeCheck, { readonly minLength: number; readonly maxLength: number }> = {
    none: { minLength: 0, maxLength: 3 },
    min: { minLength: 1, maxLength: 3 },
    max: { minLength: 0, maxLength: 2 },
    exact: { minLength: 2, maxLength: 2 },
};

function validList(
    child: fc.Arbitrary<BuiltValue> | undefined,
    check: SizeCheck,
): fc.Arbitrary<BuiltValue[]> | undefined {
    const range = sizeRanges[check];
    if (child === undefined) {
        return range.minLength === 0 ? fc.constant([]) : undefined;
    }
    return fc.array(child, range);
}

function listOf(children: readonly BuiltValue[]): BuiltValue {
    return { input: children.map(({ input }) => input), output: children.map(({ output }) => output) };
}

function sameKey(left: unknown, right: unknown): boolean {
    return left === right || (Number.isNaN(left) && Number.isNaN(right));
}

function collide(left: BuiltValue, right: BuiltValue): boolean {
    return sameKey(left.input, right.input) || sameKey(left.output, right.output);
}

function hasDistinct(child: fc.Arbitrary<BuiltValue>, count: number): boolean {
    if (count < 2) {
        return true;
    }
    const distinct: BuiltValue[] = [];
    for (const drawn of fc.sample(child, { numRuns: 20, seed: 1 })) {
        if (!distinct.some((other) => collide(other, drawn))) {
            distinct.push(drawn);
        }
    }
    return distinct.length >= count;
}

/** Call `hasDistinct` first. With too few different children, the filter never ends. */
function distinctOf(child: fc.Arbitrary<BuiltValue>, count: number): fc.Arbitrary<BuiltValue[]> {
    return fc
        .uniqueArray(child, { minLength: count, maxLength: count, comparator: collide })
        .filter((children) => children.length === count);
}

/** `validList` for set elements and map keys, which must be different before and after parsing. */
function validDistinctList(
    child: fc.Arbitrary<BuiltValue> | undefined,
    check: SizeCheck,
): fc.Arbitrary<BuiltValue[]> | undefined {
    const range = sizeRanges[check];
    if (child === undefined) {
        return range.minLength === 0 ? fc.constant([]) : undefined;
    }
    if (!hasDistinct(child, range.minLength)) {
        return undefined;
    }
    return fc
        .uniqueArray(child, { ...range, comparator: collide })
        .filter((children) => children.length >= range.minLength);
}

// The mode tells Paseri to remove or keep these. An object with an undefined `constructor` is not plain.
const unknownKeys = ['x', 'toString', 'constructor', '__proto__'];

function objectWith(entries: readonly (readonly [string, unknown])[]): object {
    const target = {};
    for (const [key, value] of entries) {
        defineValue(target, key, value, true);
    }
    return target;
}

const absent: unique symbol = Symbol('absent');

type ValidField = readonly [name: string, value: fc.Arbitrary<BuiltValue | typeof absent>, spec: Spec | undefined];

function validFields(fields: readonly Field[], nested: Nested): ValidField[] | undefined {
    const valid: ValidField[] = [];
    for (const [name, spec] of fields) {
        const present = nested.validInput(spec);
        const choices: fc.Arbitrary<BuiltValue | typeof absent>[] = [];
        if (present !== undefined) {
            choices.push(present, present);
        }
        if (nested.whenAbsent(spec) !== undefined) {
            choices.push(fc.constant(absent));
        }
        if (choices.length === 0) {
            return undefined;
        }
        valid.push([name, fc.oneof(...choices), spec]);
    }
    return valid;
}

function unknownKeysBeside(names: readonly string[]): string[] {
    return unknownKeys.filter((key) => !names.includes(key));
}

function validObject(
    fields: readonly ValidField[],
    mode: Mode,
    nested: Nested,
    fieldNames: readonly string[] = fields.map(([name]) => name),
): fc.Arbitrary<BuiltValue> {
    const extraKeys = mode === 'strict' ? fc.constant([]) : fc.subarray(unknownKeysBeside(fieldNames));
    return fc.tuple(fc.tuple(...fields.map(([, value]) => value)), extraKeys).map(([values, extras]) => {
        const input: [string, unknown][] = [];
        const output: [string, unknown][] = [];
        values.forEach((value, index) => {
            const [name, , spec] = fields[index];
            if (value !== absent) {
                input.push([name, value.input]);
                output.push([name, value.output]);
                return;
            }
            const missing = spec === undefined ? undefined : nested.whenAbsent(spec);
            if (missing?.filled) {
                output.push([name, missing.value]);
            }
        });
        const extraEntries = extras.map((key): [string, unknown] => [key, 1]);
        return {
            input: objectWith([...input, ...extraEntries]),
            output: objectWith(mode === 'passthrough' ? [...output, ...extraEntries] : output),
        };
    });
}

function faults(values: fc.Arbitrary<unknown>, message: string): fc.Arbitrary<Fault> {
    return values.map((input) => ({ input, messages: [{ path: [], message }] }));
}

function nestedMessages(fault: Fault, ...keys: readonly PropertyKey[]): Message[] {
    return fault.messages.map(({ path, message }) => ({ path: [...keys, ...path], message }));
}

type FaultyList = { readonly inputs: readonly unknown[]; readonly index: number; readonly fault: Fault };

/** A set or map needs `distinct`. */
function faultyList(
    fault: fc.Arbitrary<Fault> | undefined,
    child: fc.Arbitrary<BuiltValue> | undefined,
    check: SizeCheck,
    distinct: boolean,
): fc.Arbitrary<FaultyList> | undefined {
    const range = sizeRanges[check];
    if (fault === undefined || (child === undefined && range.minLength > 1)) {
        return undefined;
    }
    const siblingRange = { minLength: Math.max(0, range.minLength - 1), maxLength: range.maxLength - 1 };
    let siblings: fc.Arbitrary<BuiltValue[]> = fc.constant([]);
    if (child !== undefined) {
        siblings = distinct
            ? fc
                  .uniqueArray(child, { ...siblingRange, comparator: collide })
                  .filter((children) => children.length >= siblingRange.minLength)
            : fc.array(child, siblingRange);
    }
    return fc.tuple(siblings, fault, fc.nat()).map(([valid, drawnFault, position]) => {
        const index = position % (valid.length + 1);
        const inputs = valid.map(({ input }) => input);
        return { inputs: inputs.toSpliced(index, 0, drawnFault.input), index, fault: drawnFault };
    });
}

type WrongSizeList = { readonly inputs: readonly unknown[]; readonly message: string };

function wrongSizeList(
    child: fc.Arbitrary<BuiltValue> | undefined,
    check: SizeCheck,
    distinct: boolean,
): fc.Arbitrary<WrongSizeList> | undefined {
    const { minLength, maxLength } = sizeRanges[check];
    const ofLength = (length: number, message: string): fc.Arbitrary<WrongSizeList> | undefined => {
        if (length === 0) {
            return fc.constant({ inputs: [], message });
        }
        if (child === undefined || (distinct && !hasDistinct(child, length))) {
            return undefined;
        }
        const lists = distinct ? distinctOf(child, length) : fc.array(child, { minLength: length, maxLength: length });
        return lists.map((children) => ({ inputs: children.map(({ input }) => input), message }));
    };
    return eitherOf(
        minLength > 0 ? ofLength(minLength - 1, 'too_short') : undefined,
        check === 'max' || check === 'exact' ? ofLength(maxLength + 1, 'too_long') : undefined,
    );
}

function faultyObject(
    fields: readonly Field[],
    fixed: readonly ValidField[],
    mode: Mode,
    nested: Nested,
): fc.Arbitrary<Fault> | undefined {
    const allValid = validFields(fields, nested);
    const names = [...fixed, ...fields].map(([name]) => name);
    const fieldFaults = fields.flatMap(([name, spec], index) => {
        const others = validFields(
            fields.filter((_, position) => position !== index),
            nested,
        );
        if (others === undefined) {
            return [];
        }
        const rest = validObject([...fixed, ...others], mode, nested, names);
        const faulty = nested.faultyInput(spec)?.chain((fault) =>
            rest.map(({ input }) => ({
                input: withKey(input, name, fault.input),
                messages: nestedMessages(fault, name),
            })),
        );
        const required = nested.whenAbsent(spec) === undefined;
        const missing = rest.map(({ input }) => ({ input, messages: [{ path: [name], message: 'missing_value' }] }));
        return [faulty, required ? missing : undefined];
    });
    const unknownKey =
        mode === 'strict' && allValid !== undefined
            ? fc
                  .tuple(
                      validObject([...fixed, ...allValid], mode, nested),
                      fc.constantFrom(...unknownKeysBeside(names)),
                  )
                  .map(([{ input }, key]) => ({
                      input: withKey(input, key, 1),
                      messages: [{ path: [key], message: 'unrecognized_key' }],
                  }))
            : undefined;
    return eitherOf<Fault>(...fieldFaults, unknownKey);
}

function withKey(target: unknown, key: string, value: unknown): object {
    return objectWith([...Object.entries(target as object), [key, value]]);
}

export {
    alsoAccepting,
    distinctOf,
    eitherOf,
    faults,
    faultyList,
    faultyObject,
    hasDistinct,
    listOf,
    nestedMessages,
    objectWith,
    onlyWhere,
    unchanged,
    type ValidField,
    validDistinctList,
    validFields,
    validList,
    validObject,
    withKey,
    wrongSizeList,
};
