import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults, unchanged } from '../built.ts';
import type { AnySchema, Fault, KindModule } from '../kind.ts';
import { acceptsOnly, strings } from '../value-classes.ts';

type CheckName =
    | 'none'
    | 'pattern'
    | 'globalPattern'
    | 'stickyPattern'
    | 'url'
    | 'email'
    | 'emoji'
    | 'uuid'
    | 'nanoid'
    | 'date'
    | 'time'
    | 'timeWithPrecision'
    | 'datetime'
    | 'datetimeWithOffset'
    | 'timeWithOffset'
    | 'timeWithZone'
    | 'localDatetime'
    | 'ipv6'
    | 'cidrv6'
    | 'ip'
    | 'ipv4'
    | 'cidr'
    | 'cidrv4';
const needleChecks = ['includes', 'startsWith', 'endsWith'] as const;
type NeedleCheck = (typeof needleChecks)[number];
type StringSpec =
    | { readonly kind: 'string'; readonly check: CheckName }
    | { readonly kind: 'string'; readonly check: NeedleCheck; readonly needle: string }
    | { readonly kind: 'string'; readonly check: 'length'; readonly length: number }
    | { readonly kind: 'string'; readonly check: 'minMax'; readonly min: number; readonly max: number };

type StringCheck = {
    readonly schema: AnySchema;
    readonly valid: fc.Arbitrary<string>;
    readonly faulty?: fc.Arbitrary<Fault>;
};

function format(schema: AnySchema, valid: readonly string[], invalid: readonly string[], code: string): StringCheck {
    return { schema, valid: fc.constantFrom(...valid), faulty: faults(fc.constantFrom('', ...invalid), code) };
}

const checks: Record<CheckName, StringCheck> = {
    none: { schema: p.string(), valid: fc.string({ unit: 'binary' }) },
    pattern: {
        schema: p.string().regex(/^[ab]+$/),
        valid: fc.string({ unit: fc.constantFrom('a', 'b'), minLength: 1 }),
        faulty: faults(fc.constantFrom('', 'c', 'abc', ' a'), 'does_not_match_regex'),
    },
    globalPattern: {
        schema: p.string().regex(/a/g),
        valid: fc.constantFrom('a', 'ba', 'aa'),
        faulty: faults(fc.constantFrom('', 'b'), 'does_not_match_regex'),
    },
    stickyPattern: {
        schema: p.string().regex(/a/y),
        valid: fc.constantFrom('a', 'ab', 'aa'),
        faulty: faults(fc.constantFrom('', 'b', 'ba'), 'does_not_match_regex'),
    },
    url: {
        schema: p.string().url(),
        valid: fc.oneof(fc.webUrl(), fc.constantFrom('http://例え.jp', 'http://[::1]/', 'https://user:pw@example.com')),
        faulty: faults(fc.constantFrom('', 'a', 'http://[::1'), 'invalid_url'),
    },
    email: format(p.string().email(), ['a@example.com', 'b.c@example.org'], ['a', '@example.com'], 'invalid_email'),
    emoji: format(p.string().emoji(), ['🎉', '👍'], ['a', '🎉a'], 'invalid_emoji'),
    uuid: format(
        p.string().uuid(),
        ['123e4567-e89b-42d3-a456-426614174000', 'F47AC10B-58CC-4372-A567-0E02B2C3D479'],
        ['123e4567', '123e4567-e89b-42d3-a456-42661417400g'],
        'invalid_uuid',
    ),
    nanoid: format(
        p.string().nanoid(),
        ['V1StGXR8_Z5jdHi6B-myT', '012345678901234567890'],
        ['V1StGXR8', 'V1StGXR8_Z5jdHi6B-my!'],
        'invalid_nanoid',
    ),
    date: format(p.string().date(), ['2020-02-29', '2021-12-31'], ['2021-02-29', '2020-1-1'], 'invalid_date_string'),
    time: format(p.string().time(), ['01:02:03', '01:02:03.4Z'], ['01:02:03+02:30', '24:00:00'], 'invalid_time_string'),
    timeWithPrecision: format(
        p.string().time({ precision: 3 }),
        ['01:02:03.123', '23:59:59.000Z'],
        ['01:02:03.1234', '01:02:03'],
        'invalid_time_string',
    ),
    datetime: format(
        p.string().datetime(),
        ['2020-01-02T01:02:03Z', '2020-01-02T01:02:03.123Z'],
        ['2020-01-02T01:02:03', '2020-01-02'],
        'invalid_date_time_string',
    ),
    datetimeWithOffset: format(
        p.string().datetime({ offset: true }),
        ['2020-01-02T01:02:03.123+02:30', '2020-01-02T01:02:03Z'],
        ['2020-01-02T01:02:03.123', '2020-01-02'],
        'invalid_date_time_string',
    ),
    timeWithOffset: format(
        p.string().time({ offset: true }),
        ['01:02:03', '01:02:03Z', '01:02:03+02:30'],
        ['24:00:00', '01:02'],
        'invalid_time_string',
    ),
    timeWithZone: format(p.string().time({ local: false }), ['01:02:03Z'], ['01:02:03'], 'invalid_time_string'),
    localDatetime: format(
        p.string().datetime({ local: true }),
        ['2020-01-02T01:02:03.123Z', '2020-01-02T01:02:03.123'],
        ['2020-01-02T24:00:00', '2020-01-02'],
        'invalid_date_time_string',
    ),
    ipv6: format(p.string().ip({ version: 6 }), ['::1', '2001:db8::1'], ['127.0.0.1', ':::1'], 'invalid_ip_address'),
    cidrv6: format(
        p.string().cidr({ version: 6 }),
        ['::1/128', '2001:db8::/32'],
        ['127.0.0.0/8', '::1/129'],
        'invalid_ip_address_range',
    ),
    ip: format(p.string().ip(), ['127.0.0.1', '::1'], ['256.0.0.1', '127.0.0.0/8'], 'invalid_ip_address'),
    ipv4: format(p.string().ip({ version: 4 }), ['127.0.0.1', '10.0.0.1'], ['::1', '10.0.0'], 'invalid_ip_address'),
    cidr: format(
        p.string().cidr(),
        ['127.0.0.0/8', '::1/128'],
        ['127.0.0.1', '127.0.0.0/33'],
        'invalid_ip_address_range',
    ),
    cidrv4: format(
        p.string().cidr({ version: 4 }),
        ['127.0.0.0/8', '10.0.0.0/16'],
        ['::1/128', '10.0.0.0'],
        'invalid_ip_address_range',
    ),
};

/** A part of the needle shows whether the full needle is compared. */
function withoutNeedle(needle: string, accepts: (value: string) => boolean): fc.Arbitrary<string> {
    return fc
        .oneof(fc.constantFrom(needle.slice(1), needle.slice(0, -1)), fc.string())
        .filter((value) => !accepts(value));
}

function lengthFaults(min: number, max: number): fc.Arbitrary<Fault> {
    const tooLong = faults(fc.string({ minLength: max + 1, maxLength: max + 5 }), 'too_long');
    return min === 0 ? tooLong : fc.oneof(faults(fc.string({ maxLength: min - 1 }), 'too_short'), tooLong);
}

function checkOf(spec: StringSpec): StringCheck {
    switch (spec.check) {
        case 'includes': {
            const { needle } = spec;
            return {
                schema: p.string().includes(needle),
                valid: fc.tuple(fc.string(), fc.string()).map(([before, after]) => `${before}${needle}${after}`),
                faulty: faults(
                    withoutNeedle(needle, (value) => value.includes(needle)),
                    'does_not_include',
                ),
            };
        }
        case 'startsWith': {
            const { needle } = spec;
            return {
                schema: p.string().startsWith(needle),
                valid: fc.string().map((rest) => `${needle}${rest}`),
                faulty: faults(
                    withoutNeedle(needle, (value) => value.startsWith(needle)),
                    'does_not_start_with',
                ),
            };
        }
        case 'endsWith': {
            const { needle } = spec;
            return {
                schema: p.string().endsWith(needle),
                valid: fc.string().map((rest) => `${rest}${needle}`),
                faulty: faults(
                    withoutNeedle(needle, (value) => value.endsWith(needle)),
                    'does_not_end_with',
                ),
            };
        }
        case 'length':
            return {
                schema: p.string().length(spec.length),
                valid: fc.string({ minLength: spec.length, maxLength: spec.length }),
                faulty: lengthFaults(spec.length, spec.length),
            };
        case 'minMax':
            return {
                schema: p.string().min(spec.min).max(spec.max),
                valid: fc.string({ minLength: spec.min, maxLength: spec.max }),
                faulty: lengthFaults(spec.min, spec.max),
            };
        default:
            return checks[spec.check];
    }
}

const kind = fc.constant('string' as const);
const sizes = fc.nat({ max: 15 });
const checkNames = Object.keys(checks) as CheckName[];

const stringKind: KindModule<StringSpec> = {
    specs: () =>
        fc.oneof(
            {
                weight: checkNames.length,
                arbitrary: fc.record({ kind, check: fc.constantFrom(...checkNames) }),
            },
            {
                weight: 3,
                arbitrary: fc.record({
                    kind,
                    check: fc.constantFrom(...needleChecks),
                    needle: fc.string({ unit: 'binary', minLength: 1, maxLength: 5 }),
                }),
            },
            { weight: 1, arbitrary: fc.record({ kind, check: fc.constant('length' as const), length: sizes }) },
            {
                weight: 1,
                arbitrary: fc.tuple(sizes, sizes).map(([min, more]) => ({
                    kind: 'string' as const,
                    check: 'minMax' as const,
                    min,
                    max: min + more,
                })),
            },
        ),
    children: () => [],
    build: (spec) => checkOf(spec).schema,
    arbitraryInput: (spec) =>
        fc.oneof(
            { weight: 3, arbitrary: fc.constantFrom('', 'a', 'abcd', 'b', 'https://example.com', 'http://[::1') },
            { weight: 1, arbitrary: checkOf(spec).valid },
        ),
    acceptedClasses: () => strings,
    validInput: (spec) => unchanged(checkOf(spec).valid),
    faultyInput: (spec) => checkOf(spec).faulty,
    verdicts: [{ spec: { kind: 'string', check: 'none' }, verdicts: acceptsOnly(strings) }],
};

export { type StringSpec, stringKind };
