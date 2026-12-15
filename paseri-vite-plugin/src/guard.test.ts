import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { checkSchemaImportUsage } from './guard.ts';

// The guard runs on JS that Vite has already transformed, so these inputs are plain JS.
describe('checkSchemaImportUsage', () => {
    it('allows .safeParse and .parse on a schema import', () => {
        const code = `import { User } from './user.schema.ts';
            export const a = User.safeParse(x);
            export const b = User.parse(y);`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it("allows ['~standard'] access (the compiled stand-in is a Standard Schema)", () => {
        const code = `import { User } from './user.schema.ts';
            export const v = User['~standard'].validate(x);
            const { '~standard': s } = User;`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('throws on a derivation method like .optional()', () => {
        const code = `import { User } from './user.schema.ts'; export const o = User.optional();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('User.optional');
    });

    it('flags misuse of an extensionless .schema import', () => {
        // The build resolves and compiles `./user.schema` (no extension) just like `./user.schema.ts`, so the
        // guard must catch misuse of it too.
        const code = `import { User } from './user.schema'; export const o = User.optional();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('User.optional');
    });

    it('tracks aliased named imports', () => {
        const code = `import { User as U } from './user.schema.ts'; export const a = U.array();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('U.array');
    });

    it('does not false-positive on namespace-import member access', () => {
        const code = `import * as s from './user.schema.ts'; export const a = s.User.safeParse(x);`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('ignores bindings imported from non-schema files', () => {
        const code = `import { User } from './user.schema.ts';
            import { Helper } from './helper.ts';
            export const a = User.safeParse(x);
            export const b = Helper.whatever();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('throws on a string-literal computed derivation like User["optional"]', () => {
        const code = `import { User } from './user.schema.ts'; export const o = User['optional']();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('User.optional');
    });

    it('allows a string-literal computed safeParse like User["safeParse"]', () => {
        const code = `import { User } from './user.schema.ts'; export const a = User['safeParse'](x);`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('throws on a dynamic computed member access it cannot verify', () => {
        const code = `import { User } from './user.schema.ts';
            const key = cond ? 'optional' : 'array';
            export const o = User[key]();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('statically verified');
    });

    it('throws on destructuring a derivation method', () => {
        const code = `import { User } from './user.schema.ts'; const { optional } = User;`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('optional');
    });

    it('allows destructuring safeParse/parse', () => {
        const code = `import { User } from './user.schema.ts'; const { safeParse, parse } = User;`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('allows .is on a schema import', () => {
        const code = `import { User } from './user.schema.ts'; export const a = User.is(x);`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('allows a string-literal computed is like User["is"]', () => {
        const code = `import { User } from './user.schema.ts'; export const a = User['is'](x);`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('allows destructuring is', () => {
        const code = `import { User } from './user.schema.ts'; const { is } = User;`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).not.toThrow();
    });

    it('names the full surface in every error message', () => {
        const derivation = `import { User } from './user.schema.ts'; User.optional();`;
        const destructure = `import { User } from './user.schema.ts'; const { optional } = User;`;
        const dynamic = `import { User } from './user.schema.ts'; User[name]();`;
        for (const code of [derivation, destructure, dynamic]) {
            expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow("safeParse / .parse / .is / ['~standard']");
        }
    });

    it('throws on derivation via a namespace import', () => {
        const code = `import * as s from './user.schema.ts'; export const o = s.User.optional();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('s.User.optional');
    });

    it('throws on a derivation through a parenthesised schema reference', () => {
        const code = `import { User } from './user.schema.ts'; export const o = (User).optional();`;
        expect(() => checkSchemaImportUsage(code, 'app.js')).toThrow('User.optional');
    });

    it('skips a module that is not JavaScript', () => {
        const code = `.schema-viewer { color: red; }`;
        expect(() => checkSchemaImportUsage(code, 'viewer.css')).not.toThrow();
    });
});
