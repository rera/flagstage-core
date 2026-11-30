import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The cloudfront-js-2.0 runtime is an ES 5.1 engine with a short list of newer
 * features (https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html).
 * It parses a function when the function is created or tested, not in Node, so a
 * construct it rejects only shows up as a 503 on every request. The unit tests of
 * the function bodies run them in Node, which accepts all of this. This check
 * reads each body with a parser and refuses the constructs the runtime is known
 * to reject, plus the ones its feature list does not mention.
 */

// Maximum function size, not adjustable
// (https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html).
const MAX_FUNCTION_BYTES = 10 * 1024;
const ALLOWED_MODULES = new Set(["buffer", "cloudfront", "crypto", "querystring"]);
const UNAVAILABLE_CALLS = new Set([
  "eval",
  "Function",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "fetch"
]);
const UNAVAILABLE_GLOBALS = new Set([
  "process",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Proxy",
  "Reflect",
  "XMLHttpRequest"
]);

/**
 * The runtime rejects an await anywhere inside the arguments of a call or `new`,
 * however deeply nested, up to the nearest function boundary. Elsewhere in an
 * async function (`return await x`, `(await x) || ""`) it is accepted.
 */
function insideCallArguments(node: ts.Node): boolean {
  for (
    let child = node, current = node.parent;
    current;
    child = current, current = current.parent
  ) {
    if (ts.isFunctionLike(current)) return false;
    if (
      (ts.isCallExpression(current) || ts.isNewExpression(current)) &&
      current.arguments?.some((argument) => argument === child)
    ) {
      return true;
    }
  }
  return false;
}

function isNameOfProperty(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
  );
}

function insideAsyncFunction(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current)) {
      return Boolean(
        ts.getCombinedModifierFlags(current as ts.Declaration) & ts.ModifierFlags.Async
      );
    }
  }
  return false;
}

function unsupportedConstructs(code: string): string[] {
  const problems: string[] = [];
  const file = ts.createSourceFile(
    "function.js",
    code,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS
  );
  const report = (node: ts.Node, message: string) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    problems.push(`line ${line + 1}: ${message}`);
  };

  const syntax = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES2022 }
  }).diagnostics;
  for (const diagnostic of syntax ?? []) {
    problems.push(`syntax error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
  }

  const visit = (node: ts.Node) => {
    if (ts.isAwaitExpression(node)) {
      if (insideCallArguments(node)) {
        report(
          node,
          "await in call arguments is not supported; assign it first with `var x = await ...;`"
        );
      }
      if (!insideAsyncFunction(node)) report(node, "await outside an async function");
    } else if (
      ts.isFunctionLike(node) &&
      ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Async &&
      !ts.isFunctionDeclaration(node)
    ) {
      report(
        node,
        "async functions are supported only as declarations, not as closures or arguments"
      );
    } else if (ts.isClassLike(node)) {
      report(node, "classes are not supported");
    } else if (
      ts.isYieldExpression(node) ||
      (ts.isFunctionLike(node) && "asteriskToken" in node && node.asteriskToken)
    ) {
      report(node, "generators are not supported");
    } else if (ts.isForOfStatement(node)) {
      report(node, "for-of is not supported");
    } else if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
      report(node, "destructuring is not supported");
    } else if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) {
      report(node, "spread is not supported; only rest parameters are");
    } else if (ts.isParameter(node) && node.initializer) {
      report(node, "default parameter values are not supported");
    } else if (ts.isOptionalChain(node)) {
      report(node, "optional chaining is not supported");
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      report(node, "nullish coalescing is not supported");
    } else if (
      ts.isExportDeclaration(node) ||
      ts.isExportAssignment(node) ||
      (ts.canHaveModifiers(node) &&
        ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
    ) {
      report(node, "export is not supported");
    } else if (ts.isImportDeclaration(node)) {
      const module = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";
      if (!ALLOWED_MODULES.has(module)) report(node, `module "${module}" is not available`);
    } else if (ts.isImportEqualsDeclaration(node) || ts.isImportTypeNode(node)) {
      report(node, 'only `import x from "module"` is supported');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      report(node, "dynamic import is not supported");
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) {
        if (UNAVAILABLE_CALLS.has(callee.text)) report(node, `${callee.text}() is not available`);
        if (callee.text === "require") {
          const [first] = node.arguments ?? [];
          if (!first || !ts.isStringLiteral(first) || !ALLOWED_MODULES.has(first.text)) {
            report(node, "require() accepts only buffer, cloudfront, crypto and querystring");
          }
        }
      }
      const isConsoleLog =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "console";
      if (isConsoleLog && (node.arguments?.length ?? 0) > 1) {
        report(node, "console.log takes one argument; join the values with +");
      }
    } else if (
      ts.isIdentifier(node) &&
      UNAVAILABLE_GLOBALS.has(node.text) &&
      !isNameOfProperty(node)
    ) {
      report(node, `${node.text} is not available`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return problems;
}

type CloudFrontFunction = { name: string; runtime: string; code: string };

function templateFunctions(): CloudFrontFunction[] {
  const template = parse(readFileSync(join(root, "infra/cloudformation/template.yaml"), "utf8"), {
    logLevel: "silent"
  }) as {
    Resources: Record<
      string,
      {
        Type: string;
        Properties?: { FunctionCode?: string; FunctionConfig?: { Runtime?: string } };
      }
    >;
  };
  return Object.entries(template.Resources)
    .filter(([, resource]) => resource.Type === "AWS::CloudFront::Function")
    .map(([name, resource]) => ({
      name,
      runtime: resource.Properties?.FunctionConfig?.Runtime ?? "",
      code: resource.Properties?.FunctionCode ?? ""
    }));
}

describe("CloudFront function code", () => {
  const functions = templateFunctions();

  it("finds every function in the template", () => {
    expect(functions.map((fn) => fn.name).sort()).toEqual([
      "OriginRouteFunction",
      "ViewerRequestFunction",
      "ViewerResponseFunction"
    ]);
  });

  for (const fn of functions) {
    it(`${fn.name} runs on cloudfront-js-2.0 and uses only syntax it accepts`, () => {
      expect(fn.runtime).toBe("cloudfront-js-2.0");
      expect(fn.code.trim()).not.toBe("");
      expect(unsupportedConstructs(fn.code)).toEqual([]);
    });

    it(`${fn.name} fits the CloudFront Functions size quota`, () => {
      expect(Buffer.byteLength(fn.code, "utf8")).toBeLessThanOrEqual(MAX_FUNCTION_BYTES);
    });
  }

  it("keeps the viewer-request source file free of unsupported constructs", () => {
    const source = readFileSync(join(root, "infra/cloudfront/viewer-request.js"), "utf8");
    expect(unsupportedConstructs(source)).toEqual([]);
  });
});

describe("unsupportedConstructs", () => {
  const flagged = (code: string) => unsupportedConstructs(code).length > 0;

  it("accepts an await outside call arguments", () => {
    expect(
      unsupportedConstructs(
        [
          'import cf from "cloudfront";',
          "async function load(key) {",
          "  var raw = await cf.kvs().get(key);",
          "  var again;",
          "  again = await cf.kvs().get(key);",
          "  await cf.kvs().get(key);",
          "  if (await cf.kvs().exists(key)) return parse(raw, again);",
          '  var first = (await cf.kvs().get(key)) || "";',
          "  var meta = (await cf.kvs().meta()).creationDateTime;",
          "  var fn = (await pick())(first, meta);",
          "  return await cf.kvs().get(key);",
          "}"
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("refuses await inside call arguments", () => {
    const problems = unsupportedConstructs(
      'async function f(host) {\n  var routes = parseList(await kvGet("@o:" + host));\n  return routes;\n}'
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("line 2");
    expect(flagged("async function f() { return g(null, await h(), 1); }")).toBe(true);
    expect(flagged("async function f() { return g(h(), await k()); }")).toBe(true);
    expect(flagged("async function f() { return new Thing(await h()); }")).toBe(true);
    expect(flagged("async function f(a) { return a && g(await h()); }")).toBe(true);
    expect(flagged("async function f(a) { return g(a ? await h() : 0); }")).toBe(true);
    expect(flagged("async function f() { return g([await h()], { v: await k() }); }")).toBe(true);
    expect(flagged("async function f() { return g(`${await h()}`); }")).toBe(true);
    expect(flagged("async function f() { return g((await h()) || ''); }")).toBe(true);
  });

  it("refuses await outside an async function", () => {
    expect(flagged("function f() { var x = await h(); return x; }")).toBe(true);
    expect(flagged("var x = await h();")).toBe(true);
    expect(flagged("async function f() { return [1].map(function (v) { await v; }); }")).toBe(true);
  });

  it("refuses constructs the runtime does not list", () => {
    expect(flagged("var f = async function () {};")).toBe(true);
    expect(flagged("var f = async () => 1;")).toBe(true);
    expect(flagged("class A {}")).toBe(true);
    expect(flagged("function* g() { yield 1; }")).toBe(true);
    expect(flagged("for (var x of []) {}")).toBe(true);
    expect(flagged("var { a } = {};")).toBe(true);
    expect(flagged("var [a] = [];")).toBe(true);
    expect(flagged("f(...[]);")).toBe(true);
    expect(flagged("function f(a = 1) {}")).toBe(true);
    expect(flagged("var a = b?.c;")).toBe(true);
    expect(flagged("var a = b ?? c;")).toBe(true);
    expect(flagged("export var a = 1;")).toBe(true);
    expect(flagged('import fs from "fs";')).toBe(true);
    expect(flagged('var fs = require("fs");')).toBe(true);
    expect(flagged('eval("1");')).toBe(true);
    expect(flagged('new Function("return 1");')).toBe(true);
    expect(flagged("setTimeout(f, 1);")).toBe(true);
    expect(flagged("var x = process.env.A;")).toBe(true);
    expect(flagged("var m = new Map();")).toBe(true);
    expect(flagged('console.log("a", "b");')).toBe(true);
    expect(flagged("var = ;")).toBe(true);
  });

  it("accepts what the runtime lists", () => {
    expect(
      unsupportedConstructs(
        [
          'import cf from "cloudfront";',
          'var crypto = require("crypto");',
          'var buffer = require("buffer");',
          "const add = (a, b) => a + b;",
          "let total = add(1, 2) ** 2;",
          "function many(first, ...rest) { return rest.length + first; }",
          "var message = `total ${total}`;",
          "var plain = { process: 1, Map: 2 };",
          "plain.process = plain.Map;",
          'console.log("a" + " " + "b");'
        ].join("\n")
      )
    ).toEqual([]);
  });
});
