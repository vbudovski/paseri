import ts from '@typescript/typescript6';

/** A loop, because a long check can use all of the stack. */
function forEachNode(root: ts.Node, callback: (node: ts.Node) => void): void {
    const pending = [root];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        callback(node);
        ts.forEachChild(node, (child) => {
            pending.push(child);
        });
    }
}

function isLogical(node: ts.Node): node is ts.BinaryExpression {
    return (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    );
}

/**
 * As `ts.visitEachChild`, but it does not visit property names, which can have the same text as a local. It visits the
 * operands of `a || b || c` in a loop, because such a chain can be very long.
 */
function visitEachChild(node: ts.Node, visit: (node: ts.Node) => ts.Node, context: ts.TransformationContext): ts.Node {
    if (ts.isPropertyAccessExpression(node)) {
        return ts.factory.updatePropertyAccessExpression(
            node,
            ts.visitNode(node.expression, visit, ts.isExpression),
            node.name,
        );
    }
    if (ts.isPropertyAssignment(node)) {
        return ts.factory.updatePropertyAssignment(
            node,
            node.name,
            ts.visitNode(node.initializer, visit, ts.isExpression),
        );
    }
    if (!isLogical(node)) {
        return ts.visitEachChild(node, visit, context);
    }
    const chain: ts.BinaryExpression[] = [];
    let first: ts.Expression = node;
    while (isLogical(first)) {
        chain.push(first);
        first = first.left;
    }
    return chain.reduceRight<ts.Expression>(
        (left, link) =>
            ts.factory.updateBinaryExpression(
                link,
                left,
                link.operatorToken,
                ts.visitNode(link.right, visit, ts.isExpression),
            ),
        ts.visitNode(first, visit, ts.isExpression),
    );
}

export { forEachNode, visitEachChild };
