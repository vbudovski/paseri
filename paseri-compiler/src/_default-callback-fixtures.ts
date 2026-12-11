// Test fixture: a callback that resolver.test.ts default-imports under another name. That file declares its own
// `isLongish` with the same parameter, and its own `isLong`, so only the names each body uses tell them apart.
function isLong(value: string): boolean {
    return value.length > 3;
}

function isLongish(value: string): boolean {
    return isLong(value);
}

export { isLongish as default };
