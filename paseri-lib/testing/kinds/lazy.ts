import fc from 'fast-check';
import * as p from '../../src/index.ts';
import {
    eitherOf,
    faultyObject,
    listOf,
    nestedMessages,
    type ValidField,
    validFields,
    validList,
    validObject,
    withKey,
} from '../built.ts';
import { junk } from '../junk.ts';
import type { AnySchema, BuiltValue, InputStyle, KindModule, Nested, Spec } from '../kind.ts';
import { type Mode, mode, objectInput } from '../object-input.ts';
import { withMode } from '../object-schema.ts';
import { classNames } from '../value-classes.ts';

type LazySpec = { readonly kind: 'lazy'; readonly inner: Spec };
/** One to four nested lazy schemas. `maxDepth` counts each of them. */
type LazyChainSpec = { readonly kind: 'lazyChain'; readonly length: number; readonly inner: Spec };
/** A recursive object that has a value and an array of the same object. If `refined`, three children are too many. */
type TreeSpec = { readonly kind: 'tree'; readonly mode: Mode; readonly value: Spec; readonly refined: boolean };
/** A union with itself as its first member. A parse tries `inner` once for each level of `maxDepth`. */
type SelfUnionSpec = { readonly kind: 'selfUnion'; readonly inner: Spec };

const lazyKind: KindModule<LazySpec> = {
    specs: (children) => children.withObjects.map((inner) => ({ kind: 'lazy', inner })),
    children: ({ inner }) => [inner],
    build: ({ inner }, nested) => {
        const schema = nested.build(inner);
        return p.lazy(() => schema);
    },
    arbitraryInput: ({ inner }, nested) => nested.arbitraryInput(inner),
    acceptedClasses: ({ inner }, nested) => nested.acceptedClasses(inner),
    validInput: ({ inner }, nested) => nested.validInput(inner),
    faultyInput: ({ inner }, nested) => nested.faultyInput(inner),
    rejections: ({ inner }, name, nested) => nested.rejections(inner, name),
    verdicts: [],
};

const lazyChainKind: KindModule<LazyChainSpec> = {
    specs: (children) =>
        fc.record({
            kind: fc.constant('lazyChain'),
            length: fc.integer({ min: 1, max: 4 }),
            inner: children.withObjects,
        }),
    children: ({ inner }) => [inner],
    build: ({ length, inner }, nested) => {
        let schema = nested.build(inner);
        for (let link = 0; link < length; link++) {
            const target = schema;
            schema = p.lazy(() => target);
        }
        return schema;
    },
    arbitraryInput: ({ inner }, nested) => nested.arbitraryInput(inner),
    acceptedClasses: ({ inner }, nested) => nested.acceptedClasses(inner),
    validInput: ({ inner }, nested) => nested.validInput(inner),
    faultyInput: ({ inner }, nested) => nested.faultyInput(inner),
    rejections: ({ inner }, name, nested) => nested.rejections(inner, name),
    verdicts: [],
};

const selfUnionKind: KindModule<SelfUnionSpec> = {
    specs: (children) => children.flat.map((inner) => ({ kind: 'selfUnion', inner })),
    children: ({ inner }) => [inner],
    build: ({ inner }, nested) => {
        const member = nested.build(inner);
        const self: AnySchema = p.lazy(() => p.union(self, member));
        return self;
    },
    arbitraryInput: ({ inner }, nested) => nested.arbitraryInput(inner),
    // The number of issues depends on the lazy schemas around this one, so no input has a known fault.
    acceptedClasses: () => classNames,
    validInput: ({ inner }, nested) => nested.validInput(inner),
    verdicts: [],
};

function treeInput(spec: TreeSpec, nested: Nested, style: InputStyle, depth: number): fc.Arbitrary<unknown> {
    const children =
        depth === 0 ? fc.constant([]) : fc.array(treeInput(spec, nested, style, depth - 1), { maxLength: 2 });
    return fc.oneof(
        {
            weight: 4,
            arbitrary: objectInput(
                [
                    ['value', nested.arbitraryInput(spec.value)],
                    ['children', children],
                ],
                style,
            ),
        },
        { weight: 1, arbitrary: junk },
    );
}

function validTree(spec: TreeSpec, nested: Nested, depth: number): fc.Arbitrary<BuiltValue> | undefined {
    const value = validFields([['value', spec.value]], nested);
    const branches = validList(depth === 0 ? undefined : validTree(spec, nested, depth - 1), 'max');
    if (value === undefined || branches === undefined) {
        return undefined;
    }
    const children: ValidField = ['children', branches.map(listOf), undefined];
    return validObject([...value, children], spec.mode, nested);
}

const treeKind: KindModule<TreeSpec> = {
    specs: (children) => fc.record({ kind: fc.constant('tree'), mode, value: children.any, refined: fc.boolean() }),
    children: ({ value }) => [value],
    build: (spec, nested) => {
        const value = nested.build(spec.value);
        const tree: AnySchema = p.lazy(() => {
            const node = withMode(p.object({ value, children: p.array(tree) }), spec.mode);
            return spec.refined
                ? node.refine(({ children }) => Array.isArray(children) && children.length < 3, { code: 'vetoed' })
                : node;
        });
        return tree;
    },
    arbitraryInput: (spec, nested, style) => treeInput(spec, nested, style, 3),
    acceptedClasses: () => ['plainObject', 'nullPrototypeObject'],
    validInput: (spec, nested) => validTree(spec, nested, 2),
    faultyInput: (spec, nested) => {
        const childless: ValidField = ['children', fc.constant({ input: [], output: [] }), undefined];
        const atRoot = faultyObject([['value', spec.value]], [childless], spec.mode, nested);
        const parent = validFields([['value', spec.value]], nested);
        if (atRoot === undefined || parent === undefined) {
            return atRoot;
        }
        const inChild = fc.tuple(validObject(parent, spec.mode, nested), atRoot).map(([{ input }, fault]) => ({
            input: withKey(input, 'children', [fault.input]),
            messages: nestedMessages(fault, 'children', 0),
        }));
        const leaf = spec.refined ? validTree(spec, nested, 0) : undefined;
        const tooManyChildren =
            leaf === undefined
                ? undefined
                : fc
                      .tuple(validObject(parent, spec.mode, nested), fc.array(leaf, { minLength: 3, maxLength: 3 }))
                      .map(([{ input }, children]) => ({
                          input: withKey(input, 'children', listOf(children).input),
                          messages: [{ path: [], message: 'vetoed' }],
                      }));
        return eitherOf(atRoot, inChild, tooManyChildren);
    },
    verdicts: [],
};

export {
    type LazyChainSpec,
    type LazySpec,
    lazyChainKind,
    lazyKind,
    type SelfUnionSpec,
    selfUnionKind,
    type TreeSpec,
    treeKind,
};
