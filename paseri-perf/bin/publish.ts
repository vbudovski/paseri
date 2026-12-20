import { execFile, spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ExpectedFailure, printFailure } from '../src/failure.ts';
import { isCode } from '../src/guards.ts';
import type { RunMetadata } from '../src/publish.ts';
import {
    exitCodeFor,
    hasPullRequestArtifactExtension,
    missingExtensionMessage,
    missingGitHubCliMessage,
    parsePullRequest,
    parseRunMetadata,
    publishArguments,
} from '../src/publish.ts';
import { requireSupportedNode } from '../src/supported-node.ts';

const USAGE = 'Usage: bench:publish <run folder> <pull request number or URL>';

async function readRunMetadata(runFolder: string): Promise<RunMetadata> {
    let text: string;
    try {
        text = await readFile(join(runFolder, 'run.json'), 'utf8');
    } catch (error) {
        if (isCode(error, 'ENOENT')) {
            throw new ExpectedFailure(`No run.json in ${runFolder}.`);
        }
        throw error;
    }
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new ExpectedFailure(`run.json in ${runFolder} is not valid JSON.`);
    }
    return parseRunMetadata(json);
}

async function requireReport(runFolder: string): Promise<void> {
    try {
        await access(join(runFolder, 'report.md'));
    } catch (error) {
        if (isCode(error, 'ENOENT')) {
            throw new ExpectedFailure(`No report.md in ${runFolder}. Run bench:compare first.`);
        }
        throw error;
    }
}

function runGitHub(args: string[]): Promise<number> {
    return new Promise((resolveExitCode, reject) => {
        const child = spawn('gh', args, { stdio: 'inherit' });
        child.on('error', reject);
        child.on('close', (code, signal) => resolveExitCode(exitCodeFor(code, signal)));
    });
}

function listExtensions(): Promise<string> {
    return new Promise((resolveOutput, reject) => {
        execFile('gh', ['extension', 'list'], (error, stdout) => {
            if (isCode(error, 'ENOENT')) {
                reject(new ExpectedFailure(missingGitHubCliMessage()));
            } else if (error) {
                reject(error);
            } else {
                resolveOutput(stdout);
            }
        });
    });
}

async function requireExtension(): Promise<void> {
    if (!hasPullRequestArtifactExtension(await listExtensions())) {
        throw new ExpectedFailure(missingExtensionMessage());
    }
}

try {
    requireSupportedNode(process.versions.node);
    const [folderArgument, pullRequestArgument, ...rest] = process.argv.slice(2);
    if (folderArgument === undefined || pullRequestArgument === undefined || rest.length > 0) {
        throw new ExpectedFailure(USAGE);
    }
    const pullRequest = parsePullRequest(pullRequestArgument);
    const runFolder = resolve(folderArgument);
    const run = await readRunMetadata(runFolder);
    await requireReport(runFolder);
    await requireExtension();
    process.exitCode = await runGitHub(publishArguments(runFolder, run, pullRequest));
} catch (error) {
    printFailure(error, console.error);
    process.exitCode = 1;
}
