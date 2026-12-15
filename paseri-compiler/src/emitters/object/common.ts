import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import { binary, stringLiteral } from '../../builders.ts';

type ObjectIR = Extract<IR, { kind: 'object' }>;
type FieldIR = ObjectIR['fields'][string];

function isFieldOptional(ir: FieldIR): boolean {
    if (ir.kind === 'optional') {
        return true;
    }
    if (ir.kind === 'nullable' || ir.kind === 'refine') {
        return isFieldOptional(ir.inner);
    }
    return false;
}

/**
 * Whether an optional field has a refine above its `.optional()`, so checking the `undefined` an absent key reads as
 * would run the predicate. The runtime never checks an absent optional key, so such a field is checked only when
 * present.
 */
function refinesAbsentOptional(ir: FieldIR): boolean {
    if (ir.kind === 'refine') {
        return isFieldOptional(ir.inner);
    }
    if (ir.kind === 'nullable') {
        return refinesAbsentOptional(ir.inner);
    }
    return false;
}

/**
 * Whether a default fires for undefined input — the IR mirror of the runtime's `_hasDefault`:
 * nullable/refine delegate, chain is a semantic boundary.
 */
function containsDefault(ir: FieldIR): boolean {
    if (ir.kind === 'default') {
        return true;
    }
    if (ir.kind === 'nullable' || ir.kind === 'refine') {
        return containsDefault(ir.inner);
    }
    return false;
}

function safeIdentifier(name: string): string {
    return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

/**
 * Whether a strip object's output can be rebuilt as a static-key literal of its validated fields. Excludes optionals
 * (an absent one can't be a literal property), so the literal mirrors the schema's keys exactly and drops unknown
 * ones. Shared so `tryShape`'s extras-check suppression and the reconstruction walk agree on which objects are rebuilt.
 */
function isReconstructableStripObject(ir: FieldIR): boolean {
    return ir.kind === 'object' && ir.mode === 'strip' && !Object.values(ir.fields).some(isFieldOptional);
}

/**
 * Field names that conflict with Object.prototype if accessed via the `in`
 * operator or dot/bracket lookup. When any schema field shares one, the fast
 * path bails and the dispatch loop's `for..in` is used instead.
 */
const PROTOTYPE_NAMES: Set<string> = new Set<string>([
    '__proto__',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
    'constructor',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    'toString',
    'valueOf',
]);

function shadowsPrototype(name: string): boolean {
    return PROTOTYPE_NAMES.has(name);
}

/**
 * Captures one strict-or-strip object level encountered during the shape walk so the caller can emit a follow-up
 * extras check after the shape check. An enumerable key outside `fieldNames` is an unknown key.
 */
type StrictLevel = {
    readonly valueExpression: ts.Expression;
    readonly fieldNames: readonly string[];
};

/** `key === "a" || key === "b" || …` over the schema's field names. */
function knownKeyCondition(keyIdentifier: ts.Identifier, fieldNames: readonly string[]): ts.Expression {
    return fieldNames
        .map((name): ts.Expression => binary(keyIdentifier, ts.SyntaxKind.EqualsEqualsEqualsToken, stringLiteral(name)))
        .reduce((condition, comparison) => binary(condition, ts.SyntaxKind.BarBarToken, comparison));
}

/**
 * IR kinds eligible for the shape-entry split (tiny entry + cold `_slow*`).
 * Primitives are fast as single functions and don't benefit from the split.
 */
const SHAPE_ENTRY_ELIGIBLE_KINDS: Set<IR['kind']> = new Set<IR['kind']>([
    'object',
    'tuple',
    'union',
    'array',
    'record',
    'set',
    'map',
    'ref',
]);

export {
    containsDefault,
    type FieldIR,
    isFieldOptional,
    isReconstructableStripObject,
    knownKeyCondition,
    type ObjectIR,
    PROTOTYPE_NAMES,
    refinesAbsentOptional,
    SHAPE_ENTRY_ELIGIBLE_KINDS,
    type StrictLevel,
    safeIdentifier,
    shadowsPrototype,
};
