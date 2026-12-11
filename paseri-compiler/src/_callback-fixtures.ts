// Test fixture: callbacks and a schema that resolver.test.ts uses. That file declares its own `isLong` and `isValid`,
// so compiling one of these against its names instead of this file's is caught.
import * as p from '@paseri/paseri';
// Loaded before `minimumLength` is built, so its refine call site is captured.
import '@paseri/paseri/introspect';

function isLong(value: string): boolean {
    return value.length > 3;
}

const hasLength = (value: string): boolean => isLong(value);
const aliasedLength = (value: string): boolean => isLong(value);
const namespacedLength = (value: string): boolean => isLong(value);
const shadowedLength = (value: string): boolean => isLong(value);
const shadowedMember = (value: string): boolean => isLong(value);

function isWide(value: string): boolean {
    return isLong(value);
}

// Carries the labels @paseri/vite-plugin and @paseri/compiler/register attach, naming this file as the one defining it.
const recordedLength = (value: string): boolean => isLong(value);
Object.defineProperties(recordedLength, {
    [Symbol.for('paseri.callbackSource')]: { value: '(value) => isLong(value)' },
    [Symbol.for('paseri.callbackFile')]: { value: import.meta.url },
});

// resolver.test.ts declares copies of these whose `lowered`, `uppered` and `trimmed` differ.
function lowered(value: string): string {
    return value.toLowerCase();
}
const isLower = (value: string): boolean => lowered(value) === value;
function uppered(value: string): string {
    return value.toUpperCase();
}
const isUpperCase = (value: string): boolean => uppered(value) === value;
function trimmed(value: string): string {
    return value.trim();
}
const isPadded = (value: string): boolean => trimmed(value) !== value;

// Makes a callback that uses this file's `WIDTH`; resolver.test.ts declares a different one.
const WIDTH = 100;
function narrowerThanWidth(): (value: string) => boolean {
    return (value) => value.length < WIDTH;
}

const MINIMUM = 3;
function isValid(value: string): boolean {
    return value.length >= MINIMUM;
}
const minimumLength: p.Schema<string> = p.string().refine(isValid, { code: 'short' });

// Each callback uses a `LIMIT` that the function building the schemas declares again.
const LIMIT = 10;
function isBelowLimit(value: number): boolean {
    return value < LIMIT;
}
function limitedSchemas(): {
    inline: p.Schema<number>;
    labelled: p.Schema<number>;
    named: p.Schema<number>;
    topLevel: p.Schema<number>;
} {
    const LIMIT = 5;
    function isSmall(value: number): boolean {
        return value < LIMIT;
    }
    // Carries the labels the recorder gives an inline callback.
    const isSmallLabelled = (value: number): boolean => value < LIMIT;
    Object.defineProperties(isSmallLabelled, {
        [Symbol.for('paseri.callbackSource')]: { value: '(value) => value < LIMIT' },
        [Symbol.for('paseri.callbackFile')]: { value: import.meta.url },
    });
    return {
        inline: p.number().refine((value) => value < LIMIT, { code: 'big' }),
        labelled: p.number().refine(isSmallLabelled, { code: 'big' }),
        named: p.number().refine(isSmall, { code: 'big' }),
        topLevel: p.number().refine(isBelowLimit, { code: 'big' }),
    };
}
const limited: ReturnType<typeof limitedSchemas> = limitedSchemas();

export {
    aliasedLength,
    hasLength,
    isLower,
    isPadded,
    isUpperCase,
    isWide as default,
    limited,
    minimumLength,
    namespacedLength,
    narrowerThanWidth,
    recordedLength,
    shadowedLength,
    shadowedMember,
};
