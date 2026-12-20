import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

it('accepts valid types', () => {
    const schema = p.record(p.number());

    fc.assert(
        fc.property(fc.object({ values: [fc.float({ noNaN: true })], maxDepth: 0 }), (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Record<string, number>>();
                expect(result.value).toBe(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    const schema = p.record(p.number());

    fc.assert(
        fc.property(
            fc.anything().filter((value) => !(typeof value === 'object' && value !== null)),
            (data) => {
                const result = schema.safeParse(data);
                if (!result.ok) {
                    expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            },
        ),
    );
});

it('rejects a plain-looking object whose own constructor is undefined', () => {
    const schema = p.record(p.unknown());
    const result = schema.safeParse({ constructor: undefined });
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('rejects invalid elements', () => {
    const schema = p.record(p.number());
    const data = { foo: 123, bad1: 'hello', bar: 456, bad2: 'world' };

    const result = schema.safeParse(data);
    if (!result.ok) {
        expect(result.messages()).toEqual([
            { path: ['bad1'], message: 'invalid_type' },
            { path: ['bad2'], message: 'invalid_type' },
        ]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('returns new value when child is modified', () => {
    const schema = p.record(p.object({ foo: p.string() }).strip());
    const data = { key1: { foo: 'bar', extra: 'baz' }, key2: { foo: 'qux', extra: 'quux' } };

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual({ key1: { foo: 'bar' }, key2: { foo: 'qux' } });
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('keeps every entry of a record nested in a strip container', () => {
    const schema = p.object({ groups: p.array(p.record(p.object({ id: p.number() }).strip())) }).strip();

    fc.assert(
        fc.property(
            fc.array(
                fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.record({ id: fc.integer(), dirty: fc.boolean() })),
            ),
            (groups) => {
                const data = {
                    groups: groups.map((group) =>
                        Object.fromEntries(
                            Object.entries(group).map(([key, { id, dirty }]) => [
                                key,
                                dirty ? { id, extra: true } : { id },
                            ]),
                        ),
                    ),
                };
                const expected = {
                    groups: groups.map((group) =>
                        Object.fromEntries(Object.entries(group).map(([key, { id }]) => [key, { id }])),
                    ),
                };

                const result = schema.safeParse(data);
                if (result.ok) {
                    expect(result.value).toEqual(expected);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('drops extras from a strip object around a record and from its entries', () => {
    const schema = p
        .object({
            meta: p.object({ revision: p.number(), members: p.record(p.object({ id: p.number() }).strip()) }).strip(),
        })
        .strip();

    fc.assert(
        fc.property(
            fc.boolean(),
            fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.record({ id: fc.integer(), dirty: fc.boolean() })),
            (metaDirty, members) => {
                const data = {
                    meta: {
                        revision: 1,
                        members: Object.fromEntries(
                            Object.entries(members).map(([key, { id, dirty }]) => [
                                key,
                                dirty ? { id, extra: true } : { id },
                            ]),
                        ),
                        ...(metaDirty ? { extra: true } : {}),
                    },
                };
                const expected = {
                    meta: {
                        revision: 1,
                        members: Object.fromEntries(Object.entries(members).map(([key, { id }]) => [key, { id }])),
                    },
                };

                const result = schema.safeParse(data);
                if (result.ok) {
                    expect(result.value).toEqual(expected);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('returns new value when a __proto__ entry is modified', () => {
    // Regression: the modified entry was assigned into the internal accumulator's __proto__ slot in
    // Annex B environments (Node/browsers, Deno with --unstable-unsafe-proto) and was lost.
    const schema = p.record(p.object({ foo: p.string() }).strip());
    const data = Object.create(null);
    // biome-ignore lint/complexity/useLiteralKeys lint/suspicious/noProto: __proto__ is the key under test; see the block comment above. biomejs/biome#10769
    data['__proto__'] = { foo: 'bar', extra: 'baz' };
    data.other = { foo: 'qux' };

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(Object.getOwnPropertyDescriptor(result.value, '__proto__')?.value).toEqual({ foo: 'bar' });
        expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('accepts optional values', () => {
    const schema = p.record(p.number()).optional();

    fc.assert(
        fc.property(
            fc.option(fc.object({ values: [fc.float({ noNaN: true })], maxDepth: 0 }), { nil: undefined }),
            (data) => {
                const result = schema.safeParse(data);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<Record<string, number> | undefined>();
                    expect(result.value).toEqual(data);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('accepts nullable values', () => {
    const schema = p.record(p.number()).nullable();

    fc.assert(
        fc.property(
            fc.option(fc.object({ values: [fc.float({ noNaN: true })], maxDepth: 0 }), { nil: null }),
            (data) => {
                const result = schema.safeParse(data);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<Record<string, number> | null>();
                    expect(result.value).toEqual(data);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('accepts values with Object.prototype key names', () => {
    const prototypeKeys = [...Object.getOwnPropertyNames(Object.getPrototypeOf({})), '__proto__'];

    fc.assert(
        fc.property(fc.constantFrom(...prototypeKeys), (key) => {
            const schema = p.record(p.string());
            const data = Object.create(null);
            data[key] = 'valid';

            const result = schema.safeParse(data);
            if (result.ok) {
                const expected = Object.create(null);
                expected[key] = 'valid';
                expect(result.value).toEqual(expected);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid values with Object.prototype key names', () => {
    const prototypeKeys = [...Object.getOwnPropertyNames(Object.getPrototypeOf({})), '__proto__'];

    fc.assert(
        fc.property(fc.constantFrom(...prototypeKeys), (key) => {
            const schema = p.record(p.number());
            const data = Object.create(null);
            data[key] = 'not a number';

            const result = schema.safeParse(data);
            if (!result.ok) {
                expect(result.messages()).toEqual([{ path: [key], message: 'invalid_type' }]);
            } else {
                expect(result.ok).toBeFalsy();
            }
        }),
    );
});

it('keeps the symbol keys of a record whose entries are stripped', () => {
    const marker = Symbol('marker');
    const member = p.object({ id: p.number() }).strip();
    const flat = p.object({ rec: p.record(member) }).strip();
    const nested = p.object({ rec: p.record(p.record(member)) }).strip();

    fc.assert(
        fc.property(fc.integer(), fc.boolean(), (id, dirty) => {
            const entry = dirty ? { id, extra: 1 } : { id };
            const fromFlat = flat.safeParse({ rec: { a: entry, [marker]: 5 } });
            const fromNested = nested.safeParse({ rec: { group: { a: entry }, [marker]: 5 } });
            if (fromFlat.ok && fromNested.ok) {
                expect(Reflect.get(fromFlat.value.rec, marker)).toBe(5);
                expect(Reflect.get(fromNested.value.rec, marker)).toBe(5);
            } else {
                expect([fromFlat.ok, fromNested.ok]).toEqual([true, true]);
            }
        }),
    );
});
