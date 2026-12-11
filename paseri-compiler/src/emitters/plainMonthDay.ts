import type ts from '@typescript/typescript6';
import { identifier, instanceOf, property, stringLiteral } from '../builders.ts';
import { emitLeafCheck, leafExpression } from '../issues.ts';
import type { Sink } from '../state.ts';

function emitPlainMonthDay(valueExpression: ts.Expression, sink: Sink): ts.Statement[] {
    return [
        emitLeafCheck(
            instanceOf(valueExpression, property(identifier('Temporal'), 'PlainMonthDay')),
            leafExpression('invalid_type', { expected: stringLiteral('Temporal.PlainMonthDay') }),
            sink,
        ),
    ];
}

export { emitPlainMonthDay };
