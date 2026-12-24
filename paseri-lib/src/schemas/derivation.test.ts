import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import fc from 'fast-check';
import { expectOutcome, printed, propertyOptions } from '../../testing/assertions.ts';
import { type AnySchema, buildObject, builtCaseFor, inputFor, objectSpec, type Spec } from '../../testing/index.ts';
import type { ObjectSpec } from '../../testing/kinds/object.ts';
import type { Field } from '../../testing/object-input.ts';
import type { ObjectSchema } from '../../testing/object-schema.ts';

/** A way to derive one object from another, and the same object written in full. */
type Derivation = {
    readonly source: ObjectSpec;
    derive(schema: ObjectSchema): ObjectSchema;
    readonly writtenOut: ObjectSpec;
};

/** Whether the input can omit the key, because a layer of the field is optional or has a default. */
function mayBeLeftOut(field: Spec): boolean {
    if (field.kind === 'nullable' || field.kind === 'refine') {
        return mayBeLeftOut(field.inner);
    }
    return field.kind === 'optional' || field.kind === 'default';
}

function withoutOptional(field: Spec): Spec {
    switch (field.kind) {
        case 'optional':
            return withoutOptional(field.inner);
        case 'nullable':
        case 'refine':
            return { ...field, inner: withoutOptional(field.inner) };
        default:
            return field;
    }
}

function namesOf({ fields }: ObjectSpec): string[] {
    return fields.map(([name]) => name);
}

function changeFields(source: ObjectSpec, names: readonly string[], change: (field: Spec) => Spec): ObjectSpec {
    // Without field names, the method changes all fields.
    const isChosen = (name: string) => names.length === 0 || names.includes(name);
    const fields = source.fields.map(([name, field]): Field => [name, isChosen(name) ? change(field) : field]);
    return { ...source, fields };
}

const pick: fc.Arbitrary<Derivation> = objectSpec.chain((source) =>
    fc.shuffledSubarray(namesOf(source), { minLength: 1 }).map((names) => ({
        source,
        derive: (schema) => schema.pick(...(names as [string, ...string[]])),
        writtenOut: { ...source, fields: source.fields.filter(([name]) => names.includes(name)) },
    })),
);

const omit: fc.Arbitrary<Derivation> = objectSpec
    .filter(({ fields }) => fields.length > 1)
    .chain((source) =>
        fc.shuffledSubarray(namesOf(source), { minLength: 1, maxLength: source.fields.length - 1 }).map((names) => ({
            source,
            // The type requires that one key remains. It cannot know this from random names.
            derive: (schema) => schema.omit(...(names as never)),
            writtenOut: { ...source, fields: source.fields.filter(([name]) => !names.includes(name)) },
        })),
    );

const partial: fc.Arbitrary<Derivation> = objectSpec.chain((source) =>
    fc.shuffledSubarray(namesOf(source)).map((names) => ({
        source,
        derive: (schema) => schema.partial(...names) as ObjectSchema,
        writtenOut: changeFields(source, names, (field) =>
            mayBeLeftOut(field) ? field : { kind: 'optional', inner: field },
        ),
    })),
);

const required: fc.Arbitrary<Derivation> = objectSpec.chain((source) =>
    fc.shuffledSubarray(namesOf(source)).map((names) => ({
        source,
        derive: (schema) => schema.required(...names) as ObjectSchema,
        writtenOut: changeFields(source, names, withoutOptional),
    })),
);

const merge: fc.Arbitrary<Derivation> = fc.tuple(objectSpec, objectSpec).map(([source, other]) => {
    const kept = source.fields.filter(([name]) => !namesOf(other).includes(name));
    return {
        source,
        derive: (schema) => schema.merge(buildObject(other)) as ObjectSchema,
        writtenOut: { ...other, fields: [...kept, ...other.fields] },
    };
});

const derivations: Record<string, fc.Arbitrary<Derivation>> = { pick, omit, partial, required, merge };

/**
 * Each of the two checks misses a difference. Two symbols with the same name print the same text. `toStrictEqual`
 * treats `0` and `-0` as equal. `isDeepStrictEqual` is not an option, because it reports some equal sets as different.
 */
function expectSameOutcome(left: AnySchema, right: AnySchema, input: unknown): void {
    const [leftResult, rightResult] = [left.safeParse(input), right.safeParse(input)];
    expect(leftResult.ok).toBe(rightResult.ok);
    if (leftResult.ok && rightResult.ok) {
        expect(printed(leftResult.value)).toBe(printed(rightResult.value));
        expect(leftResult.value).toStrictEqual(rightResult.value);
    }
    if (!leftResult.ok && !rightResult.ok) {
        expect(leftResult.messages().map(printed).sort()).toEqual(rightResult.messages().map(printed).sort());
    }
}

for (const [name, derivation] of Object.entries(derivations)) {
    it(`${name} gives the same schema as writing the fields out`, () => {
        const drawn = derivation.chain((derived) =>
            fc.record({
                derived: fc.constant(derived),
                built: builtCaseFor(derived.writtenOut),
                input: inputFor(derived.writtenOut, 'ordinary'),
            }),
        );
        fc.assert(
            fc.property(drawn, ({ derived: { source, derive, writtenOut }, built, input }) => {
                const schema = derive(buildObject(source));
                expectOutcome(schema, built.input, built.expected);
                expectOutcome(
                    schema.refine(() => true, { code: 'never_reported' }),
                    built.input,
                    built.expected,
                );
                expectSameOutcome(schema, buildObject(writtenOut), input);
            }),
            propertyOptions(300),
        );
    });
}

it('leaves the original schema unchanged', () => {
    const drawn = fc
        .oneof(...Object.values(derivations))
        .chain((derived) => fc.record({ derived: fc.constant(derived), built: builtCaseFor(derived.source) }));
    fc.assert(
        fc.property(drawn, ({ derived: { source, derive }, built }) => {
            const schema = buildObject(source);
            derive(schema);
            expectOutcome(schema, built.input, built.expected);
        }),
        propertyOptions(300),
    );
});
