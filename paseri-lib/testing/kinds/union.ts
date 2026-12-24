import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { eitherOf, faults, faultyObject, onlyWhere, unchanged, validFields, validObject } from '../built.ts';
import type { AnySchema, BuiltValue, ChildSpecs, Fault, KindModule, Members, Nested, Spec } from '../kind.ts';
import { noChildren } from '../no-children.ts';
import { type Field, fieldInputs, fieldNames, fieldsOf, type Mode, mode, objectInput } from '../object-input.ts';
import { objectSchema } from '../object-schema.ts';
import { type LiteralSpec, literalKind, nearMisses } from './literal.ts';
import { hasAllowedKeys, refinedByKeys, vetoed } from './refine.ts';

type Tag = string | number | boolean;
type TaggedMember = {
    readonly tag: Tag;
    readonly mode: Mode;
    readonly fields: readonly Field[];
    readonly refined?: boolean;
};
type UnionSpec = { readonly kind: 'union'; readonly members: readonly Spec[] };
type TaggedSpec = { readonly kind: 'tagged'; readonly members: readonly TaggedMember[] };

const wrappers = ['none', 'none', 'optional', 'nullable', 'refine', 'lazy'] as const;

// Each member adds a field to the previous member. An input for a later member thus has extra keys for an earlier one.
// A wrapped member includes its own key count, so it can come before a member that counts keys.
function wideningMembers(children: ChildSpecs): fc.Arbitrary<Spec[]> {
    return fc
        .tuple(
            fc.uniqueArray(fc.tuple(fc.constantFrom(...fieldNames), children.any), {
                minLength: 2,
                maxLength: 3,
                selector: ([name]) => name,
            }),
            fc.array(fc.tuple(fc.constantFrom<Mode>('strict', 'strip', 'passthrough'), fc.constantFrom(...wrappers)), {
                minLength: 2,
                maxLength: 3,
            }),
        )
        .map(([entries, members]) =>
            members.map(([memberMode, wrapper], index): Spec => {
                const member: Spec = { kind: 'object', mode: memberMode, fields: entries.slice(0, index + 1) };
                return wrapper === 'none' ? member : { kind: wrapper, inner: member };
            }),
        );
}

// A union field stays required if a member is optional. `unknown` is frequent, because no later member can match.
function wrappedMembers(children: ChildSpecs): fc.Arbitrary<Spec[]> {
    const inner = fc.oneof(fc.constant<Spec>({ kind: 'unknown' }), children.any);
    const member = fc
        .tuple(fc.constantFrom(...wrappers), inner)
        .map(([wrapper, spec]): Spec => (wrapper === 'none' ? spec : { kind: wrapper, inner: spec }));
    return fc.array(member, { minLength: 2, maxLength: 3 });
}

function objectFields(member: Spec): readonly Field[] | undefined {
    if (member.kind === 'refine') {
        return objectFields(member.inner);
    }
    return member.kind === 'object' ? member.fields : undefined;
}

/** Whether every member is an object and all members share a literal field. That field is the tag. */
function hasTag(members: readonly Spec[]): boolean {
    const literalFields = members.map((member) =>
        (objectFields(member) ?? []).filter(([, field]) => field.kind === 'literal').map(([name]) => name),
    );
    return literalFields[0].some((name) => literalFields.every((names) => names.includes(name)));
}

function literalValues(members: readonly Spec[]): readonly LiteralSpec['value'][] | undefined {
    const literals = members.filter((member) => member.kind === 'literal');
    return literals.length === members.length ? literals.map(({ value }) => value) : undefined;
}

const literalMembers: fc.Arbitrary<Spec[]> = fc.uniqueArray(literalKind.specs(noChildren), {
    minLength: 2,
    maxLength: 4,
    selector: ({ value }) => value,
    comparator: 'SameValueZero',
});

const unionKind: KindModule<UnionSpec> = {
    specs: (children) =>
        fc
            .oneof(
                { weight: 1, arbitrary: fc.array(children.withObjects, { minLength: 2, maxLength: 3 }) },
                { weight: 2, arbitrary: wideningMembers(children) },
                { weight: 1, arbitrary: wrappedMembers(children) },
                { weight: 1, arbitrary: literalMembers },
            )
            .map((members) => ({ kind: 'union', members })),
    children: ({ members }) => members,
    build: ({ members }, nested) => p.union(...(members.map((member) => nested.build(member)) as Members)),
    arbitraryInput: ({ members }, nested) => fc.oneof(...members.map((member) => nested.arbitraryInput(member))),
    acceptedClasses: ({ members }, nested) => members.flatMap((member) => nested.acceptedClasses(member)),
    // The union uses the first member that matches. The result is known only if no earlier member can accept the value.
    validInput: ({ members }, nested) => {
        const literals = literalValues(members);
        if (literals !== undefined) {
            return unchanged(fc.constantFrom(...literals));
        }
        return eitherOf(
            ...members.map((member, index) => {
                const earlier = members.slice(0, index).flatMap((other) => nested.acceptedClasses(other));
                const overlaps = nested.acceptedClasses(member).some((name) => earlier.includes(name));
                return overlaps ? undefined : nested.validInput(member);
            }),
        );
    },
    faultyInput: ({ members }) => {
        const literals = literalValues(members);
        const misses = literals?.flatMap(nearMisses).filter((value) => !literals.includes(value));
        return misses && faults(fc.constantFrom(...misses), 'invalid_enum_value');
    },
    // A tagged object union reports one type issue, and a union of literals is an enum. Other unions report the issues
    // of each member.
    rejections: ({ members }, name, nested) => {
        if (hasTag(members)) {
            return ['invalid_type'];
        }
        if (literalValues(members) !== undefined) {
            return ['invalid_enum_value'];
        }
        return members.flatMap((member) => nested.rejections(member, name));
    },
    verdicts: [],
};

function validMember(
    { tag, mode: memberMode, fields }: TaggedMember,
    nested: Nested,
): fc.Arbitrary<BuiltValue> | undefined {
    const valid = validFields(fields, nested);
    if (valid === undefined) {
        return undefined;
    }
    return validObject([['kind', unchanged(fc.constant(tag)), undefined], ...valid], memberMode, nested);
}

const taggedKind: KindModule<TaggedSpec> = {
    specs: (children) =>
        fc
            .uniqueArray(fc.constantFrom<Tag>('A', 'B', 0, 1, true, Number.NaN), {
                minLength: 2,
                maxLength: 3,
                comparator: 'SameValueZero',
            })
            .chain((tags) =>
                fc.tuple(
                    ...tags.map((tag) =>
                        fc.record({ tag: fc.constant(tag), mode, fields: fieldsOf(children), refined: fc.boolean() }),
                    ),
                ),
            )
            .map((members) => ({ kind: 'tagged', members })),
    children: ({ members }) => members.flatMap(({ fields }) => fields.map(([, field]) => field)),
    build: ({ members }, nested) =>
        p.union(
            ...(members.map(({ tag, mode: memberMode, fields, refined }): AnySchema => {
                const member = objectSchema([['kind', { kind: 'literal', value: tag }], ...fields], memberMode, nested);
                return refined ? refinedByKeys(member) : member;
            }) as Members),
        ),
    arbitraryInput: ({ members }, nested, style) => {
        const tags = fc.constantFrom<unknown>(...members.map(({ tag }) => tag), Number.NaN, 'a');
        return fc.oneof(
            ...members.map(({ fields }) => objectInput([['kind', tags], ...fieldInputs(fields, nested)], style)),
        );
    },
    acceptedClasses: () => ['plainObject', 'nullPrototypeObject'],
    validInput: ({ members }, nested) =>
        eitherOf(
            ...members.map((member) => {
                const valid = validMember(member, nested);
                return member.refined ? onlyWhere(valid, hasAllowedKeys) : valid;
            }),
        ),
    faultyInput: ({ members }, nested) =>
        eitherOf<Fault>(
            faults(
                fc.constantFrom('a', null, 2, undefined).map((kind) => ({ kind })),
                'invalid_discriminator_value',
            ),
            ...members.map((member) =>
                member.refined ? vetoed(validMember(member, nested), hasAllowedKeys) : undefined,
            ),
            ...members.map(({ tag, mode: memberMode, fields }) =>
                faultyObject(fields, [['kind', unchanged(fc.constant(tag)), undefined]], memberMode, nested),
            ),
        ),
    verdicts: [],
};

export { type TaggedSpec, taggedKind, type UnionSpec, unionKind };
