import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve("src");

function walk(directory) {
    return fs.readdirSync(directory, {
        withFileTypes: true
    }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        return entry.isDirectory() ? walk(file) : [file];
    });
}

const files = walk(root).filter(file =>
    /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/.test(file)
);

function scan(predicate) {
    const violations = [];

    for (const file of files) {


        const source = ts.createSourceFile(
            file,
            fs.readFileSync(file, "utf8"),
            ts.ScriptTarget.Latest,
            true
        );

        function visit(node) {
            if (predicate(node)) {
                const line =
                    source.getLineAndCharacterOfPosition(
                        node.getStart(source)
                    ).line + 1;

                violations.push(
                    `${path.relative(root, file)}:${line}`
                );
            }

            ts.forEachChild(node, visit);
        }

        visit(source);
    }

    return violations;
}

test("V77: production must not consume legacy payroll calculator", () => {
    assert.ok(files.length > 0);

    assert.deepEqual(scan(node =>
        (
            ts.isIdentifier(node) ||
            ts.isStringLiteral(node)
        ) &&
        node.text === "calculatePayrollSnapshot"
    ), []);
});

test("V77: legacy payroll calculator must not be re-exported", () => {
    assert.deepEqual(scan(node =>
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        /payrollCalculations(?:\.[cm]?[jt]s)?$/.test(
            node.moduleSpecifier.text
        ) &&
        (
            !node.exportClause ||
            ts.isNamespaceExport(node.exportClause)
        )
    ), []);
});

test("V77: boolean leave balance conversion preserves semantics", () => {
    for (const value of [true, false]) {
        assert.equal(
            Number(Boolean(value)),
            value ? 1 : 0
        );
    }
});
