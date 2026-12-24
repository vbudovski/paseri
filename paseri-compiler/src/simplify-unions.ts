import type { IR, IRGraph } from '@paseri/paseri/introspect';

/** Whether `ir` accepts every value, so that no later union member runs. */
function acceptsEverything(ir: IR): boolean {
    switch (ir.kind) {
        case 'unknown':
            return true;
        case 'optional':
        case 'nullable':
            return acceptsEverything(ir.inner);
        case 'union':
            return ir.members.some(acceptsEverything);
        default:
            return false;
    }
}

/** Whether `ir` is `unknown`, or only wraps it. A union can accept everything and still change the value. */
function isPlainUnknown(ir: IR): boolean {
    switch (ir.kind) {
        case 'unknown':
            return true;
        case 'optional':
        case 'nullable':
            return isPlainUnknown(ir.inner);
        default:
            return false;
    }
}

type UnionIR = Extract<IR, { kind: 'union' }>;

/** Whether the members of `ir` can join an outer union. Discriminated and all-literal unions have their own issue. */
function joinsOuterUnion(ir: IR): ir is UnionIR {
    return (
        ir.kind === 'union' &&
        ir.discriminator === undefined &&
        !ir.members.every((member) => member.kind === 'literal')
    );
}

function simplify(ir: IR): IR {
    switch (ir.kind) {
        case 'optional':
        case 'nullable':
        case 'default':
        case 'refine':
            return { ...ir, inner: simplify(ir.inner) };
        case 'chain':
            return { ...ir, from: simplify(ir.from), to: simplify(ir.to) };
        case 'array':
        case 'set':
        case 'record':
            return { ...ir, element: simplify(ir.element) };
        case 'map':
            return { ...ir, key: simplify(ir.key), value: simplify(ir.value) };
        case 'tuple':
            return { ...ir, elements: ir.elements.map(simplify) };
        case 'object':
            return { ...ir, fields: mapValues(ir.fields) };
        case 'union': {
            const flat = ir.members
                .map(simplify)
                .flatMap((member) => (joinsOuterUnion(member) ? member.members : [member]));
            const last = flat.findIndex(acceptsEverything);
            const members = last === -1 ? flat : flat.slice(0, last + 1);
            // An optional member would make the field optional, but the union is not.
            return last === 0 && isPlainUnknown(flat[0]) ? { kind: 'unknown' } : { ...ir, members };
        }
        default:
            return ir;
    }
}

function mapValues(nodes: Readonly<Record<string, IR>>): Record<string, IR> {
    // `fromEntries` defines each key, so a `__proto__` field stays a field.
    return Object.fromEntries(Object.entries(nodes).map(([name, node]) => [name, simplify(node)]));
}

/** Drops the union members after one that accepts everything, and puts the members of a nested union in the outer one. */
function simplifyUnions(graph: IRGraph): IRGraph {
    return { ...graph, entry: simplify(graph.entry), named: mapValues(graph.named) };
}

export { acceptsEverything, simplifyUnions };
