import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import { moduleName } from '../cases/_definition.ts';
import { definitions } from '../cases/index.ts';
import type { PerfCase } from './cases.ts';
import { chooseCases, expandDefinitions } from './cases.ts';
import type { ResolvedColumn } from './node-versions.ts';
import type { MeasurementOutcome } from './process.ts';
import { renderReport } from './report.ts';
import type { RunContext } from './report-input.ts';
import { caseResult, firstFailure, measuredPairs, reportInput } from './report-input.ts';
import type { RunRecord, Side } from './schedule.ts';
import { CONTROL_CASE_ID } from './schedule.ts';

const EMAIL_ID = 'string/email/runtime/safeParse/valid';
const HOME = '/Users/someone';
const REPOSITORY = '/work/paseri';
const INSTALL = `${REPOSITORY}/paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install`;

const newestLine: ResolvedColumn = {
    label: 'newest line',
    version: '27.0.0',
    binary: `${REPOSITORY}/paseri-perf/.work/node/v27.0.0/bin/node`,
    v8: '15.8.1',
};
const newestStable: ResolvedColumn = {
    label: 'newest stable',
    version: '26.13.1',
    binary: `${HOME}/.nvm/versions/node/v26.13.1/bin/node`,
    v8: '14.6.2',
};

const email: PerfCase = {
    id: EMAIL_ID,
    group: 'string',
    definitionName: 'email',
    moduleName: moduleName({ group: 'string', name: 'email' }),
    target: 'runtime',
    entry: 'safeParse',
    input: 'valid',
    representative: false,
};

const runFile = promisify(execFile);

// A real shell is the judge of the printed commands: it splits them into words and expands ~/.
async function shellWords(printed: string): Promise<string[]> {
    const script = `set -- ${printed}; for word in "$@"; do printf '%s\\n' "$word"; done`;
    const { stdout } = await runFile('sh', ['-c', script], { env: { HOME, PATH: '/usr/bin:/bin' } });
    return stdout.split('\n').slice(0, -1);
}

function ok(mean: number): MeasurementOutcome {
    return { ok: true, measurement: { mean, minimum: mean, maximum: mean, percentile75: mean, samples: 30 } };
}

function failed(error: string): MeasurementOutcome {
    return { ok: false, error };
}

function record(
    iteration: number,
    side: Side,
    outcome: MeasurementOutcome,
    column = 'newest line',
    pair: RunRecord['pair'] = 'case',
): RunRecord {
    return { column, iteration, caseId: EMAIL_ID, pair, side, outcome };
}

function context(overrides: Partial<RunContext> = {}): RunContext {
    return {
        baseRef: 'main',
        repositoryRoot: REPOSITORY,
        homeFolder: HOME,
        installs: { base: `${INSTALL}/base`, control: `${INSTALL}/control`, head: `${INSTALL}/head` },
        header: {
            base: { ref: 'main', tip: 'a'.repeat(40), mergeBase: 'b'.repeat(40) },
            head: 'c'.repeat(40),
            repositoryUrl: 'https://github.com/vbudovski/paseri',
            date: '2026-12-19T06:00:00.000Z',
            machine: { model: 'Mac16,8', cpu: 'Apple M4 Pro', os: 'macOS 27.2.1' },
            versionCheckSkip: undefined,
        },
        warnings: [],
        columns: [],
        cases: [email],
        skipped: new Set(),
        newOnHead: new Set(),
        moduleSizes: [],
        notMeasured: [],
        iterations: 20,
        ...overrides,
    };
}

describe('measuredPairs', () => {
    it('counts only pairs where both sides succeeded', () => {
        const records = [
            record(0, 'base', ok(100)),
            record(0, 'head', ok(110)),
            record(1, 'head', ok(111)),
            record(1, 'base', failed('exit code 1')),
            record(2, 'base', ok(102)),
            record(2, 'head', failed('exit code 1')),
        ];

        expect(measuredPairs(records, 'newest line', EMAIL_ID, 'case')).toEqual([{ base: 100, head: 110 }]);
    });

    it('pairs the base with the second base install for the control', () => {
        const records = [
            record(0, 'control', ok(101), 'newest line', 'control'),
            record(0, 'base', ok(100), 'newest line', 'control'),
            record(0, 'base', ok(90)),
        ];

        expect(measuredPairs(records, 'newest line', EMAIL_ID, 'control')).toEqual([{ base: 100, head: 101 }]);
    });

    it('ignores other columns', () => {
        const records = [record(0, 'base', ok(100)), record(0, 'head', ok(110), 'newest stable')];

        expect(measuredPairs(records, 'newest line', EMAIL_ID, 'case')).toEqual([]);
    });
});

describe('firstFailure', () => {
    it('reports the first failed run of the case in the column, with its error', () => {
        const records = [
            record(0, 'base', failed('other column'), 'newest stable'),
            record(0, 'base', ok(100)),
            record(0, 'head', failed('exit code 1\nRangeError: first')),
            record(1, 'base', failed('exit code 1\nRangeError: second')),
        ];

        expect(firstFailure(records, 'newest line', EMAIL_ID, 'case')).toEqual({
            side: 'head',
            iteration: 0,
            error: 'exit code 1\nRangeError: first',
        });
    });

    it('is undefined when every run succeeded', () => {
        expect(firstFailure([record(0, 'base', ok(100))], 'newest line', EMAIL_ID, 'case')).toBeUndefined();
    });
});

describe('caseResult', () => {
    it('gives a measured summary with the verdict from the pairs', () => {
        const records = Array.from({ length: 20 }, (_, iteration) => [
            record(iteration, 'base', ok(100)),
            record(iteration, 'head', ok(110)),
        ]).flat();

        const result = caseResult(context(), email, newestLine, records);

        expect(result.kind).toBe('measured');
        if (result.kind === 'measured') {
            expect(result.summary.verdict).toBe('slower');
            expect(result.summary.pairs).toBe(20);
        }
    });

    it('gives a failure on head the direct command, with paths inside the repository relative to it, and the --only command', () => {
        const records = [record(0, 'base', ok(100)), record(0, 'head', failed('exit code 1\nRangeError: boom'))];

        expect(caseResult(context(), email, newestLine, records)).toEqual({
            kind: 'failed',
            side: 'head',
            iteration: 0,
            error: 'exit code 1\nRangeError: boom',
            directCommand:
                'paseri-perf/.work/node/v27.0.0/bin/node ' +
                'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/entries/string__email__runtime__safeParse__valid.ts',
            command: 'deno task bench:compare main string --only string/email/',
        });
    });

    it('re-runs only the failed definition, not one whose name starts with it', async () => {
        const cases = expandDefinitions(definitions);
        const greaterThan = cases.find((perfCase) => perfCase.id.startsWith('number/gt/'));
        if (greaterThan === undefined) {
            throw new Error('No number/gt case');
        }
        const records = [record(0, 'base', ok(100)), record(0, 'head', failed('exit code 1'))].map((entry) => ({
            ...entry,
            caseId: greaterThan.id,
        }));

        const result = caseResult(context(), greaterThan, newestLine, records);
        const command = result.kind === 'failed' ? result.command : '';
        expect(command).toBe('deno task bench:compare main number --only number/gt/');

        const words = await shellWords(command);
        const only = words[words.indexOf('--only') + 1];
        const rerun = chooseCases(cases, {
            fullGroups: new Set(['number']),
            representativeGroups: new Set(),
            only,
        });
        expect(rerun.length).toBeGreaterThan(0);
        expect(rerun.filter((perfCase) => !perfCase.id.startsWith('number/gt/'))).toEqual([]);
    });

    it('writes a Node binary under the home folder from ~/, and points at the side that failed', () => {
        const records = [record(0, 'base', failed('timed out after 120 s'), 'newest stable')];

        const result = caseResult(context(), email, newestStable, records);

        expect(result.kind === 'failed' ? result.directCommand : undefined).toBe(
            '~/.nvm/versions/node/v26.13.1/bin/node ' +
                'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/base/entries/string__email__runtime__safeParse__valid.ts',
        );
    });

    it('writes the entry relative to a checkout inside the home folder, and the Node binary from ~/', () => {
        const repositoryRoot = `${HOME}/code/paseri`;
        const runFolder = `${repositoryRoot}/paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install`;
        const installs = { base: `${runFolder}/base`, control: `${runFolder}/control`, head: `${runFolder}/head` };
        const records = [record(0, 'head', failed('exit code 1'), 'newest stable')];

        const result = caseResult(context({ repositoryRoot, installs }), email, newestStable, records);

        expect(result.kind === 'failed' ? result.directCommand : undefined).toBe(
            '~/.nvm/versions/node/v26.13.1/bin/node ' +
                'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/entries/string__email__runtime__safeParse__valid.ts',
        );
    });

    it('keeps a Node binary outside the home folder and the repository absolute', () => {
        const records = [record(0, 'head', failed('exit code 1'), 'newest stable')];
        const column = { ...newestStable, binary: '/opt/node/v26.13.1/bin/node' };

        const result = caseResult(context(), email, column, records);

        expect(result.kind === 'failed' ? result.directCommand : undefined).toBe(
            '/opt/node/v26.13.1/bin/node ' +
                'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/entries/string__email__runtime__safeParse__valid.ts',
        );
    });

    it('writes paths in the error text relative to the repository or from ~/, and leaves other paths alone', () => {
        const run = `${REPOSITORY}/paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc`;
        const error = [
            'exit code 1',
            `Error: ENOENT: no such file or directory, open '${run}/install/head/dist/schema.js'`,
            `    at file://${run}/install/head/entries/string__email__runtime__safeParse__valid.ts:2:1`,
            `    at file://${HOME}/.nvm/versions/node/v26.13.1/lib/node_modules/loader.js:5:3`,
            `    at ${HOME}/.cache/paseri/helper.js:7:9`,
            '    at /opt/node/lib/internal/main.js:1:1',
        ].join('\n');
        const records = [record(0, 'base', ok(100)), record(0, 'head', failed(error))];

        const result = caseResult(context(), email, newestLine, records);

        expect(result.kind === 'failed' ? result.error : undefined).toBe(
            [
                'exit code 1',
                "Error: ENOENT: no such file or directory, open 'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/dist/schema.js'",
                '    at paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/entries/string__email__runtime__safeParse__valid.ts:2:1',
                '    at ~/.nvm/versions/node/v26.13.1/lib/node_modules/loader.js:5:3',
                '    at ~/.cache/paseri/helper.js:7:9',
                '    at /opt/node/lib/internal/main.js:1:1',
            ].join('\n'),
        );
    });

    describe('printing commands a shell reads back word for word', () => {
        const ENTRY =
            'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/head/entries/string__email__runtime__safeParse__valid.ts';
        const headFailure = [record(0, 'base', ok(100)), record(0, 'head', failed('exit code 1'))];

        async function directWords(binary: string): Promise<string[]> {
            const result = caseResult(context(), email, { ...newestLine, binary }, headFailure);
            return shellWords(result.kind === 'failed' ? result.directCommand : '');
        }

        it('a binary under the home folder with a space in its path', async () => {
            const binary = `${HOME}/Node Versions/v26.13.1/bin/node`;

            expect(await directWords(binary)).toEqual([binary, ENTRY]);
        });

        it('a binary outside the home folder with a space in its path', async () => {
            const binary = '/Applications/My Node/bin/node';

            expect(await directWords(binary)).toEqual([binary, ENTRY]);
        });

        it("a base ref with & and ' in its name", async () => {
            const baseRef = "feature/a&b'c";

            const result = caseResult(context({ baseRef }), email, newestLine, headFailure);

            expect(await shellWords(result.kind === 'failed' ? result.command : '')).toEqual([
                'deno',
                'task',
                'bench:compare',
                baseRef,
                'string',
                '--only',
                'string/email/',
            ]);
        });
    });

    describe('rewriting only whole paths in the error text', () => {
        function shownError(error: string, overrides: Partial<RunContext> = {}): string | undefined {
            const records = [record(0, 'base', ok(100)), record(0, 'head', failed(error))];
            const result = caseResult(context(overrides), email, newestLine, records);
            return result.kind === 'failed' ? result.error : undefined;
        }

        // Look-alikes the properties below don't draw.
        const examples = [
            ['/mnt/work/paseri/x.js', '/mnt/work/paseri/x.js'],
            ['/Volumes/b/Users/someone/x.js', '/Volumes/b/Users/someone/x.js'],
            ['/work/paseri-other/x.js', '/work/paseri-other/x.js'],
            ['/Users/someone-else/x.js', '/Users/someone-else/x.js'],
            ['/Users/someone.bak', '/Users/someone.bak'],
            ['/work/paseri.old/x', '/work/paseri.old/x'],
            ['(in /work/paseri.old)', '(in /work/paseri.old)'],
        ] as const;

        for (const [error, shown] of examples) {
            it(`shows ${error} as ${shown}`, () => {
                expect(shownError(error)).toBe(shown);
            });
        }

        // The rule: a path starts at the start of the text or after whitespace or one of ' " ` ( [ < = , and ends at the
        // end of the text or before whitespace or one of ' " ` ) ] > , : ; and a run of . ? or ! before such an end
        // ends it too. The checkout shows as . (./ before a bare trailing slash, nothing before a path inside it); home
        // shows as ~ (~/ before a slash). Both match in plain and file:// form.
        const PATH_STARTS = [' ', '\t', "'", '"', '`', '(', '[', '<', '=', ','];
        const PATH_ENDS = [' ', '\t', "'", '"', '`', ')', ']', '>', ',', ':', ';'];
        const FOLDERS = [
            { folder: REPOSITORY, inside: '', slashed: './', bare: '.' },
            { folder: HOME, inside: '~/', slashed: '~/', bare: '~' },
        ];
        const plainText = fc.stringMatching(/^[A-Za-z ]{0,12}$/);
        const opening = fc.oneof(
            fc.constant(''),
            fc.tuple(plainText, fc.constantFrom(...PATH_STARTS)).map(([text, start]) => text + start),
        );
        const closing = fc
            .tuple(
                fc.stringMatching(/^[.?!]{0,3}$/),
                fc.oneof(
                    fc.constant(''),
                    fc.tuple(fc.constantFrom(...PATH_ENDS), plainText).map(([end, text]) => end + text),
                ),
            )
            .map(([sentenceEnd, rest]) => sentenceEnd + rest);
        const folder = fc
            .tuple(fc.constantFrom(...FOLDERS), fc.boolean())
            .map(([forms, asUrl]) => ({ ...forms, spelling: asUrl ? `file://${forms.folder}` : forms.folder }));
        const pathInside = fc.stringMatching(/^[a-z][a-z0-9_.-]{0,8}(\/[a-z][a-z0-9_.-]{0,8}){0,2}$/);

        it('rewrites a folder that starts and ends a path', () => {
            const ending = fc.oneof(
                fc.tuple(pathInside, closing).map(([path, rest]) => ({
                    written: `/${path}${rest}`,
                    form: 'inside' as const,
                    rest: path + rest,
                })),
                closing.map((rest) => ({ written: `/${rest}`, form: 'slashed' as const, rest })),
                closing.map((rest) => ({ written: rest, form: 'bare' as const, rest })),
            );
            // Enough runs that each start and end character is drawn many times over.
            fc.assert(
                fc.property(opening, folder, ending, (start, forms, { written, form, rest }) => {
                    expect(shownError(start + forms.spelling + written)).toBe(start + forms[form] + rest);
                }),
                { numRuns: 1000 },
            );
        });

        it('leaves a folder alone when a letter, digit, - or .letter touches either side', () => {
            const touching = fc.oneof(fc.stringMatching(/^[A-Za-z0-9-]$/), fc.stringMatching(/^\.[A-Za-z]$/));
            fc.assert(
                fc.property(opening, folder, touching, fc.boolean(), closing, (start, forms, glue, before, end) => {
                    const error = before ? start + glue + forms.spelling + end : start + forms.spelling + glue + end;
                    expect(shownError(error)).toBe(error);
                }),
            );
        });

        it('writes a repository under the home folder relative to the repository, and the rest from ~/', () => {
            const repositoryRoot = `${HOME}/code/paseri`;

            expect(shownError(`${HOME}/code/paseri/b.ts`, { repositoryRoot })).toBe('b.ts');
            expect(shownError(`${HOME}/notes.txt`, { repositoryRoot })).toBe('~/notes.txt');
        });
    });

    it('is pending in a column that has not run yet', () => {
        const records = [record(0, 'base', ok(100)), record(0, 'head', ok(110))];

        expect(caseResult(context(), email, newestStable, records)).toEqual({ kind: 'pending' });
    });

    it('is new on head when the definition failed on base', () => {
        expect(caseResult(context({ newOnHead: new Set([EMAIL_ID]) }), email, newestLine, [])).toEqual({
            kind: 'new-on-head',
        });
    });

    it('is skipped when both sides run identical code', () => {
        expect(caseResult(context({ skipped: new Set([EMAIL_ID]) }), email, newestLine, [])).toEqual({
            kind: 'skipped-identical',
        });
    });
});

describe('reportInput', () => {
    function controlRecord(iteration: number, side: Side, outcome: MeasurementOutcome, column: string): RunRecord {
        return { ...record(iteration, side, outcome, column, 'control'), caseId: CONTROL_CASE_ID };
    }

    it('says how far a failed control got and how many pairs were planned', () => {
        const completed = Array.from({ length: 10 }, (_, iteration) => [
            controlRecord(iteration, 'base', ok(100), 'newest line'),
            controlRecord(iteration, 'control', ok(105), 'newest line'),
        ]).flat();
        const records: RunRecord[] = [
            ...completed,
            controlRecord(10, 'base', failed('exit code 1'), 'newest line'),
            controlRecord(0, 'base', failed('exit code 1'), 'newest stable'),
        ];

        const report = renderReport(
            reportInput(context({ columns: [newestLine, newestStable], iterations: 20 }), records, new Map()),
        );

        expect(report).toContain(
            'control +5.0% (second base install faster in 0/10), failed after 10 of 20 pairs, reliability unknown\n',
        );
        expect(report).toContain('control failed before any pair completed, reliability unknown\n');
    });

    it('warns about a failed control with the command that re-runs its failed process', () => {
        const records: RunRecord[] = [
            { ...record(0, 'control', ok(100), 'newest stable', 'control'), caseId: CONTROL_CASE_ID },
            {
                ...record(
                    0,
                    'base',
                    failed(`malformed measurement in ${HOME}/notes.txt\nError: boom`),
                    'newest stable',
                    'control',
                ),
                caseId: CONTROL_CASE_ID,
            },
        ];

        const { warnings } = reportInput(context({ columns: [newestLine, newestStable] }), records, new Map());

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).not.toContain(HOME);
        expect(warnings[0]).toContain('newest stable (base, iteration 0): malformed measurement in ~/notes.txt.');
        expect(warnings[0]).toContain(
            '~/.nvm/versions/node/v26.13.1/bin/node ' +
                'paseri-perf/.work/runs/2026-12-19-1800-bbbbbbb-ccccccc/install/base/entries/real-world__order__compiled__safeParse__valid.ts',
        );
    });
});
