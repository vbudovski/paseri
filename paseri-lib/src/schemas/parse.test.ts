import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import * as p from '../index.ts';

it('returns the parsed value on success', () => {
    const schema = p.string();
    const result = schema.parse('foo');
    expect(result).toBe('foo');
});

it('throws on failure', () => {
    const schema = p.string();
    expect(() => {
        schema.parse(123);
    }).toThrow('Failed to parse. See `e.messages()` for details.');
});

it('exposes error messages on thrown PaseriError', () => {
    const schema = p.string();
    try {
        schema.parse(123);
    } catch (e) {
        expect(e).toBeInstanceOf(p.PaseriError);
        if (e instanceof p.PaseriError) {
            expect(e.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
        }
        return;
    }
    throw new Error('Expected parse to throw');
});

it('works when called detached from its schema', () => {
    const { parse } = p.object({ id: p.number() });
    expect(parse({ id: 1 })).toEqual({ id: 1 });
    expect(() => parse({ id: 'x' })).toThrow(p.PaseriError);
    expect(() => parse({ id: 1 }, { maxDepth: 0 })).toThrow('maxDepth must be a positive integer.');
});

it('works as a promise callback', async () => {
    const schema = p.object({ id: p.number() });
    await expect(Promise.resolve({ id: 1 }).then(schema.parse)).resolves.toEqual({ id: 1 });
    await expect(Promise.resolve({ id: 'x' }).then(schema.parse)).rejects.toThrow(p.PaseriError);
});

it('returns the same function on every access', () => {
    const schema = p.string();
    expect(schema.parse).toBe(schema.parse);
});

it('can be spied on through the base class prototype', () => {
    const prototypeSpy = spy(p.Schema.prototype, 'parse');
    try {
        const schema = p.string().min(1);
        expect(schema.parse('a')).toBe('a');
        expect(() => schema.parse('')).toThrow(p.PaseriError);
        assertSpyCalls(prototypeSpy, 2);
    } finally {
        prototypeSpy.restore();
    }
    const { parse } = p.string().min(1);
    expect(() => parse('')).toThrow(p.PaseriError);
});

it('can be called on a schema through the base class prototype', () => {
    const schema = p.string().min(1);
    expect(p.Schema.prototype.parse.call(schema, 'a')).toBe('a');
    expect(() => p.Schema.prototype.parse.call(schema, '')).toThrow(p.PaseriError);
});

it('can be replaced on a schema by assignment', () => {
    const schema = p.string().min(1);
    const replacement = spy(() => 'replaced');
    schema.parse = replacement;
    expect(schema.parse('')).toBe('replaced');
    assertSpyCalls(replacement, 1);
    expect(() => p.string().min(1).parse('')).toThrow(p.PaseriError);
});
