import type { IR } from '@paseri/paseri/introspect';
import type ts from '@typescript/typescript6';
import { modifies } from '../../can-modify.ts';
import type { Sink, State } from '../../state.ts';
import { type ObjectIR, shadowsPrototype } from './common.ts';
import { emitObjectFastPath, emitObjectFastPathReject } from './fast-path.ts';
import { emitOutlinedObjectReject, tryEmitOutlinedObject } from './outline.ts';
import { tryEmitShapeEntryBody } from './shape-entry.ts';
import { emitObjectSlowPath, emitObjectSlowPathReject } from './slow-path.ts';

/**
 * Emits object validation. A nested non-modifying object (accumulate sink, no output slot) is outlined into a
 * hoisted issues-helper so emitted function bodies stay below V8's optimise-size limit (see `outline.ts`); a
 * modifying one needs the slot wiring only the inline form provides, and a function-boundary object (return sink)
 * IS the body, so both emit inline. Under a reject sink every object reached here outlines into a boolean helper, as
 * nothing needs slot wiring; a reject function whose root is an object calls `emitObjectInline` for its body instead.
 */
function emitObject(ir: ObjectIR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    if (sink.kind === 'reject') {
        return emitOutlinedObjectReject(ir, valueExpression, sink, state);
    }
    // A stored predicate result is a local of the function being built, out of reach of an outlined helper.
    if (
        sink.kind === 'accumulate' &&
        sink.outputSlot === undefined &&
        !modifies(ir, state) &&
        !holdsStoredResult(ir, state.storedPredicateResults)
    ) {
        const outlined = tryEmitOutlinedObject(ir, valueExpression, sink, state);
        if (outlined !== undefined) {
            return outlined;
        }
    }
    return emitObjectInline(ir, valueExpression, sink, state);
}

function holdsStoredResult(ir: IR, results: ReadonlyMap<IR, ts.Identifier> | undefined): boolean {
    if (results === undefined) {
        return false;
    }
    switch (ir.kind) {
        case 'refine':
            return results.has(ir) || holdsStoredResult(ir.inner, results);
        case 'object':
            return Object.values(ir.fields).some((field) => holdsStoredResult(field, results));
        case 'optional':
        case 'nullable':
            return holdsStoredResult(ir.inner, results);
        default:
            return false;
    }
}

/**
 * Dispatches between two object emit shapes:
 * - Fast path: when no field can modify its value AND no field name collides
 *   with Object.prototype (so the `in` operator is safe).
 * - Slow path: anything else (modifying fields, or prototype-name collisions).
 *   Strip/strict bookkeeping is handled by the fast path too.
 * A reject sink builds no output, so only a prototype-name collision sends it to the slow path.
 */
function emitObjectInline(ir: ObjectIR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    const fields = Object.entries(ir.fields);
    const anyFieldShadowsPrototype = fields.some(([name]) => shadowsPrototype(name));
    const anyFieldModifies = fields.some(([, fieldIR]) => modifies(fieldIR, state));
    const takesFastPath = !anyFieldModifies && !anyFieldShadowsPrototype;
    if (sink.kind === 'reject') {
        return anyFieldShadowsPrototype
            ? emitObjectSlowPathReject(ir, valueExpression, sink, state)
            : emitObjectFastPathReject(ir, valueExpression, sink, state);
    }
    if (takesFastPath) {
        return emitObjectFastPath(ir, valueExpression, sink, state);
    }
    return emitObjectSlowPath(ir, valueExpression, sink, state);
}

export { emitObject, emitObjectInline, tryEmitShapeEntryBody };
