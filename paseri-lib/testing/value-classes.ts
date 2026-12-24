import fc from 'fast-check';

type TemporalClass =
    | 'plainDate'
    | 'plainTime'
    | 'duration'
    | 'instant'
    | 'zonedDateTime'
    | 'plainYearMonth'
    | 'plainMonthDay'
    | 'plainDateTime';

type ClassName =
    | TemporalClass
    | 'undefined'
    | 'null'
    | 'boolean'
    | 'NaN'
    | 'negativeZero'
    | 'positiveInfinity'
    | 'negativeInfinity'
    | 'safeInteger'
    | 'unsafeInteger'
    | 'fraction'
    | 'emptyString'
    | 'nonEmptyString'
    | 'bigint'
    | 'symbol'
    | 'function'
    | 'array'
    | 'plainObject'
    | 'nullPrototypeObject'
    | 'undefinedConstructorObject'
    | 'classInstance'
    | 'validDate'
    | 'invalidDate'
    | 'set'
    | 'map'
    | 'boxedPrimitive'
    | 'typedArray'
    | 'otherBuiltIn';

type ValueClass = { readonly matches: (value: unknown) => boolean; readonly sample: fc.Arbitrary<unknown> };
type Verdict = 'accept' | 'invalid_type' | 'invalid_value' | 'invalid_date';
/** How a schema treats each class. The type permits a missing class, so that a test can report it. */
type Verdicts = Partial<Record<ClassName, Verdict>>;

class Holder {
    foo = 'bar';
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);

function hasPrototype(value: unknown, prototype: object | null): value is object {
    return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === prototype;
}

function hasUndefinedConstructor(value: object): boolean {
    return Object.hasOwn(value, 'constructor') && (value as { constructor?: unknown }).constructor === undefined;
}

function isNumberWhere(test: (value: number) => boolean): (value: unknown) => boolean {
    return (value) => typeof value === 'number' && test(value);
}

function temporal(type: { readonly prototype: object }, value: unknown): ValueClass {
    return { matches: (candidate) => hasPrototype(candidate, type.prototype), sample: fc.constant(value) };
}

/** Classes of value that a schema can treat differently. Every value belongs to exactly one class. */
const valueClasses: Readonly<Record<ClassName, ValueClass>> = {
    undefined: { matches: (value) => value === undefined, sample: fc.constant(undefined) },
    null: { matches: (value) => value === null, sample: fc.constant(null) },
    boolean: { matches: (value) => typeof value === 'boolean', sample: fc.boolean() },
    NaN: { matches: Number.isNaN, sample: fc.constant(Number.NaN) },
    negativeZero: { matches: (value) => Object.is(value, -0), sample: fc.constant(-0) },
    positiveInfinity: {
        matches: (value) => value === Number.POSITIVE_INFINITY,
        sample: fc.constant(Number.POSITIVE_INFINITY),
    },
    negativeInfinity: {
        matches: (value) => value === Number.NEGATIVE_INFINITY,
        sample: fc.constant(Number.NEGATIVE_INFINITY),
    },
    safeInteger: {
        matches: isNumberWhere((value) => Number.isSafeInteger(value) && !Object.is(value, -0)),
        sample: fc.maxSafeInteger(),
    },
    unsafeInteger: {
        matches: isNumberWhere((value) => Number.isInteger(value) && !Number.isSafeInteger(value)),
        sample: fc.constantFrom(2 ** 53, -(2 ** 53), Number.MAX_VALUE),
    },
    fraction: {
        matches: isNumberWhere((value) => Number.isFinite(value) && !Number.isInteger(value)),
        sample: fc.double({ noNaN: true, noDefaultInfinity: true, noInteger: true }),
    },
    emptyString: { matches: (value) => value === '', sample: fc.constant('') },
    nonEmptyString: {
        matches: (value) => typeof value === 'string' && value !== '',
        sample: fc.string({ minLength: 1, unit: 'binary' }),
    },
    bigint: { matches: (value) => typeof value === 'bigint', sample: fc.bigInt() },
    symbol: { matches: (value) => typeof value === 'symbol', sample: fc.constantFrom(Symbol.iterator, Symbol('foo')) },
    function: { matches: (value) => typeof value === 'function', sample: fc.constantFrom(() => 1, Holder) },
    array: { matches: Array.isArray, sample: fc.array(fc.integer(), { maxLength: 3 }) },
    plainObject: {
        matches: (value) => hasPrototype(value, Object.prototype) && !hasUndefinedConstructor(value),
        sample: fc.dictionary(fc.constantFrom('foo', 'bar', '__proto__', 'toString'), fc.integer(), {
            noNullPrototype: true,
        }),
    },
    nullPrototypeObject: {
        matches: (value) => hasPrototype(value, null),
        sample: fc.constantFrom(Object.create(null), Object.assign(Object.create(null), { foo: 1 })),
    },
    undefinedConstructorObject: {
        matches: (value) => hasPrototype(value, Object.prototype) && hasUndefinedConstructor(value),
        sample: fc.constant({ constructor: undefined }),
    },
    classInstance: {
        matches: (value) => hasPrototype(value, Holder.prototype),
        sample: fc.constant(new Holder()),
    },
    validDate: {
        matches: (value) => value instanceof Date && !Number.isNaN(value.getTime()),
        sample: fc.date({ noInvalidDate: true }),
    },
    invalidDate: {
        matches: (value) => value instanceof Date && Number.isNaN(value.getTime()),
        sample: fc.constant(new Date(Number.NaN)),
    },
    set: { matches: (value) => value instanceof Set, sample: fc.constantFrom(new Set(), new Set([1])) },
    map: { matches: (value) => value instanceof Map, sample: fc.constantFrom(new Map(), new Map([['foo', 1]])) },
    boxedPrimitive: {
        matches: (value) => value instanceof String || value instanceof Number || value instanceof Boolean,
        sample: fc.constantFrom(Object('foo'), Object(1), Object(true)),
    },
    typedArray: {
        matches: (value) =>
            typeof value === 'object' &&
            value !== null &&
            Object.prototype.isPrototypeOf.call(typedArrayPrototype, value),
        sample: fc.constant(new Uint8Array(2)),
    },
    otherBuiltIn: {
        matches: (value) =>
            value instanceof RegExp ||
            value instanceof Error ||
            value instanceof Promise ||
            value instanceof WeakMap ||
            value instanceof WeakSet,
        // Deep equality cannot compare the content of a promise or a weak collection, so no sample has one.
        sample: fc.constantFrom(/foo/, new Error('foo')),
    },
    plainDate: temporal(Temporal.PlainDate, Temporal.PlainDate.from('2020-01-01')),
    plainTime: temporal(Temporal.PlainTime, Temporal.PlainTime.from('10:00')),
    duration: temporal(Temporal.Duration, Temporal.Duration.from('PT1H')),
    instant: temporal(Temporal.Instant, Temporal.Instant.from('2020-01-01T00:00:00Z')),
    zonedDateTime: temporal(Temporal.ZonedDateTime, Temporal.ZonedDateTime.from('2020-01-01T00:00:00+00:00[UTC]')),
    plainYearMonth: temporal(Temporal.PlainYearMonth, Temporal.PlainYearMonth.from('2020-01')),
    plainMonthDay: temporal(Temporal.PlainMonthDay, Temporal.PlainMonthDay.from('01-01')),
    plainDateTime: temporal(Temporal.PlainDateTime, Temporal.PlainDateTime.from('2020-01-01T10:00')),
};

const classNames = Object.keys(valueClasses) as ClassName[];

function classify(value: unknown): ClassName {
    const names = classNames.filter((name) => valueClasses[name].matches(value));
    if (names.length !== 1) {
        throw new Error(`${Deno.inspect(value)} belongs to ${names.length} value classes: [${names.join(', ')}]`);
    }
    return names[0];
}

// These lists are explicit. A new class is thus in no group, and every kind needs a decision for it.
const numbers: readonly ClassName[] = [
    'NaN',
    'negativeZero',
    'positiveInfinity',
    'negativeInfinity',
    'safeInteger',
    'unsafeInteger',
    'fraction',
];
const validNumbers: readonly ClassName[] = numbers.filter((name) => name !== 'NaN');
const strings: readonly ClassName[] = ['emptyString', 'nonEmptyString'];
const otherPrimitives: readonly ClassName[] = ['undefined', 'null', 'boolean', 'bigint', 'symbol'];
const objects: readonly ClassName[] = [
    'plainObject',
    'nullPrototypeObject',
    'undefinedConstructorObject',
    'classInstance',
];
const builtIns: readonly ClassName[] = [
    'function',
    'array',
    'set',
    'map',
    'validDate',
    'invalidDate',
    'boxedPrimitive',
    'typedArray',
    'otherBuiltIn',
];
const temporals: readonly ClassName[] = [
    'plainDate',
    'plainTime',
    'duration',
    'instant',
    'zonedDateTime',
    'plainYearMonth',
    'plainMonthDay',
    'plainDateTime',
];

function acceptsOnly(accepted: readonly ClassName[], rejection: Verdict = 'invalid_type'): Verdicts {
    const grouped = [...numbers, ...strings, ...otherPrimitives, ...objects, ...builtIns, ...temporals];
    return Object.fromEntries(
        grouped.map((name): [ClassName, Verdict] => [name, accepted.includes(name) ? 'accept' : rejection]),
    );
}

function sampleOf(names: readonly ClassName[]): fc.Arbitrary<unknown> {
    return fc.oneof(...names.map((name) => valueClasses[name].sample));
}

export {
    acceptsOnly,
    builtIns,
    type ClassName,
    classify,
    classNames,
    numbers,
    objects,
    otherPrimitives,
    sampleOf,
    strings,
    type TemporalClass,
    temporals,
    type Verdicts,
    validNumbers,
    valueClasses,
};
