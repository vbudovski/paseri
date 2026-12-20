import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { ALL_GROUPS } from '../cases/_definition.ts';
import { definitions } from '../cases/index.ts';
import { parseArguments } from './arguments.ts';
import { chooseCases, expandDefinitions } from './cases.ts';
import { ExpectedFailure } from './failure.ts';

describe('parseArguments', () => {
    it('takes the base ref alone', () => {
        expect(parseArguments(['main'])).toEqual({ baseRef: 'main', groups: [], all: false, force: false });
    });

    it('takes groups and a name filter', () => {
        const parsed = parseArguments(['main', 'string', '--only', 'email']);
        expect(parsed.groups).toEqual(['string']);
        expect(parsed.only).toBe('email');
    });

    it('rejects groups together with --all', () => {
        expect(() => parseArguments(['main', 'string', '--all'])).toThrow();
    });

    it('rejects an unknown group, listing the valid ones', () => {
        expect(() => parseArguments(['main', 'strings'])).toThrow(ALL_GROUPS.join(', '));
    });

    it('rejects a missing base ref with the usage text', () => {
        expect(() => parseArguments([])).toThrow(ExpectedFailure);
        expect(() => parseArguments([])).toThrow('Usage:');
    });

    it('rejects an unknown option with the usage text', () => {
        expect(() => parseArguments(['main', '--frobnicate'])).toThrow(ExpectedFailure);
        expect(() => parseArguments(['main', '--frobnicate'])).toThrow('Usage:');
    });

    it('lets an error that is not about the arguments through unchanged, so it prints with its stack', () => {
        const failure = new RangeError('reading the arguments failed');
        const argv: string[] = ['main'];
        argv[Symbol.iterator] = () => {
            throw failure;
        };

        let thrown: unknown;
        try {
            parseArguments(argv);
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBe(failure);
    });

    it('takes a case id copied from a report table, selecting the same cases as the plain id', () => {
        const plain = 'object/strip-flat/runtime/safeParse/valid';
        const pasted = 'object/\u200bstrip-\u2060flat/\u200bruntime/\u200bsafeParse/\u200bvalid';
        const cases = expandDefinitions(definitions);
        const chosenIds = (only: string | undefined): string[] =>
            chooseCases(cases, {
                fullGroups: new Set(ALL_GROUPS),
                representativeGroups: new Set(),
                ...(only === undefined ? {} : { only }),
            }).map((perfCase) => perfCase.id);

        const parsed = parseArguments(['main', '--only', pasted]);

        expect(parsed.only).toBe(plain);
        expect(chosenIds(parsed.only)).toEqual([plain]);
        expect(chosenIds(parsed.only)).toEqual(chosenIds(parseArguments(['main', '--only', plain]).only));
    });

    it('sets force', () => {
        expect(parseArguments(['main', '--force']).force).toBe(true);
    });
});
