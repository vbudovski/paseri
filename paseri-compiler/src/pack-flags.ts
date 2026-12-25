import ts from '@typescript/typescript6';
import { binary, numericLiteral } from './builders.ts';

const { factory } = ts;

/** V8 stores a signed integer of up to 31 bits without a heap allocation, so a number has room for 30 flags. */
const FLAGS_PER_NUMBER = 30;

/** One bit of the number `flags`. The flags of a block share numbers, because each local uses stack space. */
interface Flag {
    readonly flags: ts.Identifier;
    readonly bit: number;
}

function assignedName(node: ts.Node): string | undefined {
    return ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left)
        ? node.left.text
        : undefined;
}

function declaredFlag(statement: ts.Statement): { name: string; initializer: ts.Expression } | undefined {
    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) {
        return undefined;
    }
    const { name, initializer } = statement.declarationList.declarations[0];
    if (!ts.isIdentifier(name) || initializer === undefined) {
        return undefined;
    }
    const isFlag =
        initializer.kind === ts.SyntaxKind.FalseKeyword ||
        (ts.isBinaryExpression(initializer) && initializer.operatorToken.kind === ts.SyntaxKind.InKeyword);
    return isFlag ? { name: name.text, initializer } : undefined;
}

function setFlag({ flags, bit }: Flag): ts.Expression {
    return binary(flags, ts.SyntaxKind.BarEqualsToken, numericLiteral(bit));
}

function readFlag({ flags, bit }: Flag): ts.Expression {
    return factory.createParenthesizedExpression(
        binary(
            factory.createParenthesizedExpression(binary(flags, ts.SyntaxKind.AmpersandToken, numericLiteral(bit))),
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
            numericLiteral(0),
        ),
    );
}

export { assignedName, declaredFlag, FLAGS_PER_NUMBER, type Flag, readFlag, setFlag };
