import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import { ExpectedFailure } from './failure.ts';
import {
    ARTIFACT_NAME,
    exitCodeFor,
    hasPullRequestArtifactExtension,
    missingExtensionMessage,
    missingGitHubCliMessage,
    parsePullRequest,
    parseRunMetadata,
    publishArguments,
} from './publish.ts';

const sampleRun = {
    base: { ref: 'main', tip: 'a'.repeat(40), mergeBase: 'b'.repeat(40) },
    head: 'c'.repeat(40),
    startedAt: '2026-12-19T06:27:54.166Z',
    columns: [{ label: 'newest stable', version: 'v26.15.1', binary: '/node', v8: '14.6.202.34-node.59' }],
};

const ownerArbitrary = fc
    .array(fc.stringMatching(/^[A-Za-z0-9]{1,8}$/), { minLength: 1, maxLength: 4 })
    .map((segments) => segments.join('-'));
const repositoryArbitrary = fc
    .stringMatching(/^[A-Za-z0-9._-]{1,50}$/)
    .filter((repository) => repository !== '.' && repository !== '..');
const pullUrl = (owner: string, repository: string, number = '1'): string =>
    `https://github.com/${owner}/${repository}/pull/${number}`;
const numberArbitrary = fc.integer({ min: 1, max: 2 ** 31 }).map(String);
const urlArbitrary = fc
    .tuple(ownerArbitrary, repositoryArbitrary, numberArbitrary)
    .map(([owner, repository, number]) => pullUrl(owner, repository, number));

describe('parsePullRequest', () => {
    it('accepts a pull request URL', () => {
        fc.assert(
            fc.property(urlArbitrary, (url) => {
                expect(parsePullRequest(url)).toBe(url);
            }),
        );
    });

    it('accepts a bare pull request number', () => {
        fc.assert(
            fc.property(numberArbitrary, (number) => {
                expect(parsePullRequest(number)).toBe(number);
            }),
        );
    });

    it('rejects a URL with a suffix', () => {
        fc.assert(
            fc.property(
                urlArbitrary,
                fc.constantFrom('/', '/files', '/commits/abc', '?tab=files', '#issuecomment-1', 'x', '.diff'),
                (url, suffix) => {
                    expect(() => parsePullRequest(`${url}${suffix}`)).toThrow(ExpectedFailure);
                },
            ),
        );
    });

    it('rejects a URL that is not https on github.com', () => {
        fc.assert(
            fc.property(
                ownerArbitrary,
                repositoryArbitrary,
                numberArbitrary,
                fc.constantFrom(
                    (path: string) => `http://github.com/${path}`,
                    (path: string) => `https://example.com/${path}`,
                    (path: string) => `https://www.github.com/${path}`,
                    (path: string) => `https://github.com.evil.test/${path}`,
                    (path: string) => ` https://github.com/${path}`,
                ),
                (owner, repository, number, build) => {
                    expect(() => parsePullRequest(build(`${owner}/${repository}/pull/${number}`))).toThrow(
                        ExpectedFailure,
                    );
                },
            ),
        );
    });

    it('rejects a URL whose number is missing, zero, padded or not a number', () => {
        fc.assert(
            fc.property(
                ownerArbitrary,
                repositoryArbitrary,
                fc.constantFrom('', '0', '00', '007', 'abc', '1a', '-1', '1.5'),
                (owner, repository, number) => {
                    expect(() => parsePullRequest(pullUrl(owner, repository, number))).toThrow(ExpectedFailure);
                },
            ),
        );
    });

    it('rejects text that is not a positive integer or URL', () => {
        for (const text of ['', '0', '007', '-5', '+5', '1.5', ' 5', '5 ', '5\n', '1e3', '#42', 'abc']) {
            expect(() => parsePullRequest(text)).toThrow(ExpectedFailure);
        }
    });

    it('rejects an owner or repository with characters GitHub does not allow', () => {
        const disallowed = fc.constantFrom('?', '#', ' ', '/', '@', ':', '%', '\\');
        fc.assert(
            fc.property(ownerArbitrary, disallowed, (owner, character) => {
                expect(() => parsePullRequest(pullUrl(`${owner}${character}x`, 'repo'))).toThrow(ExpectedFailure);
                expect(() => parsePullRequest(pullUrl(owner, `repo${character}x`))).toThrow(ExpectedFailure);
            }),
        );
    });

    it('rejects an owner with a leading, trailing or doubled hyphen', () => {
        for (const owner of ['a-', '-a', 'a--b', '-', '--', 'a---b']) {
            expect(() => parsePullRequest(pullUrl(owner, 'repo'))).toThrow(ExpectedFailure);
        }
    });

    it('accepts an owner of 39 characters and rejects one of 40', () => {
        const url = pullUrl('a'.repeat(39), 'repo');
        expect(parsePullRequest(url)).toBe(url);
        expect(() => parsePullRequest(pullUrl('a'.repeat(40), 'repo'))).toThrow(ExpectedFailure);
    });

    it('rejects an owner containing a dot or an underscore', () => {
        fc.assert(
            fc.property(ownerArbitrary, fc.constantFrom('.', '_'), (owner, character) => {
                expect(() => parsePullRequest(pullUrl(`${owner}${character}x`, 'repo'))).toThrow(ExpectedFailure);
                expect(() => parsePullRequest(pullUrl(`${character}${owner}`, 'repo'))).toThrow(ExpectedFailure);
            }),
        );
    });

    it('accepts a repository with dots, underscores and hyphens', () => {
        for (const repository of ['my.repo', 'my_repo', 'my-repo', '.github', '_x', 'a.b_c-d', '...', '.a']) {
            const url = pullUrl('owner', repository);
            expect(parsePullRequest(url)).toBe(url);
        }
    });

    it('rejects the repository names . and ..', () => {
        for (const repository of ['.', '..']) {
            expect(() => parsePullRequest(pullUrl('owner', repository))).toThrow(ExpectedFailure);
        }
    });
});

describe('hasPullRequestArtifactExtension', () => {
    it('finds the extension in gh extension list output', () => {
        const output = 'gh stack\tgithub/gh-stack\tv0.1.0\ngh pr-artifact\tgithub/gh-pr-artifact\tv0.5.1\n';

        expect(hasPullRequestArtifactExtension(output)).toBe(true);
    });

    it('does not find it among other extensions or in empty output', () => {
        expect(hasPullRequestArtifactExtension('gh stack\tgithub/gh-stack\tv0.1.0\n')).toBe(false);
        expect(hasPullRequestArtifactExtension('')).toBe(false);
    });

    it('counts a fork under another owner', () => {
        expect(hasPullRequestArtifactExtension('gh pr-artifact\tsomeone/gh-pr-artifact\tv1\n')).toBe(true);
    });

    it('counts a local install with an empty repository column', () => {
        expect(hasPullRequestArtifactExtension('gh pr-artifact\t\t\n')).toBe(true);
    });

    it('does not match a command that only starts with the name', () => {
        expect(hasPullRequestArtifactExtension('gh pr-artifact-extra\tgithub/gh-pr-artifact-extra\tv1\n')).toBe(false);
    });
});

describe('install messages', () => {
    it('says how to install gh', () => {
        expect(missingGitHubCliMessage()).toContain('https://cli.github.com');
    });

    it('says how to install the extension', () => {
        expect(missingExtensionMessage()).toContain('gh extension install github/gh-pr-artifact');
    });
});

describe('exitCodeFor', () => {
    it('keeps the exit code of a normal exit', () => {
        fc.assert(
            fc.property(fc.integer({ min: 0, max: 255 }), (code) => {
                expect(exitCodeFor(code, null)).toBe(code);
            }),
        );
    });

    it('gives 128 plus the signal number for a signal', () => {
        expect(exitCodeFor(null, 'SIGINT')).toBe(130);
        expect(exitCodeFor(null, 'SIGTERM')).toBe(143);
        expect(exitCodeFor(null, 'SIGKILL')).toBe(137);
    });

    it('gives 1 when there is neither a code nor a signal', () => {
        expect(exitCodeFor(null, null)).toBe(1);
    });

    it('gives 1 for a signal name the platform does not know', () => {
        expect(exitCodeFor(null, 'SIGMADEUP' as NodeJS.Signals)).toBe(1);
    });
});

describe('parseRunMetadata', () => {
    it('reads a complete run.json', () => {
        expect(parseRunMetadata(sampleRun)).toEqual(sampleRun);
    });

    it('rejects a missing head', () => {
        const { head: _head, ...withoutHead } = sampleRun;

        expect(() => parseRunMetadata(withoutHead)).toThrow();
    });

    it('rejects a column with a wrongly typed field', () => {
        const broken = { ...sampleRun, columns: [{ ...sampleRun.columns[0], v8: 14 }] };

        expect(() => parseRunMetadata(broken)).toThrow();
    });

    it('accepts a 40 or 64 character lowercase hash', () => {
        for (const head of ['a'.repeat(40), '0123456789abcdef'.repeat(4)]) {
            expect(parseRunMetadata({ ...sampleRun, head }).head).toBe(head);
        }
    });

    it('rejects anything else with an expected failure', () => {
        for (const head of [
            'HEAD',
            'main',
            'abc1234',
            'A'.repeat(40),
            'g'.repeat(40),
            'a'.repeat(41),
            'a'.repeat(39),
            'a'.repeat(63),
            'a'.repeat(65),
            '',
        ]) {
            expect(() => parseRunMetadata({ ...sampleRun, head })).toThrow(ExpectedFailure);
        }
    });
});

describe('publishArguments', () => {
    it('lists the gh arguments for the extension', () => {
        const url = 'https://github.com/vbudovski/paseri/pull/42';

        expect(publishArguments('/runs/one', parseRunMetadata(sampleRun), url)).toEqual([
            'pr-artifact',
            'publish',
            url,
            '--name',
            ARTIFACT_NAME,
            '--body-file',
            '/runs/one/report.md',
            '--commit',
            'c'.repeat(40),
        ]);
    });
});
