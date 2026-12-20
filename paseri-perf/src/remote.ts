import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ExpectedFailure } from './failure.ts';

const runFile = promisify(execFile);

const SCP_LIKE_REMOTE = /^[^@/:]+@([^:/]+):(.+)$/;
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:']);
const GIT_PROTOCOLS: ReadonlySet<string> = new Set(['ssh:', 'git:']);

function repositoryWebUrl(remote: string): string {
    const trimmed = remote.trim();
    const scpLike = SCP_LIKE_REMOTE.exec(trimmed);
    const url = URL.parse(scpLike === null ? trimmed : `ssh://${scpLike[1]}/${scpLike[2]}`);
    if (url === null || !(WEB_PROTOCOLS.has(url.protocol) || GIT_PROTOCOLS.has(url.protocol))) {
        throw new ExpectedFailure(
            'The origin remote is not an https://, http://, ssh://, git:// or <user>@<host>:<path> address, ' +
                'so the report cannot link to the repository. ' +
                'A bare SSH host alias (<alias>:<path>) stops the run: use the host name.',
        );
    }
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
    return GIT_PROTOCOLS.has(url.protocol) ? `https://${url.hostname}${path}` : `${url.protocol}//${url.host}${path}`;
}

async function readRepositoryUrl(repositoryRoot: string): Promise<string> {
    let remote: string;
    try {
        remote = (await runFile('git', ['remote', 'get-url', 'origin'], { cwd: repositoryRoot })).stdout;
    } catch {
        throw new ExpectedFailure(
            "No origin remote. The report links to the repository's web page, so add one: git remote add origin <url>",
        );
    }
    return repositoryWebUrl(remote);
}

export { readRepositoryUrl, repositoryWebUrl };
