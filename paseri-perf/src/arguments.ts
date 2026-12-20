import { parseArgs } from 'node:util';
import type { GroupName } from '../cases/_definition.ts';
import { ALL_GROUPS } from '../cases/_definition.ts';
import { ExpectedFailure } from './failure.ts';
import { hasCodePrefix } from './guards.ts';

interface CompareArguments {
    readonly baseRef: string;
    readonly groups: readonly GroupName[];
    readonly all: boolean;
    readonly only?: string;
    readonly force: boolean;
}

const USAGE = 'Usage: deno task bench:compare <base-ref> [group...] [--all] [--only <name>] [--force]';

// The report's tables put U+200B after each slash of a case id and U+2060 after each hyphen (report.ts). Reports
// written before that used U+2011 for each hyphen.
function plainCaseId(text: string): string {
    return text.replaceAll('\u200B', '').replaceAll('\u2060', '').replaceAll('\u2011', '-');
}

function isGroupName(value: string): value is GroupName {
    return ALL_GROUPS.some((group) => group === value);
}

function readArguments(argv: readonly string[]): CompareArguments {
    const { values, positionals } = parseArgs({
        args: [...argv],
        options: {
            all: { type: 'boolean', default: false },
            force: { type: 'boolean', default: false },
            only: { type: 'string' },
        },
        allowPositionals: true,
    });
    const [baseRef, ...names] = positionals;
    if (baseRef === undefined) {
        throw new ExpectedFailure(USAGE);
    }
    const groups: GroupName[] = [];
    for (const name of names) {
        if (!isGroupName(name)) {
            throw new ExpectedFailure(`Unknown group ${name}. Valid groups: ${ALL_GROUPS.join(', ')}.`);
        }
        groups.push(name);
    }
    if (values.all && groups.length > 0) {
        throw new ExpectedFailure(`Pass groups or --all, not both.\n${USAGE}`);
    }
    const parsed = { baseRef, groups, all: values.all, force: values.force };

    return values.only === undefined ? parsed : { ...parsed, only: plainCaseId(values.only) };
}

function parseArguments(argv: readonly string[]): CompareArguments {
    try {
        return readArguments(argv);
    } catch (error) {
        if (hasCodePrefix(error, 'ERR_PARSE_ARGS_')) {
            throw new ExpectedFailure(`${error.message}\n${USAGE}`);
        }
        throw error;
    }
}

export { type CompareArguments, parseArguments };
