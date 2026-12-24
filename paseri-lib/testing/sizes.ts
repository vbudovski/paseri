import fc from 'fast-check';

type SizeCheck = 'none' | 'min' | 'max' | 'exact';

/** Bounds that some containers of up to three elements obey and others break. */
const sizeCheck: fc.Arbitrary<SizeCheck> = fc.constantFrom('none', 'none', 'min', 'max', 'exact');

export { type SizeCheck, sizeCheck };
