import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@std/expect';
import { afterAll, beforeAll, describe, it } from '@std/testing/bdd';
import type { EntryPoint, InputKind } from '../cases/_definition.ts';
import type { PerfCase } from './cases.ts';
import { entryFileName, entrySource } from './entry.ts';

describe('entryFileName', () => {
    it('replaces slashes with double underscores and adds the extension', () => {
        expect(entryFileName('object/strip-flat/compiled/safeParse/valid')).toBe(
            'object__strip-flat__compiled__safeParse__valid.ts',
        );
    });
});

// Stand-ins for the installed harness and cases: one schema accepts every input, the other rejects every input.
const MEASURE_STUB = `export function measureCall() {
    return { mean: 1, minimum: 1, maximum: 1, percentile75: 1, samples: 30 };
}
`;

const DEFINITION_STUB = `export function findDefinition(definitions, group, name) {
    return definitions.find((definition) => definition.group === group && definition.name === name);
}
`;

const CASES_STUB = `const accepting = {
    safeParse: (value) => ({ ok: true, value }),
    parse: (value) => value,
    is: () => true,
    '~standard': { validate: (value) => ({ value }) },
};
const rejecting = {
    safeParse: () => ({ ok: false, messages: () => [] }),
    parse: () => {
        throw new Error('Invalid type.');
    },
    is: () => false,
    '~standard': { validate: () => ({ issues: [{ message: 'Invalid type.' }] }) },
};
const inputs = { valid: 1, extraKeys: 2, invalid: 3, invalidEarly: 4 };
export const definitions = [
    { group: 'real-world', name: 'accepts', schema: () => accepting, inputs },
    { group: 'real-world', name: 'rejects', schema: () => rejecting, inputs },
];
`;

const COMBINATIONS: readonly (readonly [EntryPoint, InputKind])[] = [
    ['safeParse', 'valid'],
    ['safeParse', 'extra-keys'],
    ['safeParse', 'invalid'],
    ['parse', 'valid'],
    ['parse', 'extra-keys'],
    ['is', 'valid'],
    ['is', 'invalid-early'],
    ['standard', 'valid'],
    // Not in the matrix today, but parse's check has to read a throw the right way round for a rejected input too.
    ['parse', 'invalid'],
];

const ACCEPTED_INPUTS: ReadonlySet<InputKind> = new Set(['valid', 'extra-keys']);

interface EntryRun {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
}

describe('entrySource checking the result before timing', () => {
    let folder = '';

    beforeAll(async () => {
        folder = await mkdtemp(join(tmpdir(), 'paseri-perf-entry-'));
        await Promise.all(['entries', 'harness', 'cases'].map((name) => mkdir(join(folder, name))));
        await writeFile(join(folder, 'harness', 'measure.ts'), MEASURE_STUB);
        await writeFile(join(folder, 'cases', '_definition.ts'), DEFINITION_STUB);
        await writeFile(join(folder, 'cases', 'real-world.ts'), CASES_STUB);
    });

    afterAll(async () => {
        await rm(folder, { recursive: true, force: true });
    });

    async function runEntry(entry: EntryPoint, input: InputKind, definitionName: string): Promise<EntryRun> {
        const perfCase: PerfCase = {
            id: `real-world/${definitionName}/runtime/${entry}/${input}`,
            group: 'real-world',
            definitionName,
            moduleName: definitionName,
            target: 'runtime',
            entry,
            input,
            representative: false,
        };
        const file = join(folder, 'entries', entryFileName(perfCase.id));
        await writeFile(file, entrySource(perfCase));
        const output = await new Deno.Command(Deno.execPath(), {
            args: ['run', '--no-config', '--quiet', file],
        }).output();
        const decoder = new TextDecoder();
        return { exitCode: output.code, stdout: decoder.decode(output.stdout), stderr: decoder.decode(output.stderr) };
    }

    for (const [entry, input] of COMBINATIONS) {
        const accepted = ACCEPTED_INPUTS.has(input);
        const holds = accepted ? 'accepts' : 'rejects';
        const fails = accepted ? 'rejects' : 'accepts';

        it(`times ${entry} on the ${input} input when the schema ${holds} it`, async () => {
            const run = await runEntry(entry, input, holds);
            expect(run).toEqual({
                exitCode: 0,
                stdout: '{"mean":1,"minimum":1,"maximum":1,"percentile75":1,"samples":30}\n',
                stderr: '',
            });
        });

        it(`stops ${entry} on the ${input} input when the schema ${fails} it`, async () => {
            const run = await runEntry(entry, input, fails);
            expect(run.exitCode).not.toBe(0);
            expect(run.stdout).toBe('');
            expect(run.stderr).toContain(
                accepted
                    ? `expected the ${input} input to be accepted, but it was rejected`
                    : `expected the ${input} input to be rejected, but it was accepted`,
            );
            if (entry === 'parse' && accepted) {
                expect(run.stderr).toContain('Invalid type.');
            }
        });
    }
});
