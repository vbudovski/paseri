import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('returns ok result on success', () => {
    const schema = p.string();
    const result = schema.safeParse('foo');
    if (result.ok) {
        expectTypeOf(result.value).toEqualTypeOf<string>();
        expect(result.value).toBe('foo');
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('returns error result on failure', () => {
    const schema = p.string();
    const result = schema.safeParse(123);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('works when called detached from its schema', () => {
    const { safeParse } = p.object({ id: p.number() });
    expect(safeParse({ id: 1 })).toEqual({ ok: true, value: { id: 1 } });
    const result = safeParse({ id: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: ['id'], message: 'invalid_type' }]);
    }
    expect(() => safeParse({ id: 1 }, { maxDepth: 0 })).toThrow('maxDepth must be a positive integer.');
});

it('returns the same function on every access, bound to its own schema', () => {
    const base = p.string().max(5);
    expect(base.safeParse).toBe(base.safeParse);
    const derived = base.min(3);
    const { safeParse: baseSafeParse } = base;
    const { safeParse: derivedSafeParse } = derived;
    expect(baseSafeParse('ab').ok).toBe(true);
    expect(derivedSafeParse('ab').ok).toBe(false);
});

it('works detached on a frozen, sealed or non-extensible schema', () => {
    // These schemas can't store anything on themselves, so the bound function lives elsewhere. Identity and
    // behaviour must match the normal case.
    const frozen = Object.freeze(p.string().min(1));
    const sealed = Object.seal(p.string().min(1));
    const nonExtensible = Object.preventExtensions(p.string().min(1));
    for (const schema of [frozen, sealed, nonExtensible]) {
        const { safeParse } = schema;
        expect(safeParse('a').ok).toBe(true);
        expect(safeParse('').ok).toBe(false);
        expect(schema.safeParse).toBe(schema.safeParse);
    }
});

it('keeps working after the method is read from the class prototype', () => {
    // Tooling that patches or spies on `Schema.prototype.safeParse` reads it from the prototype. That must not
    // leave a function bound to the prototype for every schema to inherit.
    void p.Schema.prototype.safeParse;
    void p.Schema.prototype.parse;
    const schema = p.string().min(1);
    expect(schema.safeParse('a').ok).toBe(true);
    expect(schema.parse('a')).toBe('a');
});

it('can be spied on through the base class prototype', () => {
    const prototypeSpy = spy(p.Schema.prototype, 'safeParse');
    try {
        const schema = p.string().min(1);
        expect(schema.safeParse('a')).toEqual({ ok: true, value: 'a' });
        expect(schema.safeParse('').ok).toBe(false);
        assertSpyCalls(prototypeSpy, 2);
    } finally {
        prototypeSpy.restore();
    }
    const { safeParse } = p.string().min(1);
    expect(safeParse('').ok).toBe(false);
});

it('can be called on a schema through the base class prototype', () => {
    const schema = p.string().min(1);
    expect(p.Schema.prototype.safeParse.call(schema, 'a')).toEqual({ ok: true, value: 'a' });
    expect(p.Schema.prototype.safeParse.call(schema, '').ok).toBe(false);
});

it('can be replaced on a schema by assignment', () => {
    const schema = p.string().min(1);
    const replacement = spy(() => ({ ok: true as const, value: 'replaced' }));
    schema.safeParse = replacement;
    expect(schema.safeParse('')).toEqual({ ok: true, value: 'replaced' });
    assertSpyCalls(replacement, 1);
    expect(p.string().min(1).safeParse('').ok).toBe(false);
});

it('can be replaced on the base class prototype by assignment', () => {
    // Putting the accessor back needs its descriptor, so this test reads it from the prototype.
    const original = Object.getOwnPropertyDescriptor(p.Schema.prototype, 'safeParse');
    if (original === undefined) {
        throw new Error('Expected safeParse on the base class prototype');
    }
    const replacement = spy(() => ({ ok: true as const, value: 'replaced' }));
    p.Schema.prototype.safeParse = replacement;
    try {
        expect(p.string().min(1).safeParse('')).toEqual({ ok: true, value: 'replaced' });
        assertSpyCalls(replacement, 1);
    } finally {
        Object.defineProperty(p.Schema.prototype, 'safeParse', original);
    }
    expect(p.string().min(1).safeParse('').ok).toBe(false);
});

it('gives a working function to a spy library that reads it the way Vitest does', () => {
    // Vitest's spy engine (tinyspy) takes the descriptor's value, or calls its getter with the descriptor object as
    // `this`, then calls the result with the schema as `this`.
    const descriptor = Object.getOwnPropertyDescriptor(p.Schema.prototype, 'safeParse');
    if (descriptor === undefined) {
        throw new Error('Expected safeParse on the base class prototype');
    }
    const safeParse: typeof p.Schema.prototype.safeParse =
        descriptor.get === undefined ? descriptor.value : descriptor.get.call(descriptor);
    expect(safeParse.call(p.string().min(1), 'a')).toEqual({ ok: true, value: 'a' });
    expect(safeParse.call(p.string().min(1), '').ok).toBe(false);
});
