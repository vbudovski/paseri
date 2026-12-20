function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(error: unknown, code: string): boolean {
    return error instanceof Error && 'code' in error && error.code === code;
}

function hasCodePrefix(error: unknown, prefix: string): error is Error & { readonly code: string } {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith(prefix);
}

export { hasCodePrefix, isCode, isRecord };
