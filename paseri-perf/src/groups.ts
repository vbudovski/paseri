import { matchesGlob } from 'node:path';
import type { GroupName } from '../cases/_definition.ts';
import { ALL_GROUPS } from '../cases/_definition.ts';
import type { CaseChoice } from './cases.ts';
import { isRecord } from './guards.ts';

type Selects = readonly GroupName[] | 'shared' | 'not-measured';

interface GroupPattern {
    readonly pattern: string;
    readonly selects: Selects;
}

interface Selection {
    readonly areaGroups: ReadonlySet<GroupName>;
    readonly shared: boolean;
    readonly notMeasured: readonly string[];
    readonly unmapped: readonly string[];
}

function isGroupName(value: unknown): value is GroupName {
    return ALL_GROUPS.some((group) => group === value);
}

function parseSelects(value: unknown, label: string): Selects {
    if (value === 'shared' || value === 'not-measured') {
        return value;
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must select a list of groups, "shared" or "not-measured"`);
    }
    if (value.length === 0) {
        throw new Error(`${label} must select at least one group`);
    }
    const groups: GroupName[] = [];
    for (const item of value) {
        if (!isGroupName(item)) {
            throw new Error(`${label} selects unknown group ${JSON.stringify(item)}`);
        }
        groups.push(item);
    }

    return groups;
}

function parseGroupMap(json: unknown): GroupPattern[] {
    if (!isRecord(json) || !Array.isArray(json.patterns)) {
        throw new Error('groups.json must be an object with a patterns list');
    }

    return json.patterns.map((entry: unknown, index) => {
        if (!isRecord(entry) || typeof entry.pattern !== 'string') {
            throw new Error(`groups.json entry ${index} has no pattern`);
        }

        return {
            pattern: entry.pattern,
            selects: parseSelects(entry.selects, `groups.json entry ${index} (${entry.pattern})`),
        };
    });
}

function selectGroups(changedFiles: readonly string[], patterns: readonly GroupPattern[]): Selection {
    const areaGroups = new Set<GroupName>();
    let shared = false;
    const notMeasured: string[] = [];
    const unmapped: string[] = [];
    for (const file of changedFiles) {
        const matches = patterns.filter((entry) => matchesGlob(file, entry.pattern)).map((entry) => entry.selects);
        if (matches.length === 0) {
            unmapped.push(file);
            continue;
        }
        if (matches.includes('not-measured')) {
            notMeasured.push(file);
        }
        for (const selects of matches) {
            if (selects === 'shared') {
                shared = true;
            } else if (selects !== 'not-measured') {
                for (const group of selects) {
                    areaGroups.add(group);
                }
            }
        }
    }

    return { areaGroups, shared, notMeasured, unmapped };
}

function choiceFromSelection(selection: Selection): Omit<CaseChoice, 'only'> {
    const representativeGroups = selection.shared ? ALL_GROUPS.filter((group) => !selection.areaGroups.has(group)) : [];

    return { fullGroups: selection.areaGroups, representativeGroups: new Set(representativeGroups) };
}

export { choiceFromSelection, type GroupPattern, parseGroupMap, type Selection, type Selects, selectGroups };
