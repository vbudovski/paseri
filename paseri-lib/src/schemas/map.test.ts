import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { spy } from '@std/testing/mock';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

it('accepts valid types', () => {
    const schema = p.map(p.number(), p.string());

    fc.assert(
        fc.property(fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string())), (data) => {
            const dataAsMap = new Map(data);

            const result = schema.safeParse(dataAsMap);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Map<number, string>>();
                expect(result.value).toEqual(dataAsMap);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    const schema = p.map(p.number(), p.string());

    fc.assert(
        fc.property(fc.anything(), (data) => {
            const result = schema.safeParse(data);
            if (!result.ok) {
                expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
            } else {
                expect(result.ok).toBeFalsy();
            }
        }),
    );
});

describe('min', () => {
    it('accepts in-range and rejects out-of-range values for any bound', () => {
        fc.assert(
            fc.property(
                fc.nat({ max: 15 }),
                fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string()), { maxLength: 30 }),
                (bound, data) => {
                    const dataAsMap = new Map(data);
                    const schema = p.map(p.number(), p.string()).min(bound);
                    const result = schema.safeParse(dataAsMap);
                    if (dataAsMap.size >= bound) {
                        if (result.ok) {
                            expectTypeOf(result.value).toEqualTypeOf<Map<number, string>>();
                            expect(result.value).toBe(dataAsMap);
                        } else {
                            expect(result.ok).toBeTruthy();
                        }
                    } else {
                        if (!result.ok) {
                            expect(result.messages()).toEqual([{ path: [], message: 'too_short' }]);
                        } else {
                            expect(result.ok).toBeFalsy();
                        }
                    }
                },
            ),
        );
    });

    it('reports only the size issue when a too-small map also has invalid entries', () => {
        const schema = p.map(p.number(), p.string()).min(3);
        const result = schema.safeParse(new Map<number, unknown>([[1, 2]]));
        if (!result.ok) {
            expect(result.messages()).toEqual([{ path: [], message: 'too_short' }]);
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('rejects invalid bounds', () => {
        expect(() => p.map(p.number(), p.string()).min(Number.NaN)).toThrow();
        expect(() => p.map(p.number(), p.string()).min(-1)).toThrow();
        expect(() => p.map(p.number(), p.string()).min(1.5)).toThrow();
        expect(() => p.map(p.number(), p.string()).min(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.map(p.number(), p.string()).min(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.map(p.number(), p.string());
        const modified = original.min(3);
        const branched = modified.max(10);
        const rejectedByModified = new Map([
            [1, 'a'],
            [2, 'b'],
        ]);
        const rejectedByBranched = new Map(Array.from({ length: 11 }, (_, index) => [index, 'a'] as const));
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('max', () => {
    it('accepts in-range and rejects out-of-range values for any bound', () => {
        fc.assert(
            fc.property(
                fc.nat({ max: 15 }),
                fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string()), { maxLength: 30 }),
                (bound, data) => {
                    const dataAsMap = new Map(data);
                    const schema = p.map(p.number(), p.string()).max(bound);
                    const result = schema.safeParse(dataAsMap);
                    if (dataAsMap.size <= bound) {
                        if (result.ok) {
                            expectTypeOf(result.value).toEqualTypeOf<Map<number, string>>();
                            expect(result.value).toBe(dataAsMap);
                        } else {
                            expect(result.ok).toBeTruthy();
                        }
                    } else {
                        if (!result.ok) {
                            expect(result.messages()).toEqual([{ path: [], message: 'too_long' }]);
                        } else {
                            expect(result.ok).toBeFalsy();
                        }
                    }
                },
            ),
        );
    });

    it('reports only the size issue when a too-large map also has invalid entries', () => {
        const schema = p.map(p.number(), p.string()).max(1);
        const result = schema.safeParse(
            new Map<number, unknown>([
                [1, 'a'],
                [2, 3],
            ]),
        );
        if (!result.ok) {
            expect(result.messages()).toEqual([{ path: [], message: 'too_long' }]);
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('rejects invalid bounds', () => {
        expect(() => p.map(p.number(), p.string()).max(Number.NaN)).toThrow();
        expect(() => p.map(p.number(), p.string()).max(-1)).toThrow();
        expect(() => p.map(p.number(), p.string()).max(1.5)).toThrow();
        expect(() => p.map(p.number(), p.string()).max(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.map(p.number(), p.string()).max(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.map(p.number(), p.string());
        const modified = original.max(3);
        const branched = modified.min(1);
        const rejectedByModified = new Map([
            [1, 'a'],
            [2, 'b'],
            [3, 'c'],
            [4, 'd'],
        ]);
        const rejectedByBranched = new Map<number, string>();
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('contradictory bounds', () => {
    it('throws when the minimum size exceeds the maximum size', () => {
        expect(() => p.map(p.string(), p.number()).min(5).max(3)).toThrow('Minimum size must not exceed maximum size.');
        expect(() => p.map(p.string(), p.number()).max(3).min(5)).toThrow('Minimum size must not exceed maximum size.');
    });

    it('allows equal minimum and maximum sizes', () => {
        expect(() => p.map(p.string(), p.number()).min(3).max(3)).not.toThrow();
    });
});

describe('size', () => {
    it('accepts a map whose size equals the bound', () => {
        fc.assert(
            fc.property(fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string()), { maxLength: 30 }), (data) => {
                const dataAsMap = new Map(data);
                const schema = p.map(p.number(), p.string()).size(dataAsMap.size);
                const result = schema.safeParse(dataAsMap);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<Map<number, string>>();
                    expect(result.value).toBe(dataAsMap);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            }),
        );
    });

    it('rejects a larger map as too_long', () => {
        fc.assert(
            fc.property(
                fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string()), { maxLength: 30 }),
                fc.nat({ max: 30 }),
                (data, bound) => {
                    const dataAsMap = new Map(data);
                    fc.pre(dataAsMap.size > bound);
                    const schema = p.map(p.number(), p.string()).size(bound);
                    const result = schema.safeParse(dataAsMap);
                    if (!result.ok) {
                        expect(result.messages()).toEqual([{ path: [], message: 'too_long' }]);
                    } else {
                        expect(result.ok).toBeFalsy();
                    }
                },
            ),
        );
    });

    it('rejects a smaller map as too_short', () => {
        fc.assert(
            fc.property(
                fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string()), { maxLength: 30 }),
                fc.nat({ max: 30 }),
                (data, bound) => {
                    const dataAsMap = new Map(data);
                    fc.pre(dataAsMap.size < bound);
                    const schema = p.map(p.number(), p.string()).size(bound);
                    const result = schema.safeParse(dataAsMap);
                    if (!result.ok) {
                        expect(result.messages()).toEqual([{ path: [], message: 'too_short' }]);
                    } else {
                        expect(result.ok).toBeFalsy();
                    }
                },
            ),
        );
    });

    it('rejects invalid bounds', () => {
        expect(() => p.map(p.number(), p.string()).size(Number.NaN)).toThrow();
        expect(() => p.map(p.number(), p.string()).size(-1)).toThrow();
        expect(() => p.map(p.number(), p.string()).size(1.5)).toThrow();
        expect(() => p.map(p.number(), p.string()).size(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.map(p.number(), p.string()).size(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.map(p.number(), p.string());
        const modified = original.size(3);
        const branched = modified.min(1);
        const tooSmall = new Map([
            [1, 'a'],
            [2, 'b'],
        ]);
        const exactSize = new Map([
            [1, 'a'],
            [2, 'b'],
            [3, 'c'],
        ]);
        expect(branched).not.toBe(modified);
        expect(original.safeParse(tooSmall).ok).toBe(true);
        expect(modified.safeParse(tooSmall).ok).toBe(false);
        expect(modified.safeParse(exactSize).ok).toBe(true);
    });
});

it('reports only the failed entry when other keys become duplicates', () => {
    const schema = p.map(p.string().optional().default('x'), p.number());
    const input = new Map<unknown, unknown>([
        ['y', 'not a number'],
        [undefined, 1],
        ['x', 2],
    ]);

    const result = schema.safeParse(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [0, 1], message: 'invalid_type' }]);
    }
    const nested = p.object({ entries: schema }).safeParse({ entries: input });
    expect(nested.ok).toBe(false);
    if (!nested.ok) {
        expect(nested.messages()).toEqual([{ path: ['entries', 0, 1], message: 'invalid_type' }]);
    }
});

it('rejects when transform produces duplicate keys', () => {
    const lower = p.string().chain(p.string(), (value) => p.ok(value.toLowerCase()));
    const schema = p.map(lower, p.number());
    const data = new Map([
        ['HELLO', 1],
        ['hello', 2],
    ]);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'duplicate_key' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('rejects invalid elements', () => {
    const schema = p.map(p.number(), p.string());
    const data = new Map<unknown, unknown>([
        [1, 'valid1'], // Valid.
        ['foo', 'bar'], // Invalid key.
        [2, 'valid2'], // Valid.
        [666, 456], // Invalid value.
        [3, 'valid3'], // Valid.
        ['bar', 789], // Invalid key and value.
        [4, 'valid4'], // Valid.
    ]);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([
            { path: [1, 0], message: 'invalid_type' },
            { path: [3, 1], message: 'invalid_type' },
            { path: [5, 0], message: 'invalid_type' },
            { path: [5, 1], message: 'invalid_type' },
        ]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('returns new value when child value is modified', () => {
    const schema = p.map(p.string(), p.object({ foo: p.number() }).strip());
    const data = new Map<string, Record<string, unknown>>([
        ['a', { foo: 1, extra: 'baz' }],
        ['b', { foo: 2, extra: 'qux' }],
    ]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(
            new Map([
                ['a', { foo: 1 }],
                ['b', { foo: 2 }],
            ]),
        );
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('strips an unknown key beside a filled default', () => {
    const child = p.object({ foo: p.number().optional().default(0) }).strip();
    const schema = p.map(child, child);

    const result = schema.safeParse(new Map([[{ extra: 1 }, { extra: 2 }]]));
    if (result.ok) {
        expect(result.value).toEqual(new Map([[{ foo: 0 }, { foo: 0 }]]));
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('preserves unmodified entries before a modified entry', () => {
    const schema = p.map(p.string(), p.object({ foo: p.number() }).strip());
    const data = new Map<string, Record<string, unknown>>([
        ['a', { foo: 1 }],
        ['b', { foo: 2 }],
        ['c', { foo: 3, extra: 'strip me' }],
    ]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(
            new Map([
                ['a', { foo: 1 }],
                ['b', { foo: 2 }],
                ['c', { foo: 3 }],
            ]),
        );
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('preserves unmodified entries after a modified entry', () => {
    const schema = p.map(p.string(), p.object({ foo: p.number() }).strip());
    const data = new Map<string, Record<string, unknown>>([
        ['a', { foo: 1, extra: 'strip me' }],
        ['b', { foo: 2 }],
        ['c', { foo: 3 }],
    ]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(
            new Map([
                ['a', { foo: 1 }],
                ['b', { foo: 2 }],
                ['c', { foo: 3 }],
            ]),
        );
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reports invalid entries after a modified entry', () => {
    const schema = p.map(p.string(), p.object({ foo: p.number() }).strip());
    const data = new Map<string, unknown>([
        ['a', { foo: 1, extra: 'strip me' }],
        ['b', 'invalid'],
    ]);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [1, 1], message: 'invalid_type' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('accepts optional values', () => {
    const schema = p.map(p.number(), p.string()).optional();

    fc.assert(
        fc.property(
            fc.option(fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string())), { nil: undefined }),
            (data) => {
                const dataAsMap = new Map(data);

                const result = schema.safeParse(dataAsMap);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<Map<number, string> | undefined>();
                    expect(result.value).toEqual(dataAsMap);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('accepts nullable values', () => {
    const schema = p.map(p.number(), p.string()).nullable();

    fc.assert(
        fc.property(fc.option(fc.array(fc.tuple(fc.float({ noNaN: true }), fc.string())), { nil: null }), (data) => {
            const dataAsMap = new Map(data);

            const result = schema.safeParse(dataAsMap);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Map<number, string> | null>();
                expect(result.value).toEqual(dataAsMap);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('accepts undefined keys whose default is undefined', () => {
    const schema = p.map(p.unknown().optional().default(undefined), p.number());
    const input = new Map([
        [undefined, 1],
        [1, 1],
    ]);

    expect(schema.safeParse(input).ok).toBe(true);
    expect(schema.is(input)).toBe(true);
});

describe('refine over a key or value that changes', () => {
    const items = fc.uniqueArray(fc.option(fc.constantFrom('x', 'y', 'z'), { nil: undefined }));

    it('checks a map with defaulted keys or values, bare or under a refine, top-level or nested', () => {
        // Each refine needs every key or value to be a string, so its answer depends on the default.
        const defaultedKeys = p.map(p.string().optional().default('x'), p.number());
        const defaultedValues = p.map(p.string(), p.string().optional().default('x'));
        const refinedKeys = defaultedKeys.refine((map) => [...map.keys()].every((key) => typeof key === 'string'), {
            code: 'unfilled',
        });
        const refinedValues = defaultedValues.refine(
            (map) => [...map.values()].every((value) => typeof value === 'string'),
            { code: 'unfilled' },
        );

        const inputs = fc.uniqueArray(fc.constantFrom<unknown>('x', 'y', 'z', undefined, 1, 2));
        fc.assert(
            fc.property(inputs, (values) => {
                const filled = values.map((value) => value ?? 'x');
                const allStrings = values.every((value) => value === undefined || typeof value === 'string');
                const keyInput = new Map(values.map((value, index) => [value, index]));
                const valueInput = new Map(values.map((value, index) => [String(index), value]));
                const cases: [p.Schema<unknown>, unknown, boolean][] = [
                    [defaultedKeys, keyInput, allStrings && new Set(filled).size === filled.length],
                    [refinedKeys, keyInput, allStrings && new Set(filled).size === filled.length],
                    [defaultedValues, valueInput, allStrings],
                    [refinedValues, valueInput, allStrings],
                ];
                for (const [schema, input, expected] of cases) {
                    const nested = p.object({ entries: schema });
                    expect(schema.safeParse(input).ok).toBe(expected);
                    expect(schema.is(input)).toBe(expected);
                    expect(nested.safeParse({ entries: input }).ok).toBe(expected);
                    expect(nested.is({ entries: input })).toBe(expected);
                }
            }),
        );
    });

    it('checks the defaulted key or value, top-level or nested', () => {
        // One predicate rejects the default and the other needs a string, so each answer depends on seeing the default.
        const rejectsDefault = p
            .string()
            .optional()
            .default('x')
            .refine((value) => value !== 'x', { code: 'default' });
        const needsString = p
            .string()
            .optional()
            .default('x')
            .refine((value) => typeof value === 'string', { code: 'not_string' });

        fc.assert(
            fc.property(items, (values) => {
                const filled = values.map((value) => value ?? 'x');
                const keyInput = new Map(values.map((value, index) => [value, index]));
                const valueInput = new Map(values.map((value, index) => [String(index), value]));
                const cases: [p.Schema<unknown>, unknown, boolean][] = [
                    [p.map(rejectsDefault, p.number()), keyInput, filled.every((value) => value !== 'x')],
                    [p.map(needsString, p.number()), keyInput, new Set(filled).size === filled.length],
                    [
                        p.map(p.string().optional().default('x'), p.number()),
                        keyInput,
                        new Set(filled).size === filled.length,
                    ],
                    [p.map(p.string(), rejectsDefault), valueInput, filled.every((value) => value !== 'x')],
                    [p.map(p.string(), needsString), valueInput, true],
                ];
                for (const [schema, input, expected] of cases) {
                    const nested = p.object({ entries: schema });
                    expect(schema.safeParse(input).ok).toBe(expected);
                    expect(schema.is(input)).toBe(expected);
                    expect(nested.safeParse({ entries: input }).ok).toBe(expected);
                    expect(nested.is({ entries: input })).toBe(expected);
                }
            }),
        );
    });

    it('gives the refine the stripped or transformed key or value, through a spy it carries', () => {
        // A spy can't be compiled, so the predicate calls one the key or value carries and a compiled build's calls
        // count.
        type Tracked = { track: (value: unknown) => boolean };
        const track = spy((_value: unknown): boolean => true);
        const stripped = p
            .object({ track: p.unknown() })
            .strip()
            .refine((value) => (value as Tracked).track(value), { code: 'custom' });
        const chained = p
            .object({ track: p.unknown() })
            .chain(p.unknown(), (value) => p.ok({ ...value, chained: true }))
            .refine((value) => (value as Tracked).track(value), { code: 'custom' });
        const cases: [p.Schema<unknown>, unknown, unknown][] = [
            [p.map(stripped, p.number()), new Map([[{ track, extra: 1 }, 1]]), { track }],
            [p.map(chained, p.number()), new Map([[{ track }, 1]]), { track, chained: true }],
            [p.map(p.string(), stripped), new Map([['a', { track, extra: 1 }]]), { track }],
            [p.map(p.string(), chained), new Map([['a', { track }]]), { track, chained: true }],
        ];
        for (const [schema, input, expected] of cases) {
            for (const check of [() => schema.safeParse(input).ok, () => schema.is(input)]) {
                const before = track.calls.length;
                expect(check()).toBe(true);
                const calls = track.calls.slice(before);
                expect(calls.length).toBeGreaterThan(0);
                for (const call of calls) {
                    expect(call.args).toEqual([expected]);
                }
            }
        }
    });
});
