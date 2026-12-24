import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, valueClasses } from '../value-classes.ts';

type SymbolSpec = { readonly kind: 'symbol' };

const symbolKind: KindModule<SymbolSpec> = {
    specs: () => fc.constant({ kind: 'symbol' }),
    children: () => [],
    build: () => p.symbol(),
    arbitraryInput: () => fc.constant(Symbol.iterator),
    acceptedClasses: () => ['symbol'],
    validInput: () => unchanged(valueClasses.symbol.sample),
    verdicts: [{ spec: { kind: 'symbol' }, verdicts: acceptsOnly(['symbol']) }],
};

export { type SymbolSpec, symbolKind };
