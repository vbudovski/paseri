import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import * as p from '../index.ts';

// These tests are not in is.test.ts because the AOT parity run imports that file. There, each `is` call also runs
// the compiled `is`, which doubles the counts.

type Tracked = { track: () => boolean };

function tracked(): p.Schema<unknown> {
    return p.object({ track: p.unknown() }).refine((value) => (value as Tracked).track(), { code: 'custom' });
}

function changingObject(): p.Schema<unknown> {
    return p.object({ a: p.number(), b: tracked(), d: p.number().optional().default(0) });
}

describe('is calls no callback after the answer is known, inside a schema that changes the value', () => {
    it('under a refine', () => {
        const schema = changingObject().refine(() => true, { code: 'custom' });
        const isTrack = spy((): boolean => true);
        expect(schema.is({ a: 'no', b: { track: isTrack } })).toBe(false);
        assertSpyCalls(isTrack, 0);

        const safeParseTrack = spy((): boolean => true);
        schema.safeParse({ a: 'no', b: { track: safeParseTrack } });
        assertSpyCalls(safeParseTrack, 1);
    });

    it('under a chain', () => {
        const schema = changingObject().chain(p.unknown(), (value) => p.ok(value));
        const isTrack = spy((): boolean => true);
        expect(schema.is({ a: 'no', b: { track: isTrack } })).toBe(false);
        assertSpyCalls(isTrack, 0);

        const safeParseTrack = spy((): boolean => true);
        schema.safeParse({ a: 'no', b: { track: safeParseTrack } });
        assertSpyCalls(safeParseTrack, 1);
    });

    it('in the elements of a set', () => {
        const schema = p.set(changingObject());
        const input = (track: () => boolean) =>
            new Set([
                { a: 'no', b: { track } },
                { a: 1, b: { track } },
            ]);
        const isTrack = spy((): boolean => true);
        expect(schema.is(input(isTrack))).toBe(false);
        assertSpyCalls(isTrack, 0);

        const safeParseTrack = spy((): boolean => true);
        schema.safeParse(input(safeParseTrack));
        assertSpyCalls(safeParseTrack, 2);
    });

    it('in the keys of a map', () => {
        const schema = p.map(changingObject(), p.number());
        const input = (track: () => boolean) =>
            new Map([
                [{ a: 'no', b: { track } }, 1],
                [{ a: 1, b: { track } }, 2],
            ]);
        const isTrack = spy((): boolean => true);
        expect(schema.is(input(isTrack))).toBe(false);
        assertSpyCalls(isTrack, 0);

        const safeParseTrack = spy((): boolean => true);
        schema.safeParse(input(safeParseTrack));
        assertSpyCalls(safeParseTrack, 2);
    });
});

describe('is on an unknown key inside a schema that changes the value', () => {
    function wrapped(inner: p.Schema<unknown>): p.Schema<unknown> {
        return p.object({ inner, d: p.number().optional().default(0) }).refine(() => true, { code: 'custom' });
    }

    it('stops at an unknown key before a field with a callback in a strict object', () => {
        const track = spy((): boolean => true);
        expect(wrapped(p.object({ a: tracked() })).is({ inner: { extra: 1, a: { track } } })).toBe(false);
        assertSpyCalls(track, 0);
    });

    it('passes an unknown key in a strip object and runs the later callback once', () => {
        const track = spy((): boolean => true);
        expect(wrapped(p.object({ a: tracked() }).strip()).is({ inner: { extra: 1, a: { track } } })).toBe(true);
        assertSpyCalls(track, 1);
    });
});

describe('is on a duplicate inside a schema that changes the value', () => {
    function element(): p.Schema<unknown> {
        return p.union(p.number().optional().default(0), tracked());
    }

    const setInput = (track: () => boolean) => new Set<unknown>([undefined, 0, { track }]);
    const mapInput = (track: () => boolean) =>
        new Map<unknown, string>([
            [undefined, 'a'],
            [0, 'a'],
            [{ track }, 'a'],
        ]);

    function expectStopsAtDuplicate(schema: p.Schema<unknown>, input: (track: () => boolean) => unknown): void {
        const isTrack = spy((): boolean => true);
        expect(schema.is(input(isTrack))).toBe(false);
        assertSpyCalls(isTrack, 0);

        const safeParseTrack = spy((): boolean => true);
        schema.safeParse(input(safeParseTrack));
        assertSpyCalls(safeParseTrack, 1);
    }

    it('stops at the duplicate in the elements of a set', () => {
        expectStopsAtDuplicate(p.set(element()), setInput);
    });

    it('stops at the duplicate in the elements of a set under a refine', () => {
        expectStopsAtDuplicate(
            p.set(element()).refine(() => true, { code: 'custom' }),
            setInput,
        );
    });

    it('stops at the duplicate in the keys of a map', () => {
        expectStopsAtDuplicate(p.map(element(), p.string()), mapInput);
    });

    it('stops at the duplicate in the keys of a map under a refine', () => {
        expectStopsAtDuplicate(
            p.map(element(), p.string()).refine(() => true, { code: 'custom' }),
            mapInput,
        );
    });
});
