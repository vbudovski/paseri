import fc from 'fast-check';

/** Values at the limits of the checks in the kinds, and a wrong type for every position. */
const junk: fc.Arbitrary<unknown> = fc.constantFrom<unknown>(
    Number.NaN,
    -0,
    0,
    3,
    2.5,
    'a',
    'b',
    '',
    true,
    null,
    undefined,
    1n,
    Symbol.iterator,
    [],
    {},
);

export { junk };
