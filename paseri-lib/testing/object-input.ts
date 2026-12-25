import fc from 'fast-check';
import type { ChildSpecs, InputStyle, Nested, Spec } from './kind.ts';

type Mode = 'strict' | 'strip' | 'passthrough';
type Field = readonly [string, Spec];
type Presence = 'visible' | 'hidden' | 'inherited' | 'inheritedHidden' | 'absent' | 'undefined';

const mode: fc.Arbitrary<Mode> = fc.constantFrom('strict', 'strip', 'passthrough');

const fieldNames = ['a', 'b', 'c', '__proto__'] as const;

/** One to three fields. Optional and default fields are frequent, because most object code paths depend on them. */
function fieldsOf(children: ChildSpecs): fc.Arbitrary<Field[]> {
    const field = fc.oneof(
        { weight: 6, arbitrary: children.any },
        { weight: 2, arbitrary: children.any.map((inner): Spec => ({ kind: 'optional', inner })) },
        { weight: 1, arbitrary: fc.constant<Spec>({ kind: 'default' }) },
    );
    return fc.uniqueArray(fc.tuple(fc.constantFrom(...fieldNames), field), {
        minLength: 1,
        maxLength: 3,
        selector: ([name]) => name,
    });
}

const presences: Record<InputStyle, fc.Arbitrary<Presence>> = {
    ordinary: fc.constantFrom('visible', 'visible', 'visible', 'visible', 'absent', 'undefined'),
    exotic: fc.constantFrom(
        'visible',
        'visible',
        'visible',
        'visible',
        'visible',
        'visible',
        'hidden',
        'inherited',
        'inheritedHidden',
        'absent',
        'undefined',
    ),
};

const unknownKeyPool = ['a', 'b', 'c', 'kind', 'x', 'toString', '__proto__'];

function defineValue(target: object, key: string, value: unknown, enumerable: boolean): void {
    Object.defineProperty(target, key, { value, enumerable, writable: true, configurable: true });
}

type DrawnObject = {
    readonly presences: readonly Presence[];
    readonly values: readonly unknown[];
    readonly unknownKeys: readonly string[];
    readonly inheritedUnknownKeys: readonly string[];
    readonly hiddenUnknownKey: boolean;
};

// Inherited fields are on a prototype with `Object` as its own `constructor`, so the object is still plain.
function buildObject(names: readonly string[], drawn: DrawnObject): object {
    const inherited =
        drawn.inheritedUnknownKeys.length > 0 ||
        drawn.presences.some((entry) => entry === 'inherited' || entry === 'inheritedHidden');
    const prototype: object = {};
    defineValue(prototype, 'constructor', Object, false);
    const target: object = inherited ? Object.create(prototype) : {};
    names.forEach((name, index) => {
        const value = drawn.values[index];
        switch (drawn.presences[index]) {
            case 'visible':
                defineValue(target, name, value, true);
                break;
            case 'undefined':
                defineValue(target, name, undefined, true);
                break;
            case 'hidden':
                defineValue(target, name, value, false);
                break;
            case 'inherited':
                defineValue(prototype, name, value, true);
                break;
            case 'inheritedHidden':
                defineValue(prototype, name, value, false);
                break;
            case 'absent':
                break;
        }
    });
    for (const key of drawn.unknownKeys) {
        defineValue(target, key, 1, true);
    }
    for (const key of drawn.inheritedUnknownKeys) {
        defineValue(prototype, key, 1, true);
    }
    if (drawn.hiddenUnknownKey) {
        defineValue(target, 'hiddenUnknown', 1, false);
    }
    return target;
}

function objectInput(
    entries: readonly (readonly [string, fc.Arbitrary<unknown>])[],
    style: InputStyle,
): fc.Arbitrary<unknown> {
    const names = entries.map(([name]) => name);
    const someUnknownKeys = fc.oneof(
        { weight: 3, arbitrary: fc.constant([]) },
        { weight: 1, arbitrary: fc.subarray(unknownKeyPool.filter((key) => !names.includes(key))) },
    );
    return fc
        .record({
            presences: fc.tuple(...entries.map(() => presences[style])),
            values: fc.tuple(...entries.map(([, value]) => value)),
            unknownKeys: someUnknownKeys,
            inheritedUnknownKeys: style === 'exotic' ? someUnknownKeys : fc.constant([]),
            hiddenUnknownKey: style === 'exotic' ? fc.boolean() : fc.constant(false),
        })
        .map((drawn) => buildObject(names, drawn));
}

function fieldInputs(fields: readonly Field[], nested: Nested): (readonly [string, fc.Arbitrary<unknown>])[] {
    return fields.map(([name, spec]) => [name, nested.arbitraryInput(spec)]);
}

export { defineValue, type Field, fieldInputs, fieldNames, fieldsOf, type Mode, mode, objectInput };
