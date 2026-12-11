// Minimal helpers over the ESTree-shaped program Vite's `parseSync` returns.

interface AstNode {
    readonly type: string;
    readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
    return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

function walk(value: unknown, visit: (node: AstNode) => void): void {
    if (Array.isArray(value)) {
        for (const item of value) {
            walk(item, visit);
        }
        return;
    }
    if (!isNode(value)) {
        return;
    }
    visit(value);
    for (const key of Object.keys(value)) {
        walk(value[key], visit);
    }
}

function identifierName(value: unknown): string | undefined {
    if (isNode(value) && value.type === 'Identifier' && typeof value.name === 'string') {
        return value.name;
    }
    return undefined;
}

export type { AstNode };
export { identifierName, isNode, walk };
