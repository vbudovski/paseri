import ts from '@typescript/typescript6';

// Syntax that stripping types removes, so it isn't in the code a loader runs.
function isErased(node: ts.Node): boolean {
    return (
        ts.isTypeNode(node) ||
        ts.isTypeParameterDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isIndexSignatureDeclaration(node) ||
        (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) ||
        (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === 'this') ||
        ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body === undefined) ||
        (ts.canHaveModifiers(node) &&
            (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword))
    );
}

/**
 * Where `fn` starts in `sourceFile`, as the offset of its first name that stripping types keeps: its own name, else its
 * first parameter or the first name in its body. Source maps place this point exactly in the code loaders hand over,
 * where they don't always place the start of the function itself.
 */
function anchorOf(fn: ts.Node, sourceFile: ts.SourceFile): number | undefined {
    let found: ts.Identifier | undefined;
    function visit(node: ts.Node): void {
        if (found !== undefined) {
            return;
        }
        if (ts.isExpressionWithTypeArguments(node)) {
            visit(node.expression);
        } else if (ts.isIdentifier(node)) {
            found = node;
        } else if (!isErased(node)) {
            ts.forEachChild(node, visit);
        }
    }
    ts.forEachChild(fn, visit);
    return found?.getStart(sourceFile);
}

export { anchorOf };
