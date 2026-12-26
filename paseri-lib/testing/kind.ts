import type fc from 'fast-check';
import type * as p from '../src/index.ts';
import type { Message } from './assertions.ts';
import type { ArraySpec } from './kinds/array.ts';
import type { BigintSpec } from './kinds/bigint.ts';
import type { BooleanSpec } from './kinds/boolean.ts';
import type { ChainSpec } from './kinds/chain.ts';
import type { DateSpec } from './kinds/date.ts';
import type { DefaultSpec } from './kinds/default.ts';
import type { EnumSpec } from './kinds/enum.ts';
import type { LazyChainSpec, LazySpec, SelfUnionSpec, TreeSpec } from './kinds/lazy.ts';
import type { LiteralSpec } from './kinds/literal.ts';
import type { MapSpec } from './kinds/map.ts';
import type { NeverSpec } from './kinds/never.ts';
import type { NullSpec } from './kinds/null.ts';
import type { NullableSpec } from './kinds/nullable.ts';
import type { NumberSpec } from './kinds/number.ts';
import type { ObjectSpec } from './kinds/object.ts';
import type { OptionalSpec } from './kinds/optional.ts';
import type { RecordSpec } from './kinds/record.ts';
import type { RefineSpec } from './kinds/refine.ts';
import type { SetSpec } from './kinds/set.ts';
import type { StringSpec } from './kinds/string.ts';
import type { SymbolSpec } from './kinds/symbol.ts';
import type { TemporalSpec } from './kinds/temporal.ts';
import type { TupleSpec } from './kinds/tuple.ts';
import type { UndefinedSpec } from './kinds/undefined.ts';
import type { TaggedSpec, UnionSpec } from './kinds/union.ts';
import type { UnknownSpec } from './kinds/unknown.ts';
import type { ClassName, Verdicts } from './value-classes.ts';

type AnySchema = p.Schema<unknown>;

/** The argument list for `p.tuple` and `p.union`. TypeScript cannot infer it from a mapped array. */
type Members = [AnySchema, AnySchema, ...AnySchema[]];

/** A schema described as data. You can print, shrink and write such a description by hand. */
type Spec =
    | ArraySpec
    | BigintSpec
    | BooleanSpec
    | ChainSpec
    | DateSpec
    | DefaultSpec
    | EnumSpec
    | LazyChainSpec
    | LazySpec
    | LiteralSpec
    | MapSpec
    | NeverSpec
    | NullSpec
    | NullableSpec
    | NumberSpec
    | ObjectSpec
    | OptionalSpec
    | RecordSpec
    | RefineSpec
    | SelfUnionSpec
    | SetSpec
    | StringSpec
    | SymbolSpec
    | TaggedSpec
    | TemporalSpec
    | TreeSpec
    | TupleSpec
    | UndefinedSpec
    | UnionSpec
    | UnknownSpec;

/** `ordinary` input comes from JSON or an object literal. `exotic` input also has hidden and inherited fields. */
type InputStyle = 'ordinary' | 'exotic';

/** An input, and the output that the documented rules give for it. */
type BuiltValue = { readonly input: unknown; readonly output: unknown };

type Fault = { readonly input: unknown; readonly messages: readonly Message[] };

/** The result of an object field with an absent key: nothing, or the default. */
type AbsentField = { readonly filled: false } | { readonly filled: true; readonly value: unknown };

/**
 * The sources from which a kind draws its children. `withObjects` draws more objects than `any`. `withDefaults` draws
 * more defaults, for children that must be different from each other. `flat` draws leaves and objects of leaves.
 */
type ChildSpecs = {
    readonly any: fc.Arbitrary<Spec>;
    readonly withObjects: fc.Arbitrary<Spec>;
    readonly withDefaults: fc.Arbitrary<Spec>;
    readonly flat: fc.Arbitrary<Spec>;
};

/** The operations for a child of any kind. With these, a kind module does not import another one. */
type Nested = {
    build(spec: Spec): AnySchema;
    arbitraryInput(spec: Spec): fc.Arbitrary<unknown>;
    acceptedClasses(spec: Spec): readonly ClassName[];
    validInput(spec: Spec): fc.Arbitrary<BuiltValue> | undefined;
    faultyInput(spec: Spec): fc.Arbitrary<Fault> | undefined;
    rejections(spec: Spec, name: ClassName): readonly string[];
    /** Undefined if the field must be present. */
    whenAbsent(spec: Spec): AbsentField | undefined;
};

/** One schema of the kind, and how it treats each class of value. Only its outer type decides this. */
type VerdictRow<S> = { readonly spec: S; readonly verdicts: Verdicts };

type KindModule<S> = {
    specs(children: ChildSpecs): fc.Arbitrary<S>;
    children(spec: S): readonly Spec[];
    build(spec: S, nested: Nested): AnySchema;
    arbitraryInput(spec: S, nested: Nested, style: InputStyle): fc.Arbitrary<unknown>;
    /** The classes of value that the schema can accept. Extra classes are safe. Missing classes are not. */
    acceptedClasses(spec: S, nested: Nested): readonly ClassName[];
    /** Undefined if no input is known to be valid. */
    validInput(spec: S, nested: Nested): fc.Arbitrary<BuiltValue> | undefined;
    /** Only values that break a rule. `index.ts` adds the values of a wrong type for every kind. */
    faultyInput?(spec: S, nested: Nested): fc.Arbitrary<Fault> | undefined;
    /** The codes for a value of a class that the schema does not accept. By default, they come from the verdicts. */
    rejections?(spec: S, name: ClassName, nested: Nested): readonly string[];
    whenAbsent?(spec: S, nested: Nested): AbsentField | undefined;
    /** Empty if the value itself or a child schema decides the result. */
    readonly verdicts: readonly VerdictRow<S>[];
};

export type {
    AbsentField,
    AnySchema,
    BuiltValue,
    ChildSpecs,
    Fault,
    InputStyle,
    KindModule,
    Members,
    Nested,
    Spec,
    VerdictRow,
};
