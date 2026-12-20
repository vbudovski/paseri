import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import type { CaseResult, ReportCase, ReportInput } from './report.ts';
import { fence, renderReport } from './report.ts';
import type { CaseSummary, Verdict } from './verdict.ts';

function summary(medianDifference: number, verdict: Verdict, headFasterPairs = 10): CaseSummary {
    return {
        baseMean: 100,
        headMean: 100 * (1 + medianDifference),
        difference: medianDifference / 2,
        pairs: 20,
        headFasterPairs,
        baseFasterPairs: 20 - headFasterPairs,
        medianDifference,
        baseVariation: 0.01,
        headVariation: 0.01,
        verdict,
    };
}

const BASE_TIP = 'a'.repeat(40);
const MERGE_BASE = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const STDERR_LINE = 'RangeError: boom | with a pipe';
const SPECIAL_CHARACTERS = /[\u200b\u2011\u2060\u00a0]/;

function fixture(overrides: Partial<ReportInput> = {}): ReportInput {
    const cases: ReportCase[] = [
        {
            id: 'object/small',
            group: 'object',
            results: {
                'newest line': { kind: 'measured', summary: summary(0.024, 'slower', 3) },
                'newest stable': { kind: 'measured', summary: summary(0, 'level') },
            },
        },
        {
            id: 'object/large',
            group: 'object',
            results: {
                'newest line': { kind: 'measured', summary: summary(0.101, 'slower', 1) },
                'newest stable': { kind: 'measured', summary: summary(-0.03, 'faster', 17) },
            },
        },
        {
            id: 'array/plain',
            group: 'array',
            results: {
                'newest line': { kind: 'skipped-identical' },
                'newest stable': { kind: 'new-on-head' },
            },
        },
        {
            id: 'string/email',
            group: 'string',
            results: {
                'newest line': {
                    kind: 'failed',
                    side: 'head',
                    iteration: 4,
                    error: `exited with code 1\n${STDERR_LINE}`,
                    directCommand: 'node run/install/head/entries/string-email.ts',
                    command: 'deno task bench:compare main string --only string/email/',
                },
                'newest stable': { kind: 'pending' },
            },
        },
    ];
    return {
        base: { ref: 'main', tip: BASE_TIP, mergeBase: MERGE_BASE },
        head: HEAD,
        repositoryUrl: 'https://github.com/vbudovski/paseri',
        date: '2026-12-19',
        machine: { model: 'Mac15,6', cpu: 'Apple M3 Pro', os: 'macOS 27.2' },
        versionCheckSkip: undefined,
        warnings: [],
        columns: [
            {
                label: 'newest line',
                version: 'v27.0.0-alpha.0.3.0',
                v8: '15.6.75.60',
                control: summary(0.004, 'level', 9),
                unreliable: true,
                pausedMilliseconds: 0,
            },
            {
                label: 'newest stable',
                version: 'v26.13.1',
                v8: '14.6.202.33',
                control: summary(-0.001, 'level', 11),
                unreliable: false,
                pausedMilliseconds: 90000,
            },
        ],
        cases,
        moduleSizes: [
            { name: 'object/small', baseBytes: 1000, headBytes: 1100 },
            { name: 'object/new', baseBytes: undefined, headBytes: 500 },
        ],
        notMeasured: ['paseri-lib/src/schemas/date.ts'],
        ...overrides,
    };
}

function sectionOf(report: string, heading: string): string {
    const start = report.indexOf(`\n${heading}\n`);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = report.indexOf('\n## ', start + 1);
    return report.slice(start, next === -1 ? undefined : next);
}

describe('renderReport', () => {
    it('lists the sections in the specified order', () => {
        const report = renderReport(fixture());
        const headings = [
            '# Performance comparison',
            '## Summary',
            '## Slower',
            '## Failures',
            '## object',
            '## array',
            '## string',
            '## Compiled module size',
            '## Changed, not measured',
            '## Method',
            '## Details',
        ];
        const positions = headings.map(
            (heading) => report.indexOf(`\n${heading}\n`) + (heading.startsWith('# P') ? 1 : 0),
        );
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual(positions.toSorted((left, right) => left - right));
    });

    it('shows full hashes, versions, controls and reliability in the header', () => {
        const report = renderReport(fixture());
        expect(report).toContain(BASE_TIP);
        expect(report).toContain(MERGE_BASE);
        expect(report).toContain(HEAD);
        expect(report).toContain('Node v27.0.0-alpha.0.3.0 (V8 15.6.75.60)');
        expect(report).toContain('control +0.4% (second base install faster in 9/20)');
        expect(report).toContain('control -0.1% (second base install faster in 11/20)');
        expect(report).toContain('unreliable');
        expect(report).toContain('Apple M3 Pro');
    });

    it('says control not run for a column without control records', () => {
        const [first, second] = fixture().columns;
        if (first === undefined || second === undefined) {
            throw new Error('The fixture has two columns');
        }
        const report = renderReport(
            fixture({ columns: [first, { ...second, control: undefined, pausedMilliseconds: 0 }] }),
        );

        expect(report).toContain('- **newest stable**: Node v26.13.1 (V8 14.6.202.33), control not run\n');
    });

    it('gives the time a column paused for a busy machine in seconds', () => {
        const [first, second] = fixture().columns;
        if (first === undefined || second === undefined) {
            throw new Error('The fixture has two columns');
        }
        const report = renderReport(fixture({ columns: [first, { ...second, pausedMilliseconds: 20_000 }] }));

        expect(report).toContain(
            '- **newest stable**: Node v26.13.1 (V8 14.6.202.33), control -0.1% (second base install faster in 11/20), paused 20 s while the machine was busy\n',
        );
    });

    it('keeps the partial control numbers of a column whose control failed, and says so', () => {
        const [first, second] = fixture().columns;
        if (first === undefined || second === undefined) {
            throw new Error('The fixture has two columns');
        }
        const report = renderReport(
            fixture({
                columns: [
                    {
                        ...first,
                        control: { ...summary(0.05, 'level', 0), pairs: 10, baseFasterPairs: 10 },
                        unreliable: false,
                        controlFailure: { completedPairs: 10, plannedPairs: 20 },
                    },
                    { ...second, control: undefined, controlFailure: { completedPairs: 0, plannedPairs: 20 } },
                ],
            }),
        );

        expect(report).toContain(
            '- **newest line**: Node v27.0.0-alpha.0.3.0 (V8 15.6.75.60), control +5.0% (second base install faster in 0/10), failed after 10 of 20 pairs, reliability unknown\n',
        );
        expect(report).toContain(
            '- **newest stable**: Node v26.13.1 (V8 14.6.202.33), control failed before any pair completed, reliability unknown,',
        );
    });

    it('says unreliable, not reliability unknown, when the pairs before a control failed already reach a verdict', () => {
        const [first] = fixture().columns;
        if (first === undefined) {
            throw new Error('The fixture has two columns');
        }
        const report = renderReport(
            fixture({
                columns: [
                    {
                        ...first,
                        control: { ...summary(0.05, 'slower', 0), pairs: 17, baseFasterPairs: 17 },
                        unreliable: true,
                        controlFailure: { completedPairs: 17, plannedPairs: 20 },
                        pausedMilliseconds: 0,
                    },
                ],
            }),
        );

        expect(report).toContain(
            '- **newest line**: Node v27.0.0-alpha.0.3.0 (V8 15.6.75.60), control +5.0% (second base install faster in 0/17), failed after 17 of 20 pairs, unreliable\n',
        );
    });

    it('notes a skipped Node version check and renders warnings', () => {
        const report = renderReport(fixture({ versionCheckSkip: 'unanswered', warnings: ['Machine was busy'] }));
        expect(report).toContain(
            "Node version check skipped: nodejs.org didn't answer, so the columns use the newest versions installed with nvm.",
        );
        expect(report).toContain('> **Warning:** Machine was busy');
        expect(renderReport(fixture())).not.toContain('version check skipped');
    });

    it('notes a version check skipped because the release index could not be read', () => {
        expect(renderReport(fixture({ versionCheckSkip: 'unreadable' }))).toContain(
            "> Node version check skipped: nodejs.org's release index couldn't be read, so the columns use the newest versions installed with nvm.",
        );
    });

    it('counts faster, level, slower and failed cases per column', () => {
        const summaryTable = sectionOf(renderReport(fixture()), '## Summary');
        expect(summaryTable).toContain('| Column | faster | level | slower | failed |');
        expect(summaryTable).toContain('| newest\u00a0line | 0 | 0 | 2 | 1 |');
        expect(summaryTable).toContain('| newest\u00a0stable | 1 | 1 | 0 | 0 |');
    });

    it('lists slower cases with the larger median difference first', () => {
        const slower = sectionOf(renderReport(fixture()), '## Slower');
        const large = slower.indexOf('| object/\u200blarge |');
        const small = slower.indexOf('| object/\u200bsmall |');
        expect(large).toBeGreaterThan(0);
        expect(small).toBeGreaterThan(large);
        expect(slower).not.toContain('newest\u00a0stable');
        expect(slower).toContain('+10.1%');
        expect(slower).toContain('head faster in 1/20');
    });

    it('says None when nothing is slower', () => {
        const report = renderReport(fixture({ cases: [] }));
        expect(sectionOf(report, '## Slower')).toContain('None.');
    });

    it('shows failures with side, iteration, error text and both re-run commands', () => {
        const failures = sectionOf(renderReport(fixture()), '## Failures');
        expect(failures).toContain('head');
        expect(failures).toContain('iteration 4');
        expect(failures).toContain(STDERR_LINE);
        expect(failures).toContain('```\nnode run/install/head/entries/string-email.ts\n```');
        expect(failures).toContain('```\ndeno task bench:compare main string --only string/email/\n```');
    });

    it('omits Failures when nothing failed', () => {
        const report = renderReport(fixture({ cases: [] }));
        expect(report).not.toContain('## Failures');
    });

    it('escapes pipes inside table cells', () => {
        const report = renderReport(
            fixture({
                cases: [
                    {
                        id: 'weird|name',
                        group: 'object',
                        results: { 'newest line': { kind: 'pending' } },
                    },
                ],
            }),
        );
        expect(report).toContain('weird\\|name');
    });

    it('shows statuses without numbers for skipped, new, failed and pending cases', () => {
        const report = renderReport(fixture());
        const array = sectionOf(report, '## array');
        expect(array).toContain('unchanged (identical code)');
        expect(array).toContain('new on head');
        expect(array).not.toMatch(/\d%/);
        const string = sectionOf(report, '## string');
        expect(string).toContain('failed (see Failures)');
        expect(string).toContain('pending');
    });

    it('shows median, mean and pairs in group tables', () => {
        const object = sectionOf(renderReport(fixture()), '## object');
        expect(object).toContain('| object/\u200bsmall | +2.4%\u00a0slower | +1.2% | head faster in 3/20 |');
        expect(object).toContain('-3.0%\u00a0faster');
        expect(object).toContain('| +0.0% | +0.0% | head faster in 10/20 |');
    });

    it('shows module sizes and marks a schema new on head', () => {
        const sizes = sectionOf(renderReport(fixture()), '## Compiled module size');
        expect(sizes).toContain('| object/small | 1000 | 1100 | +100 B (+10.0%) |');
        expect(sizes).toContain('| object/new | - | 500 | new on head |');
    });

    it('says None under module sizes when no module compiled', () => {
        expect(sectionOf(renderReport(fixture({ moduleSizes: [] })), '## Compiled module size')).toBe(
            '\n## Compiled module size\n\nNone.\n',
        );
    });

    it('lists published files that were not measured', () => {
        const report = renderReport(fixture());
        expect(sectionOf(report, '## Changed, not measured')).toContain('paseri-lib/src/schemas/date.ts');
        const empty = renderReport(fixture({ notMeasured: [] }));
        expect(sectionOf(empty, '## Changed, not measured')).toContain('None.');
    });

    it('explains the mean column and an unreliable column in the method note', () => {
        expect(sectionOf(renderReport(fixture()), '## Method')).toContain(
            'enough pairs agree. ' +
                "The mean column is the difference between the two sides' means, shown for comparison; it doesn't decide the verdict. " +
                "Each column also runs a control, base against a second install of base; a column marked unreliable had its control come out faster or slower, so don't trust its verdicts. " +
                'See [paseri-perf/README.md]',
        );
    });

    it('links the README in the method note', () => {
        expect(sectionOf(renderReport(fixture()), '## Method')).toContain(
            `[paseri-perf/README.md](https://github.com/vbudovski/paseri/blob/${HEAD}/paseri-perf/README.md)`,
        );
    });

    describe('details and wrapping', () => {
        const STRICT_FLAT = 'object/strict-flat/runtime/safeParse/valid';
        const STRIP_FLAT = 'object/strip-flat/runtime/safeParse/valid';
        const EMAIL = 'string/email/compiled/is/valid';
        const STRICT_FLAT_CELL = 'object/\u200bstrict-\u2060flat/\u200bruntime/\u200bsafeParse/\u200bvalid';
        const STRIP_FLAT_CELL = 'object/\u200bstrip-\u2060flat/\u200bruntime/\u200bsafeParse/\u200bvalid';
        const EMAIL_CELL = 'string/\u200bemail/\u200bcompiled/\u200bis/\u200bvalid';
        const DIRECT_COMMAND =
            'node paseri-perf/.work/runs/2026-12-19-1700-aaaaaaa-ccccccc/install/head/entries/string-email-compiled-is-valid.ts';
        const COMMAND = 'deno task bench:compare main string --only string/email/';

        function measured(overrides: Partial<CaseSummary>): CaseResult {
            return { kind: 'measured', summary: { ...summary(0, 'level'), ...overrides } };
        }

        // Input order puts the string group first; the report orders by group, then input order, then column.
        const cases: ReportCase[] = [
            {
                id: EMAIL,
                group: 'string',
                results: {
                    'newest line': {
                        kind: 'failed',
                        side: 'base',
                        iteration: 2,
                        error: 'exited with code 1',
                        directCommand: DIRECT_COMMAND,
                        command: COMMAND,
                    },
                    'newest stable': measured({
                        baseMean: 3.1,
                        headMean: 3.12,
                        difference: 0.0062,
                        baseVariation: 0.04,
                        headVariation: 0.036,
                    }),
                },
            },
            {
                id: STRICT_FLAT,
                group: 'object',
                results: {
                    'newest line': measured({
                        baseMean: 38.24,
                        headMean: 38.41,
                        difference: 0.0044,
                        baseVariation: 0.011,
                        headVariation: 0.013,
                    }),
                    'newest stable': measured({
                        baseMean: 41.02,
                        headMean: 40.93,
                        difference: -0.0022,
                        baseVariation: 0.009,
                        headVariation: 0.01,
                    }),
                },
            },
            {
                id: STRIP_FLAT,
                group: 'object',
                results: {
                    'newest line': measured({
                        baseMean: 61.44,
                        headMean: 63.31,
                        difference: 0.0304,
                        medianDifference: 0.031,
                        headFasterPairs: 2,
                        baseFasterPairs: 18,
                        baseVariation: 0.0081,
                        headVariation: 0.0094,
                        verdict: 'slower',
                    }),
                    'newest stable': measured({
                        baseMean: 66,
                        headMean: 66.5,
                        difference: 0.0076,
                        medianDifference: 0.007,
                        baseVariation: 0.024,
                        headVariation: 0.031,
                    }),
                },
            },
        ];

        it('ends with each measured case and column, in group order, with means and variations', () => {
            const report = renderReport(fixture({ cases }));
            expect(report.endsWith(sectionOf(report, '## Details'))).toBe(true);
            expect(sectionOf(report, '## Details')).toBe(
                [
                    '',
                    '## Details',
                    '',
                    "Mean of the per-run means for each side, and each side's coefficient of variation across its runs.",
                    '',
                    '| Case | Column | base ns | head ns | mean | base CV | head CV |',
                    '| --- | --- | --- | --- | --- | --- | --- |',
                    `| ${STRICT_FLAT_CELL} | newest\u00a0line | 38.2 | 38.4 | +0.4% | 1.1% | 1.3% |`,
                    `| ${STRICT_FLAT_CELL} | newest\u00a0stable | 41.0 | 40.9 | -0.2% | 0.9% | 1.0% |`,
                    `| ${STRIP_FLAT_CELL} | newest\u00a0line | 61.4 | 63.3 | +3.0% | 0.8% | 0.9% |`,
                    `| ${STRIP_FLAT_CELL} | newest\u00a0stable | 66.0 | 66.5 | +0.8% | 2.4% | 3.1% |`,
                    `| ${EMAIL_CELL} | newest\u00a0stable | 3.1 | 3.1 | +0.6% | 4.0% | 3.6% |`,
                    '',
                ].join('\n'),
            );
        });

        it('says None in Details when no case was measured', () => {
            expect(sectionOf(renderReport(fixture({ cases: [] })), '## Details')).toBe('\n## Details\n\nNone.\n');
        });

        it('gives the Slower table both variations', () => {
            const slower = sectionOf(renderReport(fixture({ cases })), '## Slower');
            expect(slower).toContain(
                '| Case | Column | base ns | head ns | difference | mean | pairs | base CV | head CV |',
            );
            expect(slower).toContain(
                `| ${STRIP_FLAT_CELL} | newest\u00a0line | 61.4 | 63.3 | +3.1% | +3.0% | head faster in 2/20 | 0.8% | 0.9% |`,
            );
        });

        it('keeps a verdict on one line and the pairs text breakable in group tables', () => {
            const object = sectionOf(renderReport(fixture({ cases })), '## object');
            expect(object).toContain(
                `| ${STRIP_FLAT_CELL} | +3.1%\u00a0slower | +3.0% | head faster in 2/20 | +0.7% | +0.8% | head faster in 10/20 |`,
            );
            expect(object).toContain('| Case | newest line | newest line mean | newest line pairs |');
        });

        it('keeps headings, list items, code fences and table headers plain', () => {
            const report = renderReport(fixture({ cases }));
            const failures = sectionOf(report, '## Failures');
            expect(failures).toContain(`### ${EMAIL} (newest line)`);
            expect(failures).toContain(`\`\`\`\n${DIRECT_COMMAND}\n\`\`\``);
            expect(failures).toContain(`\`\`\`\n${COMMAND}\n\`\`\``);
            const lines = report.split('\n');
            const plainLines = lines.filter(
                (line, index) => !line.startsWith('|') || !(lines[index - 1] ?? '').startsWith('|'),
            );
            expect(plainLines.filter((line) => SPECIAL_CHARACTERS.test(line))).toEqual([]);
            expect(report).toContain('- **newest line**: Node');
        });
    });

    it('gives every table row as many cells as its header', () => {
        const lines = renderReport(fixture()).split('\n');
        const cellCount = (line: string): number => line.split(/(?<!\\)\|/).length - 2;
        let expected = 0;
        let tables = 0;
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index] as string;
            if (!line.startsWith('|')) {
                expected = 0;
                continue;
            }
            if (expected === 0) {
                expected = cellCount(line);
                tables += 1;
            }
            expect(cellCount(line)).toBe(expected);
        }
        expect(tables).toBeGreaterThanOrEqual(5);
    });
});

describe('fence', () => {
    const backtickRun = fc.integer({ min: 1, max: 12 }).map((length) => '`'.repeat(length));
    const plainText = fc.stringMatching(/^[A-Za-z \n]{0,8}$/);
    const text = fc.array(fc.oneof(plainText, backtickRun)).map((parts) => parts.join(''));

    it('wraps the text in the shortest backtick marker of 3 or more that the text does not contain', () => {
        fc.assert(
            fc.property(text, (inside) => {
                const [opening, middle, closing, ...rest] = fence(inside);
                expect(rest).toEqual([]);
                expect(middle).toBe(inside);
                expect(closing).toBe(opening);
                expect(opening).toMatch(/^`{3,}$/);
                expect(inside.includes(opening)).toBe(false);
                expect(opening.length === 3 || inside.includes(opening.slice(1))).toBe(true);
            }),
        );
    });
});
