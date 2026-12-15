import type { IR } from '@paseri/paseri/introspect';
import type { State } from './state.ts';

/** Whether the IR reaches a refine or chain, mirroring the runtime's `_containsCallback`. */
function containsCallback(ir: IR, state: State): boolean {
    return reachesCallback(ir, state, new Set());
}

// A ref already being visited answers no: a loop adds no new parts, so the outermost visit still reaches every part.
// A ref whose target can't be found answers yes, since a wrong no could run a callback twice.
function reachesCallback(ir: IR, state: State, visitedNames: Set<string>): boolean {
    switch (ir.kind) {
        case 'string':
        case 'number':
        case 'bigint':
        case 'boolean':
        case 'symbol':
        case 'null':
        case 'undefined':
        case 'never':
        case 'unknown':
        case 'literal':
        case 'enum':
        case 'date':
        case 'duration':
        case 'instant':
        case 'plainDate':
        case 'plainDateTime':
        case 'plainMonthDay':
        case 'plainTime':
        case 'plainYearMonth':
        case 'zonedDateTime':
            return false;
        case 'optional':
        case 'nullable':
        case 'default':
            return reachesCallback(ir.inner, state, visitedNames);
        case 'array':
        case 'set':
        case 'record':
            return reachesCallback(ir.element, state, visitedNames);
        case 'tuple':
            return ir.elements.some((element) => reachesCallback(element, state, visitedNames));
        case 'map':
            return reachesCallback(ir.key, state, visitedNames) || reachesCallback(ir.value, state, visitedNames);
        case 'object':
            return Object.values(ir.fields).some((field) => reachesCallback(field, state, visitedNames));
        case 'union':
            return ir.members.some((member) => reachesCallback(member, state, visitedNames));
        case 'ref': {
            if (visitedNames.has(ir.name)) {
                return false;
            }
            visitedNames.add(ir.name);
            if (!Object.hasOwn(state.namedIRs, ir.name)) {
                return true;
            }
            return reachesCallback(state.namedIRs[ir.name], state, visitedNames);
        }
        case 'refine':
        case 'chain':
        case 'unsupported':
            return true;
    }
}

export { containsCallback };
