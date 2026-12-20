import type { GroupName } from '../cases/_definition.ts';
import { ALL_GROUPS } from '../cases/_definition.ts';
import type { MachineDescription } from './machine.ts';
import type { ColumnLabel, VersionCheckSkip } from './node-versions.ts';
import type { Side } from './schedule.ts';
import type { CaseSummary } from './verdict.ts';

type CaseResult =
    | { readonly kind: 'measured'; readonly summary: CaseSummary }
    | {
          readonly kind: 'failed';
          readonly side: Side;
          readonly iteration: number;
          readonly error: string;
          readonly directCommand: string;
          readonly command: string;
      }
    | { readonly kind: 'skipped-identical' }
    | { readonly kind: 'new-on-head' }
    | { readonly kind: 'pending' };

interface ReportCase {
    readonly id: string;
    readonly group: GroupName;
    readonly results: Readonly<Record<string, CaseResult>>;
}

interface ReportColumn {
    readonly label: ColumnLabel;
    readonly version: string;
    readonly v8: string;
    readonly control: CaseSummary | undefined;
    readonly controlFailure?: { readonly completedPairs: number; readonly plannedPairs: number };
    readonly unreliable: boolean;
    readonly pausedMilliseconds: number;
}

interface ReportInput {
    readonly base: { readonly ref: string; readonly tip: string; readonly mergeBase: string };
    readonly head: string;
    readonly repositoryUrl: string;
    readonly date: string;
    readonly machine: MachineDescription;
    readonly versionCheckSkip: VersionCheckSkip | undefined;
    readonly warnings: readonly string[];
    readonly columns: readonly ReportColumn[];
    readonly cases: readonly ReportCase[];
    readonly moduleSizes: readonly {
        readonly name: string;
        readonly baseBytes: number | undefined;
        readonly headBytes: number;
    }[];
    readonly notMeasured: readonly string[];
}

const VERSION_CHECK_NOTES: Record<VersionCheckSkip, string> = {
    unanswered:
        "Node version check skipped: nodejs.org didn't answer, so the columns use the newest versions installed with nvm.",
    unreadable:
        "Node version check skipped: nodejs.org's release index couldn't be read, so the columns use the newest versions installed with nvm.",
};
const DETAILS_NOTE =
    "Mean of the per-run means for each side, and each side's coefficient of variation across its runs.";

function signed(value: number, digits: number): string {
    const text = value.toFixed(digits);
    if (Number(text) === 0) {
        return `+${(0).toFixed(digits)}`;
    }
    return value > 0 ? `+${text}` : text;
}

function percent(fraction: number): string {
    return `${signed(fraction * 100, 1)}%`;
}

function nanoseconds(value: number): string {
    return value.toFixed(1);
}

function variationText(fraction: number): string {
    return `${(fraction * 100).toFixed(1)}%`;
}

function pairsText(summary: CaseSummary): string {
    return `head faster in ${summary.headFasterPairs}/${summary.pairs}`;
}

function cell(text: string): string {
    return text.replaceAll('|', '\\|');
}

// GitHub keeps these characters in table cells (it strips <wbr>). A case id then breaks only after a slash, and a
// short phrase stays on one line. A word joiner after a plain hyphen, unlike U+2011, still lets a typed search find
// the id. arguments.ts turns a pasted case id back for --only.
function caseIdCell(id: string): string {
    return id.replaceAll('/', '/\u200B').replaceAll('-', '-\u2060');
}

function unbrokenCell(text: string): string {
    return text.replaceAll(' ', '\u00A0');
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
    const lines = [`| ${headers.map(cell).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
    for (const row of rows) {
        lines.push(`| ${row.map(cell).join(' | ')} |`);
    }
    return lines;
}

function fence(text: string): string[] {
    let longest = 0;
    for (const run of text.match(/`+/g) ?? []) {
        longest = Math.max(longest, run.length);
    }
    const marker = '`'.repeat(Math.max(3, longest + 1));
    return [marker, text, marker];
}

function verdictText(summary: CaseSummary): string {
    if (summary.verdict === 'level') {
        return percent(summary.medianDifference);
    }
    return `${percent(summary.medianDifference)} ${summary.verdict}`;
}

function statusText(result: CaseResult | undefined): string {
    switch (result?.kind) {
        case 'skipped-identical':
            return 'unchanged (identical code)';
        case 'new-on-head':
            return 'new on head';
        case 'failed':
            return 'failed (see Failures)';
        default:
            return 'pending';
    }
}

function controlText(column: ReportColumn): string {
    const { control, controlFailure } = column;
    if (control === undefined) {
        if (controlFailure === undefined) {
            return 'control not run';
        }
        return 'control failed before any pair completed, reliability unknown';
    }
    const text = `control ${percent(control.medianDifference)} (second base install faster in ${control.headFasterPairs}/${control.pairs})`;
    if (controlFailure === undefined) {
        return text;
    }
    const failed = `${text}, failed after ${controlFailure.completedPairs} of ${controlFailure.plannedPairs} pairs`;
    // The pairs that completed already make the column unreliable, and columnLine says so.
    return column.unreliable ? failed : `${failed}, reliability unknown`;
}

function columnLine(column: ReportColumn): string {
    const parts = [`- **${column.label}**: Node ${column.version} (V8 ${column.v8}), ${controlText(column)}`];
    if (column.unreliable) {
        parts.push('unreliable');
    }
    if (column.pausedMilliseconds > 0) {
        parts.push(`paused ${Math.round(column.pausedMilliseconds / 1000)} s while the machine was busy`);
    }
    return parts.join(', ');
}

function headerSection(input: ReportInput): string[] {
    const lines = [
        '# Performance comparison',
        '',
        `- Base: \`${input.base.ref}\` at ${input.base.tip} (merge-base ${input.base.mergeBase})`,
        `- Head: ${input.head}`,
        `- Date: ${input.date}`,
        `- Machine: ${input.machine.model}, ${input.machine.cpu}, ${input.machine.os}`,
        ...input.columns.map(columnLine),
    ];
    if (input.versionCheckSkip !== undefined) {
        lines.push('', `> ${VERSION_CHECK_NOTES[input.versionCheckSkip]}`);
    }
    for (const warning of input.warnings) {
        lines.push('', `> **Warning:** ${warning}`);
    }
    return lines;
}

function summarySection(input: ReportInput): string[] {
    const rows = input.columns.map((column) => {
        const counts = { faster: 0, level: 0, slower: 0, failed: 0 };
        for (const reportCase of input.cases) {
            const result = reportCase.results[column.label];
            if (result?.kind === 'measured') {
                counts[result.summary.verdict] += 1;
            } else if (result?.kind === 'failed') {
                counts.failed += 1;
            }
        }
        return [
            unbrokenCell(column.label),
            String(counts.faster),
            String(counts.level),
            String(counts.slower),
            String(counts.failed),
        ];
    });
    return ['## Summary', '', ...table(['Column', 'faster', 'level', 'slower', 'failed'], rows)];
}

function slowerSection(input: ReportInput): string[] {
    const slower: { id: string; label: string; summary: CaseSummary }[] = [];
    for (const reportCase of input.cases) {
        for (const column of input.columns) {
            const result = reportCase.results[column.label];
            if (result?.kind === 'measured' && result.summary.verdict === 'slower') {
                slower.push({ id: reportCase.id, label: column.label, summary: result.summary });
            }
        }
    }
    if (slower.length === 0) {
        return ['## Slower', '', 'None.'];
    }
    slower.sort((left, right) => right.summary.medianDifference - left.summary.medianDifference);
    const rows = slower.map(({ id, label, summary }) => [
        caseIdCell(id),
        unbrokenCell(label),
        nanoseconds(summary.baseMean),
        nanoseconds(summary.headMean),
        percent(summary.medianDifference),
        percent(summary.difference),
        pairsText(summary),
        variationText(summary.baseVariation),
        variationText(summary.headVariation),
    ]);
    const headers = ['Case', 'Column', 'base ns', 'head ns', 'difference', 'mean', 'pairs', 'base CV', 'head CV'];
    return ['## Slower', '', ...table(headers, rows)];
}

function failuresSection(input: ReportInput): string[] {
    const lines: string[] = [];
    for (const reportCase of input.cases) {
        for (const column of input.columns) {
            const result = reportCase.results[column.label];
            if (result?.kind !== 'failed') {
                continue;
            }
            lines.push(
                '',
                `### ${reportCase.id} (${column.label})`,
                '',
                `Failed on ${result.side}, iteration ${result.iteration}.`,
                '',
                ...fence(result.error),
                '',
                'Re-run this process from the repository root, for its whole error output:',
                '',
                ...fence(result.directCommand),
                '',
                'After a fix, re-run the definition:',
                '',
                ...fence(result.command),
            );
        }
    }
    if (lines.length === 0) {
        return [];
    }
    return ['## Failures', ...lines];
}

function groupSection(input: ReportInput, group: GroupName): string[] {
    const cases = input.cases.filter((reportCase) => reportCase.group === group);
    if (cases.length === 0) {
        return [];
    }
    const headers = ['Case'];
    for (const column of input.columns) {
        headers.push(column.label, `${column.label} mean`, `${column.label} pairs`);
    }
    const rows = cases.map((reportCase) => {
        const row = [caseIdCell(reportCase.id)];
        for (const column of input.columns) {
            const result = reportCase.results[column.label];
            if (result?.kind === 'measured') {
                row.push(
                    unbrokenCell(verdictText(result.summary)),
                    percent(result.summary.difference),
                    pairsText(result.summary),
                );
            } else {
                row.push(statusText(result), '', '');
            }
        }
        return row;
    });
    return [`## ${group}`, '', ...table(headers, rows)];
}

function moduleSizeSection(input: ReportInput): string[] {
    if (input.moduleSizes.length === 0) {
        return ['## Compiled module size', '', 'None.'];
    }
    const rows = input.moduleSizes.map(({ name, baseBytes, headBytes }) => {
        if (baseBytes === undefined) {
            return [name, '-', String(headBytes), 'new on head'];
        }
        const bytes = headBytes - baseBytes;
        return [
            name,
            String(baseBytes),
            String(headBytes),
            `${signed(bytes, 0)} B (${signed((bytes / baseBytes) * 100, 1)}%)`,
        ];
    });
    return ['## Compiled module size', '', ...table(['Schema', 'base bytes', 'head bytes', 'difference'], rows)];
}

function notMeasuredSection(input: ReportInput): string[] {
    if (input.notMeasured.length === 0) {
        return ['## Changed, not measured', '', 'None.'];
    }
    return ['## Changed, not measured', '', ...input.notMeasured.map((name) => `- ${name}`)];
}

function methodSection(input: ReportInput): string[] {
    const readmeUrl = `${input.repositoryUrl}/blob/${input.head}/paseri-perf/README.md`;
    return [
        '## Method',
        '',
        `Each case runs in paired fresh Node processes on base and head, alternating order, and the difference is the median of the per-pair ratios. A case counts as faster or slower only when that median passes the threshold and enough pairs agree. The mean column is the difference between the two sides' means, shown for comparison; it doesn't decide the verdict. Each column also runs a control, base against a second install of base; a column marked unreliable had its control come out faster or slower, so don't trust its verdicts. See [paseri-perf/README.md](${readmeUrl}) for the full method.`,
    ];
}

function detailsSection(input: ReportInput): string[] {
    const rows: string[][] = [];
    for (const reportCase of ALL_GROUPS.flatMap((group) => input.cases.filter((item) => item.group === group))) {
        for (const column of input.columns) {
            const result = reportCase.results[column.label];
            if (result?.kind !== 'measured') {
                continue;
            }
            const { summary } = result;
            rows.push([
                caseIdCell(reportCase.id),
                unbrokenCell(column.label),
                nanoseconds(summary.baseMean),
                nanoseconds(summary.headMean),
                percent(summary.difference),
                variationText(summary.baseVariation),
                variationText(summary.headVariation),
            ]);
        }
    }
    if (rows.length === 0) {
        return ['## Details', '', 'None.'];
    }
    const headers = ['Case', 'Column', 'base ns', 'head ns', 'mean', 'base CV', 'head CV'];
    return ['## Details', '', DETAILS_NOTE, '', ...table(headers, rows)];
}

function renderReport(input: ReportInput): string {
    const sections = [
        headerSection(input),
        summarySection(input),
        slowerSection(input),
        failuresSection(input),
        ...ALL_GROUPS.map((group) => groupSection(input, group)),
        moduleSizeSection(input),
        notMeasuredSection(input),
        methodSection(input),
        detailsSection(input),
    ];
    return `${sections
        .filter((section) => section.length > 0)
        .map((section) => section.join('\n'))
        .join('\n\n')}\n`;
}

export { type CaseResult, fence, type ReportCase, type ReportColumn, type ReportInput, renderReport };
