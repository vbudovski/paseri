import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import { binary, call, identifier, property, recordCast, stringLiteral } from '../../builders.ts';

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
 * Whether a strip object's output can be rebuilt from its validated fields, dropping unknown keys. Objects with
 * optional fields are rebuilt through a helper that writes only present optional keys. Shared so `tryShape`'s
 * extras-check suppression and the reconstruction walk agree on which objects are rebuilt.
 */
function isReconstructableStripObject(ir: FieldIR): boolean {
    return ir.kind === 'object' && ir.mode === 'strip';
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
    readonly mode: 'strict' | 'strip';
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

/** Whether a validated value of this kind holds a reconstructable strip object, so its output is rebuilt. */
function needsStripReconstruct(ir: FieldIR): boolean {
    if (ir.kind === 'object') {
        return isReconstructableStripObject(ir);
    }
    if (ir.kind === 'array') {
        return needsStripReconstruct(ir.element);
    }
    if (ir.kind === 'tuple') {
        return ir.elements.some(needsStripReconstruct);
    }
    if (ir.kind === 'record') {
        return needsStripReconstruct(ir.element);
    }
    if (ir.kind === 'set') {
        return needsStripReconstruct(ir.element);
    }
    if (ir.kind === 'map') {
        return needsStripReconstruct(ir.key) || needsStripReconstruct(ir.value);
    }
    return false;
}

/**
 * Whether a key the dispatch loop never saw is present (hidden from for...in but still readable). Plain names use `in`,
 * the presence rule the fast path also uses. Prototype-shadowing names need `Object.hasOwn`, because `in` would find
 * the inherited member.
 */
function presenceCheck(valueExpression: ts.Expression, fieldName: string): ts.Expression {
    return shadowsPrototype(fieldName)
        ? call(property(identifier('Object'), 'hasOwn'), [recordCast(valueExpression), stringLiteral(fieldName)])
        : binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression));
}

export {
    containsDefault,
    type FieldIR,
    isFieldOptional,
    isReconstructableStripObject,
    knownKeyCondition,
    needsStripReconstruct,
    type ObjectIR,
    PROTOTYPE_NAMES,
    presenceCheck,
    refinesAbsentOptional,
    SHAPE_ENTRY_ELIGIBLE_KINDS,
    type StrictLevel,
    safeIdentifier,
    shadowsPrototype,
};
