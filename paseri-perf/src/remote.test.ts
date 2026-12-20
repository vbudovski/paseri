import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { repositoryWebUrl } from './remote.ts';

describe('repositoryWebUrl', () => {
    it('turns an ssh remote into a web address', () => {
        expect(repositoryWebUrl('git@github.com:vbudovski/paseri.git')).toBe('https://github.com/vbudovski/paseri');
    });

    it('drops .git and a trailing slash from an https remote', () => {
        expect(repositoryWebUrl('https://github.com/vbudovski/paseri.git')).toBe('https://github.com/vbudovski/paseri');
        expect(repositoryWebUrl('https://github.com/vbudovski/paseri/')).toBe('https://github.com/vbudovski/paseri');
    });

    for (const userinfo of ['alice:s3cr3t@', 'x-access-token:s3cr3t@', 's3cr3t@']) {
        it(`drops the credentials from https://${userinfo.replace('s3cr3t', '<secret>')}…`, () => {
            const url = repositoryWebUrl(`https://${userinfo}github.com/owner/repo.git`);

            expect(url).toBe('https://github.com/owner/repo');
            expect(url).not.toContain('alice');
            expect(url).not.toContain('s3cr3t');
        });
    }

    it('turns an ssh:// remote into a web address, with or without a port', () => {
        expect(repositoryWebUrl('ssh://git@github.com/owner/repo.git')).toBe('https://github.com/owner/repo');
        expect(repositoryWebUrl('ssh://git@github.com:22/owner/repo.git')).toBe('https://github.com/owner/repo');
    });

    it('turns an scp-like remote with any user into a web address, without the user', () => {
        const url = repositoryWebUrl('alice@github.com:owner/repo.git');

        expect(url).toBe('https://github.com/owner/repo');
        expect(url).not.toContain('alice');
    });

    it('turns a git:// remote into a web address, with or without a port', () => {
        expect(repositoryWebUrl('git://github.com/owner/repo.git')).toBe('https://github.com/owner/repo');
        expect(repositoryWebUrl('git://github.com:9418/owner/repo.git')).toBe('https://github.com/owner/repo');
    });

    it('refuses an ssh host alias, which only the ssh config can resolve', () => {
        expect(() => repositoryWebUrl('github-work:owner/repo.git')).toThrow(
            'The origin remote is not an https://, http://, ssh://, git:// or <user>@<host>:<path> address, ' +
                'so the report cannot link to the repository. ' +
                'A bare SSH host alias (<alias>:<path>) stops the run: use the host name.',
        );
    });

    it('refuses a remote it cannot turn into a web address, without repeating it', () => {
        expect(() => repositoryWebUrl('ftp://alice:s3cr3t@example.com/repo.git')).toThrow();
        expect(() => repositoryWebUrl('/srv/git/repo.git')).toThrow();
        try {
            repositoryWebUrl('ftp://alice:s3cr3t@example.com/repo.git');
        } catch (error) {
            expect(String(error)).not.toContain('s3cr3t');
        }
    });
});
