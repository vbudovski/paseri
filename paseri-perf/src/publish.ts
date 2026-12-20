import { constants } from 'node:os';
import { join } from 'node:path';
import { ExpectedFailure } from './failure.ts';
import { isRecord } from './guards.ts';

const ARTIFACT_NAME = 'performance-regression';

const PULL_REQUEST_URL =
    /^https:\/\/github\.com\/(?=[^/]{1,39}\/)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\/(?!\.{1,2}\/)[A-Za-z0-9._-]+\/pull\/[1-9]\d*$/;
const PULL_REQUEST_NUMBER = /^[1-9]\d*$/;
const FULL_COMMIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const EXTENSION_COMMAND = 'gh pr-artifact';
const EXTENSION_REPOSITORY = 'github/gh-pr-artifact';
const EXTENSION_INSTALL_COMMAND = `gh extension install ${EXTENSION_REPOSITORY}`;

interface RunColumn {
    label: string;
    version: string;
    binary: string;
    v8: string;
}

interface RunMetadata {
    base: { ref: string; tip: string; mergeBase: string };
    head: string;
    startedAt: string;
    columns: RunColumn[];
}

function parsePullRequest(text: string): string {
    if (!PULL_REQUEST_URL.test(text) && !PULL_REQUEST_NUMBER.test(text)) {
        throw new ExpectedFailure(
            `Not a pull request: ${text} (expected a number or https://github.com/<owner>/<repo>/pull/<n>)`,
        );
    }
    return text;
}

function hasPullRequestArtifactExtension(extensionList: string): boolean {
    return extensionList.split('\n').some((line) => line.split('\t')[0]?.trim() === EXTENSION_COMMAND);
}

function missingExtensionMessage(): string {
    return `The gh extension pr-artifact is not installed. Install it with: ${EXTENSION_INSTALL_COMMAND}`;
}

function missingGitHubCliMessage(): string {
    return 'gh is not installed or not on PATH. Install it from https://cli.github.com';
}

function exitCodeFor(code: number | null, signal: NodeJS.Signals | null): number {
    if (signal !== null) {
        const signalNumber: number | undefined = constants.signals[signal];
        return signalNumber === undefined ? 1 : 128 + signalNumber;
    }
    return code ?? 1;
}

function readString(record: Record<string, unknown>, key: string): string {
    const value = record[key];
    if (typeof value !== 'string') {
        throw new ExpectedFailure(`run.json: "${key}" must be a string.`);
    }
    return value;
}

function readCommitHash(record: Record<string, unknown>, key: string): string {
    const value = readString(record, key);
    if (!FULL_COMMIT_HASH.test(value)) {
        throw new ExpectedFailure(`run.json: "${key}" must be a full commit hash.`);
    }
    return value;
}

function parseColumn(value: unknown): RunColumn {
    if (!isRecord(value)) {
        throw new ExpectedFailure('run.json: each column must be an object.');
    }
    return {
        label: readString(value, 'label'),
        version: readString(value, 'version'),
        binary: readString(value, 'binary'),
        v8: readString(value, 'v8'),
    };
}

function parseRunMetadata(json: unknown): RunMetadata {
    if (!isRecord(json)) {
        throw new ExpectedFailure('run.json must contain an object.');
    }
    const { base, columns } = json;
    if (!isRecord(base)) {
        throw new ExpectedFailure('run.json: "base" must be an object.');
    }
    if (!Array.isArray(columns)) {
        throw new ExpectedFailure('run.json: "columns" must be a list.');
    }
    return {
        base: {
            ref: readString(base, 'ref'),
            tip: readString(base, 'tip'),
            mergeBase: readString(base, 'mergeBase'),
        },
        head: readCommitHash(json, 'head'),
        startedAt: readString(json, 'startedAt'),
        columns: columns.map(parseColumn),
    };
}

function publishArguments(runFolder: string, run: RunMetadata, pullRequest: string): string[] {
    return [
        'pr-artifact',
        'publish',
        pullRequest,
        '--name',
        ARTIFACT_NAME,
        '--body-file',
        join(runFolder, 'report.md'),
        '--commit',
        run.head,
    ];
}

export {
    ARTIFACT_NAME,
    exitCodeFor,
    hasPullRequestArtifactExtension,
    missingExtensionMessage,
    missingGitHubCliMessage,
    parsePullRequest,
    parseRunMetadata,
    publishArguments,
    type RunColumn,
    type RunMetadata,
};
