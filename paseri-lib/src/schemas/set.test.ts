import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { spy } from '@std/testing/mock';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

it('accepts valid types', () => {
    const schema = p.set(p.number());

    fc.assert(
        fc.property(fc.array(fc.float({ noNaN: true })), (data) => {
            const dataAsSet = new Set(data);

            const result = schema.safeParse(dataAsSet);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Set<number>>();
                expect(result.value).toEqual(dataAsSet);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    const schema = p.set(p.number());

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
            fc.property(fc.nat({ max: 15 }), fc.array(fc.float({ noNaN: true }), { maxLength: 30 }), (bound, data) => {
                const dataAsSet = new Set(data);
                const schema = p.set(p.number()).min(bound);
                const result = schema.safeParse(dataAsSet);
                if (dataAsSet.size >= bound) {
                    if (result.ok) {
                        expectTypeOf(result.value).toEqualTypeOf<Set<number>>();
                        expect(result.value).toBe(dataAsSet);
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
            }),
        );
    });

    it('reports only the size issue when a too-small set also has invalid elements', () => {
        const schema = p.set(p.number()).min(3);
        const result = schema.safeParse(new Set(['bad', 'worse']));
        if (!result.ok) {
            expect(result.messages()).toEqual([{ path: [], message: 'too_short' }]);
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('rejects invalid bounds', () => {
        expect(() => p.set(p.string()).min(Number.NaN)).toThrow();
        expect(() => p.set(p.string()).min(-1)).toThrow();
        expect(() => p.set(p.string()).min(1.5)).toThrow();
        expect(() => p.set(p.string()).min(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.set(p.string()).min(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.set(p.string());
        const modified = original.min(3);
        const branched = modified.max(10);
        const rejectedByModified = new Set(['a', 'b']);
        const rejectedByBranched = new Set(Array.from({ length: 11 }, (_, index) => String(index)));
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('max', () => {
    it('accepts in-range and rejects out-of-range values for any bound', () => {
        fc.assert(
            fc.property(fc.nat({ max: 15 }), fc.array(fc.float({ noNaN: true }), { maxLength: 30 }), (bound, data) => {
                const dataAsSet = new Set(data);
                const schema = p.set(p.number()).max(bound);
                const result = schema.safeParse(dataAsSet);
                if (dataAsSet.size <= bound) {
                    if (result.ok) {
                        expectTypeOf(result.value).toEqualTypeOf<Set<number>>();
                        expect(result.value).toBe(dataAsSet);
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
            }),
        );
    });

    it('reports only the size issue when a too-large set also has invalid elements', () => {
        const schema = p.set(p.number()).max(1);
        const result = schema.safeParse(new Set([1, 'bad', 'worse']));
        if (!result.ok) {
            expect(result.messages()).toEqual([{ path: [], message: 'too_long' }]);
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('rejects invalid bounds', () => {
        expect(() => p.set(p.string()).max(Number.NaN)).toThrow();
        expect(() => p.set(p.string()).max(-1)).toThrow();
        expect(() => p.set(p.string()).max(1.5)).toThrow();
        expect(() => p.set(p.string()).max(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.set(p.string()).max(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.set(p.string());
        const modified = original.max(3);
        const branched = modified.min(1);
        const rejectedByModified = new Set(['a', 'b', 'c', 'd']);
        const rejectedByBranched = new Set<string>();
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('contradictory bounds', () => {
    it('throws when the minimum size exceeds the maximum size', () => {
        expect(() => p.set(p.string()).min(5).max(3)).toThrow('Minimum size must not exceed maximum size.');
        expect(() => p.set(p.string()).max(3).min(5)).toThrow('Minimum size must not exceed maximum size.');
    });

    it('allows equal minimum and maximum sizes', () => {
        expect(() => p.set(p.string()).min(3).max(3)).not.toThrow();
    });
});

describe('size', () => {
    it('accepts a set whose size equals the bound', () => {
        fc.assert(
            fc.property(fc.array(fc.float({ noNaN: true }), { maxLength: 30 }), (data) => {
                const dataAsSet = new Set(data);
                const schema = p.set(p.number()).size(dataAsSet.size);
                const result = schema.safeParse(dataAsSet);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<Set<number>>();
                    expect(result.value).toBe(dataAsSet);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            }),
        );
    });

    it('rejects a larger set as too_long', () => {
        fc.assert(
            fc.property(fc.array(fc.float({ noNaN: true }), { maxLength: 30 }), fc.nat({ max: 30 }), (data, bound) => {
                const dataAsSet = new Set(data);
                fc.pre(dataAsSet.size > bound);
                const schema = p.set(p.number()).size(bound);
                const result = schema.safeParse(dataAsSet);
                if (!result.ok) {
                    expect(result.messages()).toEqual([{ path: [], message: 'too_long' }]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            }),
        );
    });

    it('rejects a smaller set as too_short', () => {
        fc.assert(
            fc.property(fc.array(fc.float({ noNaN: true }), { maxLength: 30 }), fc.nat({ max: 30 }), (data, bound) => {
                const dataAsSet = new Set(data);
                fc.pre(dataAsSet.size < bound);
                const schema = p.set(p.number()).size(bound);
                const result = schema.safeParse(dataAsSet);
                if (!result.ok) {
                    expect(result.messages()).toEqual([{ path: [], message: 'too_short' }]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            }),
        );
    });

    it('rejects invalid bounds', () => {
        expect(() => p.set(p.string()).size(Number.NaN)).toThrow();
        expect(() => p.set(p.string()).size(-1)).toThrow();
        expect(() => p.set(p.string()).size(1.5)).toThrow();
        expect(() => p.set(p.string()).size(Number.POSITIVE_INFINITY)).toThrow();
        expect(() => p.set(p.string()).size(0)).not.toThrow();
    });

    it('is immutable', () => {
        const original = p.set(p.string());
        const modified = original.size(3);
        const branched = modified.min(1);
        const tooSmall = new Set(['a', 'b']);
        const exactSize = new Set(['a', 'b', 'c']);
        expect(branched).not.toBe(modified);
        expect(original.safeParse(tooSmall).ok).toBe(true);
        expect(modified.safeParse(tooSmall).ok).toBe(false);
        expect(modified.safeParse(exactSize).ok).toBe(true);
    });
});

it('reports only the failed element when others become duplicates', () => {
    const schema = p.set(p.string().optional().default('x'));
    const input = new Set([1, undefined, 'x']);

    const result = schema.safeParse(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [0], message: 'invalid_type' }]);
    }
    const nested = p.object({ items: schema }).safeParse({ items: input });
    expect(nested.ok).toBe(false);
    if (!nested.ok) {
        expect(nested.messages()).toEqual([{ path: ['items', 0], message: 'invalid_type' }]);
    }
});

it('rejects when transform produces duplicate keys', () => {
    const lower = p.string().chain(p.string(), (value) => p.ok(value.toLowerCase()));
    const schema = p.set(lower);
    const data = new Set(['A', 'a']);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'duplicate_key' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('rejects invalid elements', () => {
    const schema = p.set(p.number());
    const data = new Set([1, 'foo', 2, 'bar']);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([
            { path: [1], message: 'invalid_type' },
            { path: [3], message: 'invalid_type' },
        ]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('returns new value when child is modified', () => {
    const schema = p.set(p.object({ foo: p.string() }).strip());
    const data = new Set([{ foo: 'bar', extra: 'baz' }]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(new Set([{ foo: 'bar' }]));
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('strips an unknown key beside a filled default', () => {
    const schema = p.set(p.object({ foo: p.number().optional().default(0) }).strip());

    const result = schema.safeParse(new Set([{ extra: 1 }]));
    if (result.ok) {
        expect(result.value).toEqual(new Set([{ foo: 0 }]));
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('preserves unmodified elements before a modified element', () => {
    const schema = p.set(p.object({ foo: p.string() }).strip());
    const data = new Set([{ foo: 'a' }, { foo: 'b' }, { foo: 'c', extra: 'strip me' }]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(new Set([{ foo: 'a' }, { foo: 'b' }, { foo: 'c' }]));
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('preserves unmodified elements after a modified element', () => {
    const schema = p.set(p.object({ foo: p.string() }).strip());
    const data = new Set([{ foo: 'a', extra: 'strip me' }, { foo: 'b' }, { foo: 'c' }]);

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual(new Set([{ foo: 'a' }, { foo: 'b' }, { foo: 'c' }]));
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reports invalid elements after a modified element', () => {
    const schema = p.set(p.object({ foo: p.string() }).strip());
    const data = new Set([{ foo: 'a', extra: 'strip me' }, 'invalid']);

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [1], message: 'invalid_type' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('accepts optional values', () => {
    const schema = p.set(p.number()).optional();

    fc.assert(
        fc.property(fc.option(fc.array(fc.float({ noNaN: true })), { nil: undefined }), (data) => {
            const dataAsSet = new Set(data);

            const result = schema.safeParse(dataAsSet);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Set<number> | undefined>();
                expect(result.value).toEqual(dataAsSet);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('accepts nullable values', () => {
    const schema = p.set(p.number()).nullable();

    fc.assert(
        fc.property(fc.option(fc.array(fc.float({ noNaN: true })), { nil: null }), (data) => {
            const dataAsSet = new Set(data);

            const result = schema.safeParse(dataAsSet);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Set<number> | null>();
                expect(result.value).toEqual(dataAsSet);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('accepts undefined elements whose default is undefined', () => {
    const schema = p.set(p.unknown().optional().default(undefined));
    const input = new Set([undefined, 1]);

    expect(schema.safeParse(input).ok).toBe(true);
    expect(schema.is(input)).toBe(true);
});

describe('refine over an element that changes', () => {
    const elements = fc.uniqueArray(fc.option(fc.constantFrom('x', 'y', 'z'), { nil: undefined }));

    it('checks a set of defaulted elements, bare or under a refine, top-level or nested', () => {
        // The refine needs every element to be a string, so its answer depends on the default.
        const defaulted = p.set(p.string().optional().default('x'));
        const refined = defaulted.refine((set) => [...set].every((value) => typeof value === 'string'), {
            code: 'unfilled',
        });

        const inputs = fc.uniqueArray(fc.constantFrom<unknown>('x', 'y', 'z', undefined, 1, 2));
        fc.assert(
            fc.property(inputs, (values) => {
                const input = new Set(values);
                const filled = values.map((value) => value ?? 'x');
                const expected =
                    values.every((value) => value === undefined || typeof value === 'string') &&
                    new Set(filled).size === filled.length;
                for (const schema of [defaulted, refined]) {
                    const nested = p.object({ items: schema });
                    expect(schema.safeParse(input).ok).toBe(expected);
                    expect(schema.is(input)).toBe(expected);
                    expect(nested.safeParse({ items: input }).ok).toBe(expected);
                    expect(nested.is({ items: input })).toBe(expected);
                }
            }),
        );
    });

    it('checks the defaulted element, top-level or nested', () => {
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
            fc.property(elements, (values) => {
                const input = new Set(values);
                const filled = values.map((value) => value ?? 'x');
                const cases: [p.Schema<unknown>, boolean][] = [
                    [p.set(rejectsDefault), filled.every((value) => value !== 'x')],
                    [p.set(needsString), new Set(filled).size === filled.length],
                    [p.set(p.string().optional().default('x')), new Set(filled).size === filled.length],
                ];
                for (const [schema, expected] of cases) {
                    const nested = p.object({ items: schema });
                    expect(schema.safeParse(input).ok).toBe(expected);
                    expect(schema.is(input)).toBe(expected);
                    expect(nested.safeParse({ items: input }).ok).toBe(expected);
                    expect(nested.is({ items: input })).toBe(expected);
                }
            }),
        );
    });

    it('gives the refine the stripped or transformed element, through a spy the element carries', () => {
        // A spy can't be compiled, so the predicate calls one the element carries and a compiled build's calls count.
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
            [p.set(stripped), new Set([{ track, extra: 1 }]), { track }],
            [p.set(chained), new Set([{ track }]), { track, chained: true }],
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
