import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { spy } from '@std/testing/mock';
import fc from 'fast-check';
import * as p from '../index.ts';

// Apart from object.test.ts because the AOT parity run imports that file and can't run these inputs.

describe('unknown keys alongside non-enumerable fields', () => {
    // A hidden (non-enumerable) field is still validated but never enumerated, so it must not make room for an
    // enumerable unknown key. A hidden unknown key is never enumerated, so it is never unrecognised. The sibling may be
    // invalid, so the unknown keys are also judged after a field has failed.
    const presence = fc.constantFrom('enumerable', 'hidden');
    const drawnInput = fc.record({
        fields: fc.record({ a: presence, b: presence, c: fc.constantFrom('enumerable', 'hidden', 'absent') }),
        extras: fc.uniqueArray(fc.constantFrom('x', 'y', 'z'), { maxLength: 2 }),
        hiddenExtra: fc.boolean(),
        siblingValid: fc.boolean(),
    });
    type DrawnInput = typeof drawnInput extends fc.Arbitrary<infer Drawn> ? Drawn : never;

    function build({ fields, extras, hiddenExtra, siblingValid }: DrawnInput): Record<string, unknown> {
        const data: Record<string, unknown> = { sibling: siblingValid ? 'ok' : 1 };
        for (const [name, how] of Object.entries(fields)) {
            if (how === 'enumerable') {
                data[name] = 1;
            } else if (how === 'hidden') {
                Object.defineProperty(data, name, { value: 1, enumerable: false, writable: true, configurable: true });
            }
        }
        for (const extra of extras) {
            data[extra] = 1;
        }
        if (hiddenExtra) {
            Object.defineProperty(data, 'hiddenExtra', { value: 1, enumerable: false });
        }
        return data;
    }

    const shape = { a: p.number(), b: p.number(), c: p.number().optional(), sibling: p.string() };
    const placements: [(schema: p.Schema<unknown>) => p.Schema<unknown>, (data: unknown) => unknown, PropertyKey[]][] =
        [
            [(schema) => schema, (data) => data, []],
            [(schema) => p.object({ outer: schema }), (data) => ({ outer: data }), ['outer']],
            [(schema) => p.array(schema), (data) => [data], [0]],
        ];

    it('rejects every enumerable unknown key in a strict object', () => {
        for (const [place, wrap, prefix] of placements) {
            const schema = place(p.object(shape));
            fc.assert(
                fc.property(drawnInput, (drawn) => {
                    const expected = [
                        ...(drawn.siblingValid ? [] : [{ path: [...prefix, 'sibling'], message: 'invalid_type' }]),
                        ...drawn.extras.map((key) => ({ path: [...prefix, key], message: 'unrecognized_key' })),
                    ];

                    const input = wrap(build(drawn));
                    const result = schema.safeParse(input);
                    expect(result.ok).toBe(expected.length === 0);
                    expect(schema.is(input)).toBe(expected.length === 0);
                    if (!result.ok) {
                        expect(result.messages()).toHaveLength(expected.length);
                        expect(result.messages()).toEqual(expect.arrayContaining(expected));
                    }
                }),
            );
        }
    });

    it('drops every enumerable unknown key and keeps every field in a strip object', () => {
        const withExtras = drawnInput.filter((drawn) => drawn.extras.length > 0);
        for (const [place, wrap, prefix] of placements) {
            const schema = place(p.object(shape).strip());
            fc.assert(
                fc.property(withExtras, (drawn) => {
                    const presentFields = Object.entries(drawn.fields)
                        .filter(([, how]) => how !== 'absent')
                        .map(([name]) => name);

                    const result = schema.safeParse(wrap(build(drawn)));
                    expect(result.ok).toBe(drawn.siblingValid);
                    if (result.ok) {
                        const output = prefix.reduce<unknown>(
                            (value, key) => (value as Record<PropertyKey, unknown>)[key],
                            result.value,
                        );
                        expect(Object.keys(output as object).sort()).toEqual([...presentFields, 'sibling'].sort());
                    }
                }),
            );
        }
    });
});

describe('is with a getter that throws on every read', () => {
    // Which field is reached first is not contracted, so `is` may throw or return false. It must never return true.
    type FieldState = 'valid' | 'invalid' | 'throws' | 'absent';
    type GetterForm = 'defineProperty' | 'literal';

    const states = fc.constantFrom<FieldState>('valid', 'invalid', 'throws', 'absent');
    const drawnInput = fc.record({
        a: states,
        b: states,
        unknownKey: fc.boolean(),
        order: fc.shuffledSubarray(['a', 'b', 'x'], { minLength: 3 }),
        form: fc.constantFrom<GetterForm>('defineProperty', 'literal'),
    });
    type DrawnInput = typeof drawnInput extends fc.Arbitrary<infer Drawn> ? Drawn : never;

    const literalGetter = {
        get value(): number {
            throw new Error('boom');
        },
    };
    function descriptorOf(target: object, key: string): PropertyDescriptor {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        if (descriptor === undefined) {
            throw new Error(`no own property ${key}`);
        }
        return descriptor;
    }
    const literalDescriptor = descriptorOf(literalGetter, 'value');

    function buildGetterInput({ a, b, unknownKey, order, form }: DrawnInput): Record<string, unknown> {
        const data: Record<string, unknown> = {};
        const byKey: Record<string, FieldState> = { a, b, x: unknownKey ? 'valid' : 'absent' };
        for (const key of order) {
            const state = byKey[key];
            if (state === 'valid') {
                data[key] = 1;
            } else if (state === 'invalid') {
                data[key] = 'not a number';
            } else if (state === 'throws' && form === 'literal') {
                Object.defineProperty(data, key, { ...literalDescriptor, enumerable: true });
            } else if (state === 'throws') {
                Object.defineProperty(data, key, {
                    get() {
                        throw new Error('boom');
                    },
                    enumerable: true,
                });
            }
        }
        return data;
    }

    type Outcome = 'true' | 'false' | 'threw';

    function outcome(run: () => boolean): Outcome {
        try {
            return run() ? 'true' : 'false';
        } catch {
            return 'threw';
        }
    }

    const fields = { a: p.number(), b: p.number() };
    const placements: [string, p.Schema<unknown>, (data: unknown) => unknown][] = [
        ['strict', p.object(fields), (data) => data],
        ['strip', p.object(fields).strip(), (data) => data],
        ['passthrough', p.object(fields).passthrough(), (data) => data],
        ['nested', p.object({ outer: p.object(fields) }), (data) => ({ outer: data })],
        ['array of objects', p.array(p.object(fields)), (data) => [{ a: 1, b: 1 }, data]],
        ['union member', p.union(p.null(), p.object(fields)), (data) => data],
    ];

    for (const [name, schema, wrap] of placements) {
        it(`never returns true in ${name}`, () => {
            const reachable = drawnInput.filter((drawn) => drawn.a === 'throws' || drawn.b === 'throws');
            fc.assert(
                fc.property(reachable, (drawn) => {
                    const input = wrap(buildGetterInput(drawn));
                    expect(outcome(() => schema.is(input))).not.toBe('true');
                    expect(outcome(() => schema.safeParse(input).ok)).not.toBe('true');
                }),
            );
        });

        it(`safeParse throws in ${name} when the getter is the only problem`, () => {
            const onlyGetter = drawnInput.filter(
                (drawn) =>
                    (drawn.a === 'throws' || drawn.b === 'throws') &&
                    !drawn.unknownKey &&
                    drawn.a !== 'invalid' &&
                    drawn.a !== 'absent' &&
                    drawn.b !== 'invalid' &&
                    drawn.b !== 'absent',
            );
            fc.assert(
                fc.property(onlyGetter, (drawn) => {
                    const input = wrap(buildGetterInput(drawn));
                    expect(() => schema.safeParse(input)).toThrow('boom');
                }),
            );
        });
    }
});

describe('is under a refine over a strip object with a hidden field', () => {
    it('gives the refine the same value as safeParse', () => {
        const describeValue = (value: object): string =>
            Reflect.ownKeys(value)
                .map((key) => {
                    const hidden = Object.prototype.propertyIsEnumerable.call(value, key) ? '' : 'hidden ';
                    return `${hidden}${String(key)}:${String(Reflect.get(value, key))}`;
                })
                .sort()
                .join(',');
        const predicate = spy((_value: object): boolean => true);
        const schema = p
            .object({ value: p.number().optional().default(0), hidden: p.number() })
            .strip()
            .refine(predicate, { code: 'value' });
        const valuesReceived = (action: () => unknown): string[] => {
            const before = predicate.calls.length;
            action();
            return predicate.calls.slice(before).map((call) => describeValue(call.args[0]));
        };
        const drawnInput = fc.record({
            entries: fc.subarray<[string, unknown]>([
                ['value', undefined],
                ['value', 1],
                ['extra', 1],
            ]),
            hidden: fc.option(fc.constantFrom(undefined, 0, 1, 'x'), { nil: null }),
        });
        fc.assert(
            fc.property(drawnInput, ({ entries, hidden }) => {
                const input: Record<string, unknown> = {};
                for (const [key, entry] of entries) {
                    input[key] = entry;
                }
                if (hidden !== null) {
                    Object.defineProperty(input, 'hidden', { value: hidden, enumerable: false });
                }
                expect(schema.is(input)).toBe(schema.safeParse(input).ok);
                expect(valuesReceived(() => schema.is(input))).toEqual(valuesReceived(() => schema.safeParse(input)));
            }),
        );
    });
});
