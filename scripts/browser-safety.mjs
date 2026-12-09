import ts from "typescript";

/** Inspect syntax, including property access, without matching comments.
 * @param {string} code
 */
export function assertBrowserSafe(code) {
  const source = ts.createSourceFile(
    "bundle.js",
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  const violations = new Set();
  function visit(node) {
    if (ts.isIdentifier(node) && (node.text === "process" || node.text === "Buffer")) {
      violations.add(node.text);
    }
    if (ts.isStringLiteralLike(node)) {
      if (node.text.startsWith("node:")) violations.add(node.text);
      if (ts.isElementAccessExpression(node.parent) && ["process", "Buffer"].includes(node.text)) {
        violations.add(node.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (violations.size) throw new Error(`Browser-unsafe references: ${[...violations].join(", ")}`);
}
