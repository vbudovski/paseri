import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { ExpectedFailure } from './failure.ts';
import { requireSupportedNode } from './supported-node.ts';

describe('requireSupportedNode', () => {
    for (const version of ['23.6.0', '22.23.2']) {
        it(`refuses Node ${version}, naming it and the floor`, () => {
            expect(() => requireSupportedNode(version)).toThrow(ExpectedFailure);
            expect(() => requireSupportedNode(version)).toThrow(version);
            expect(() => requireSupportedNode(version)).toThrow('24');
        });
    }

    for (const version of ['24.0.0', '26.13.1', '27.0.0-alpha.0.4.0']) {
        it(`accepts Node ${version}`, () => {
            expect(() => requireSupportedNode(version)).not.toThrow();
        });
    }
});
