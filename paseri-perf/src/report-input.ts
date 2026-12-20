import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { quote } from 'shell-quote';
import type { PerfCase } from './cases.ts';
import { entryPath } from './entry.ts';
import type { ResolvedColumn } from './node-versions.ts';
import type { CaseResult, ReportColumn, ReportInput } from './report.ts';
import type { RunRecord, Side } from './schedule.ts';
import { CONTROL_CASE_ID } from './schedule.ts';
import type { MeasuredPair } from './verdict.ts';
import { controlIsUnreliable, summarize } from './verdict.ts';

interface RunContext {
    readonly baseRef: string;
    readonly repositoryRoot: string;
    readonly homeFolder: string;
    readonly installs: Readonly<Record<Side, string>>;
    readonly header: Omit<ReportInput, 'warnings' | 'columns' | 'cases' | 'moduleSizes' | 'notMeasured'>;
    readonly warnings: readonly string[];
    readonly columns: readonly ResolvedColumn[];
    readonly cases: readonly PerfCase[];
    readonly skipped: ReadonlySet<string>;
    readonly newOnHead: ReadonlySet<string>;
    readonly moduleSizes: ReportInput['moduleSizes'];
    readonly notMeasured: readonly string[];
    readonly iterations: number;
}

interface RunFailure {
    readonly side: Side;
    readonly iteration: number;
    readonly error: string;
}

function measuredPairs(
    records: readonly RunRecord[],
    column: string,
    caseId: string,
    pair: RunRecord['pair'],
): MeasuredPair[] {
    const bases = new Map<number, number>();
    const others = new Map<number, number>();
    for (const record of records) {
        if (record.column === column && record.caseId === caseId && record.pair === pair && record.outcome.ok) {
            (record.side === 'base' ? bases : others).set(record.iteration, record.outcome.measurement.mean);
        }
    }
    return [...bases].flatMap(([iteration, base]) => {
        const head = others.get(iteration);
        return head === undefined ? [] : [{ base, head }];
    });
}

function firstFailure(
    records: readonly RunRecord[],
    column: string,
    caseId: string,
    pair: RunRecord['pair'],
): RunFailure | undefined {
    for (const record of records) {
        if (record.column === column && record.caseId === caseId && record.pair === pair && !record.outcome.ok) {
            return { side: record.side, iteration: record.iteration, error: record.outcome.error };
        }
    }
    return undefined;
}

function pathInside(folder: string, path: string): string | undefined {
    const relativePath = relative(folder, path);
    const outside = relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
    return outside ? undefined : relativePath;
}

// The report is published to pull requests, so it keeps the repository's and the home folder's location out.
// The ~/ stays outside the quoting so the shell still expands it.
function pathWord(context: RunContext, path: string): string {
    const inRepository = pathInside(context.repositoryRoot, path);
    if (inRepository !== undefined) {
        return quote([inRepository]);
    }
    const inHome = pathInside(context.homeFolder, path);
    return inHome === undefined ? quote([path]) : `~/${quote([inHome])}`;
}

const PATH_START = `(^|[\\s'"\`(\\[<=,])`;
// A sentence can end right after a path, so a run of . ? or ! ends it too when what follows would end a path.
const PATH_ENDS_HERE = `(?=[.?!]*(?:$|[\\s'"\`)\\]>,:;]))`;
const PATH_END = `(?:(\\/)${PATH_ENDS_HERE}|(\\/)|${PATH_ENDS_HERE})`;

interface FolderForms {
    /** Before a path inside the folder. */
    readonly inside: string;
    /** For the folder with a trailing slash and nothing after it. */
    readonly slashed: string;
    readonly bare: string;
}

// Only where a whole path starts with the folder, in plain or file:// URL form: /mnt<root> and <root>-other stay.
function replaceFolder(text: string, folder: string, forms: FolderForms): string {
    const spellings = [pathToFileURL(folder).href, folder].map((form) => RegExp.escape(form)).join('|');
    const pattern = new RegExp(`${PATH_START}(?:${spellings})${PATH_END}`, 'g');
    return text.replace(pattern, (_match, start: string, slashed?: string, slashBeforePath?: string) => {
        if (slashed !== undefined) {
            return start + forms.slashed;
        }
        return start + (slashBeforePath === undefined ? forms.bare : forms.inside);
    });
}

function displayText(context: RunContext, text: string): string {
    const relativeToRepository = replaceFolder(text, resolve(context.repositoryRoot), {
        inside: '',
        slashed: './',
        bare: '.',
    });
    return replaceFolder(relativeToRepository, resolve(context.homeFolder), { inside: '~/', slashed: '~/', bare: '~' });
}

function directCommand(context: RunContext, column: ResolvedColumn, side: Side, caseId: string): string {
    return `${pathWord(context, column.binary)} ${pathWord(context, entryPath(context.installs[side], caseId))}`;
}

function caseResult(
    context: RunContext,
    perfCase: PerfCase,
    column: ResolvedColumn,
    records: readonly RunRecord[],
): CaseResult {
    if (context.newOnHead.has(perfCase.id)) {
        return { kind: 'new-on-head' };
    }
    if (context.skipped.has(perfCase.id)) {
        return { kind: 'skipped-identical' };
    }
    const failure = firstFailure(records, column.label, perfCase.id, 'case');
    if (failure !== undefined) {
        const only = `${perfCase.group}/${perfCase.definitionName}/`;
        const command = `deno task bench:compare ${quote([context.baseRef, perfCase.group, '--only', only])}`;
        return {
            kind: 'failed',
            ...failure,
            error: displayText(context, failure.error),
            directCommand: directCommand(context, column, failure.side, perfCase.id),
            command,
        };
    }
    const pairs = measuredPairs(records, column.label, perfCase.id, 'case');
    return pairs.length === 0 ? { kind: 'pending' } : { kind: 'measured', summary: summarize(pairs) };
}

function reportInput(
    context: RunContext,
    records: readonly RunRecord[],
    pausedMilliseconds: ReadonlyMap<string, number>,
): ReportInput {
    const warnings = [...context.warnings];
    const columns = context.columns.map((column): ReportColumn => {
        const pairs = measuredPairs(records, column.label, CONTROL_CASE_ID, 'control');
        const control = pairs.length === 0 ? undefined : summarize(pairs);
        const failure = firstFailure(records, column.label, CONTROL_CASE_ID, 'control');
        if (failure !== undefined) {
            const rerun = directCommand(context, column, failure.side, CONTROL_CASE_ID);
            warnings.push(
                `The control failed on ${column.label} (${failure.side}, iteration ${failure.iteration}): ${displayText(context, failure.error).split('\n')[0]}. ` +
                    `For its whole error output, run from the repository root: \`${rerun}\``,
            );
        }
        return {
            label: column.label,
            version: column.version,
            v8: column.v8,
            control,
            ...(failure === undefined
                ? {}
                : { controlFailure: { completedPairs: pairs.length, plannedPairs: context.iterations } }),
            unreliable: control !== undefined && controlIsUnreliable(control),
            pausedMilliseconds: pausedMilliseconds.get(column.label) ?? 0,
        };
    });
    const cases = context.cases.map((perfCase) => ({
        id: perfCase.id,
        group: perfCase.group,
        results: Object.fromEntries(
            context.columns.map((column) => [column.label, caseResult(context, perfCase, column, records)]),
        ),
    }));
    return {
        ...context.header,
        warnings,
        columns,
        cases,
        moduleSizes: context.moduleSizes,
        notMeasured: context.notMeasured,
    };
}

export { caseResult, firstFailure, measuredPairs, type RunContext, type RunFailure, reportInput };
