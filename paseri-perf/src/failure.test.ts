import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCall, assertSpyCalls, spy } from '@std/testing/mock';
import { ExpectedFailure, errorReason, messageOf, printFailure } from './failure.ts';

describe('printFailure', () => {
    it('prints an unexpected error as the error itself, so its cause is kept', () => {
        const print = spy((_value: unknown) => {});
        const cause = new Error('ENOENT: no such file');
        const error = new RangeError('index out of range', { cause });

        printFailure(error, print);

        assertSpyCalls(print, 1);
        expect(print.calls[0]?.args[0]).toBe(error);
        expect(error.cause).toBe(cause);
    });

    it('prints only the message of an expected failure', () => {
        const print = spy((_value: unknown) => {});

        printFailure(new ExpectedFailure('Machine busy (load 6.20). Close other work or pass --force.'), print);

        assertSpyCall(print, 0, { args: ['Machine busy (load 6.20). Close other work or pass --force.'] });
    });

    it('prints a thrown value that is not an error as is', () => {
        const print = spy((_value: unknown) => {});

        printFailure('plain string', print);

        assertSpyCall(print, 0, { args: ['plain string'] });
    });
});

describe('messageOf', () => {
    it("gives an error's message", () => {
        expect(messageOf(new TypeError('not a function'))).toBe('not a function');
    });

    it('reads a thrown value that is not an error as text', () => {
        expect(messageOf(42)).toBe('42');
        expect(messageOf(undefined)).toBe('undefined');
    });
});

describe('errorReason', () => {
    it("joins an error's non-empty lines with semicolons", () => {
        expect(errorReason(new Error('Command failed: ps\nps: weird failure  \n\n'))).toBe(
            'Command failed: ps; ps: weird failure',
        );
    });

    it('reads a thrown value that is not an error as text', () => {
        expect(errorReason('offline')).toBe('offline');
    });
});
