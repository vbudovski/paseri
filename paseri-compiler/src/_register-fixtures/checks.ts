// Test fixture: callbacks that schemas.ts imports in different ways. Each uses `helper`, which schemas.ts also
// declares, so compiling one against schemas.ts instead of this file is caught.
function helper(value: number): boolean {
    return value % 2 === 0;
}

function isEvenCount(value: number): boolean {
    return helper(value);
}

function isEvenNumber(value: number): boolean {
    return helper(value);
}

export { isEvenCount, isEvenNumber as default };
