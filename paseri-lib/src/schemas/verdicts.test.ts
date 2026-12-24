import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import fc from 'fast-check';
import { propertyOptions, sameValue } from '../../testing/assertions.ts';
import { type AnySchema, buildSchema, type Spec, verdictRows } from '../../testing/index.ts';
import { classify, classNames, valueClasses } from '../../testing/value-classes.ts';

function schemaOf(spec: Spec): AnySchema {
    const schema = buildSchema(spec);
    if (schema === undefined) {
        throw new Error(`${Deno.inspect(spec)} can't be constructed`);
    }
    return schema;
}

function describeResult(schema: AnySchema, value: unknown): string {
    const result = schema.safeParse(value);
    return result.ok
        ? 'accept'
        : result
              .messages()
              .map(({ message }) => message)
              .join(', ');
}

it('puts every value in exactly one class', () => {
    const values = fc.oneof(
        fc.anything({
            withBigInt: true,
            withBoxedValues: true,
            withDate: true,
            withMap: true,
            withNullPrototype: true,
            withObjectString: true,
            withSet: true,
            withSparseArray: true,
            withTypedArray: true,
        }),
        ...classNames.map((name) => valueClasses[name].sample),
    );
    fc.assert(
        fc.property(values, (value) => {
            classify(value);
        }),
        propertyOptions(1000),
    );
    for (const name of classNames) {
        for (const value of fc.sample(valueClasses[name].sample, 20)) {
            expect(classify(value)).toBe(name);
        }
    }
});

it('has a verdict for every kind and class', () => {
    const unconfirmed: string[] = [];
    for (const { spec, verdicts } of verdictRows) {
        for (const name of classNames.filter((candidate) => verdicts[candidate] === undefined)) {
            const [value] = fc.sample(valueClasses[name].sample, 1);
            const example = Deno.inspect(value, { compact: true });
            const today = describeResult(schemaOf(spec), value);
            unconfirmed.push(`${Deno.inspect(spec)} / ${name}: today ${example} gives ${today}`);
        }
    }
    if (unconfirmed.length > 0) {
        throw new Error(`unconfirmed: decide each from the documented behaviour.\n${unconfirmed.join('\n')}`);
    }
});

it('follows the verdicts', () => {
    const cases = verdictRows.flatMap(({ spec, verdicts }) =>
        classNames.map((name) => ({ spec, schema: schemaOf(spec), name, verdict: verdicts[name] })),
    );
    for (const { spec, schema, name, verdict } of cases) {
        fc.assert(
            fc.property(valueClasses[name].sample, (value) => {
                const label = `${Deno.inspect(spec)} / ${name}`;
                const result = schema.safeParse(value);
                expect(schema.is(value), label).toBe(verdict === 'accept');
                if (verdict === 'accept') {
                    expect(result.ok && sameValue(result.value, value), label).toBe(true);
                } else {
                    expect(result.ok ? 'accept' : result.messages(), label).toEqual([{ path: [], message: verdict }]);
                }
            }),
            propertyOptions(10),
        );
    }
});
