import { posix } from 'node:path';
import { parse } from '@babel/parser';
import * as t from '@babel/types';
import { pageForPath } from './flow.js';
import { webSources } from './scan.js';
import type { Flow } from './schema.js';

function literal(n: t.Node | null | undefined) {
  if (t.isStringLiteral(n) || t.isNumericLiteral(n)) return String(n.value);
  if (t.isTemplateLiteral(n) && !n.expressions.length) return n.quasis[0]?.value.cooked;
}

function field(obj: t.Node | null | undefined, name: string) {
  if (!t.isObjectExpression(obj)) return;
  for (const p of obj.properties) {
    if (!t.isObjectProperty(p) || p.computed) continue;
    if (t.isIdentifier(p.key, { name }) || t.isStringLiteral(p.key, { value: name })) return p.value;
  }
}

function returned(fn: t.Function) {
  if (!t.isBlockStatement(fn.body)) return fn.body;
  const returns = fn.body.body.filter((s) => t.isReturnStatement(s));
  return returns.length === 1 ? returns[0]?.argument : undefined;
}

function array(n: t.Node | undefined) {
  if (t.isTSAsExpression(n) || t.isTSSatisfiesExpression(n)) n = n.expression;
  return t.isArrayExpression(n) ? n : undefined;
}

// Resolve only literal arrays in this module or a relative named import.
// Never import the project, call generateStaticParams, or evaluate user expressions.
function collection(program: t.Program, file: string, name: string, sources: Map<string, string>) {
  for (const statement of program.body) {
    if (!t.isImportDeclaration(statement) || !statement.source.value.startsWith('.')) continue;
    const spec = statement.specifiers.find((s) => s.local.name === name);
    if (!t.isImportSpecifier(spec) || !t.isIdentifier(spec.imported)) continue;
    const base = posix.join(posix.dirname(file), statement.source.value);
    for (const suffix of ['', '.ts', '.js', '.tsx', '.jsx', '/index.ts', '/index.js']) {
      const text = sources.get(base + suffix);
      if (!text) continue;
      program = parseSource(text);
      name = spec.imported.name;
      break;
    }
    break;
  }
  for (const statement of program.body) {
    const decl = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (!t.isVariableDeclaration(decl, { kind: 'const' })) continue;
    for (const d of decl.declarations) if (t.isIdentifier(d.id, { name })) return array(d.init ?? undefined);
  }
}

function parseSource(text: string) {
  return parse(text, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript', 'decorators-legacy'] })
    .program;
}

function samplePath(route: string, row: t.Node, projection?: t.ObjectExpression, arg?: t.Node) {
  const segments = [];
  for (const part of route.split('/')) {
    if (!part.startsWith(':')) {
      segments.push(part);
      continue;
    }
    const key = part.slice(1).replace(/\*$/, '');
    let value: t.Node | undefined = field(row, key);
    if (projection) {
      const expr = field(projection, key);
      if (
        t.isIdentifier(arg) &&
        t.isMemberExpression(expr) &&
        !expr.computed &&
        t.isIdentifier(expr.object, { name: arg.name }) &&
        t.isIdentifier(expr.property)
      ) {
        value = field(row, expr.property.name);
      } else if (t.isIdentifier(arg) && t.isIdentifier(expr, { name: arg.name })) value = row;
      else if (t.isObjectPattern(arg) && t.isIdentifier(expr)) {
        const prop = arg.properties.find(
          (p) => t.isObjectProperty(p) && t.isIdentifier(p.value, { name: expr.name }),
        );
        if (!t.isObjectProperty(prop) || prop.computed || !t.isIdentifier(prop.key)) return;
        value = field(row, prop.key.name);
      } else value = expr;
    }
    const items = part.endsWith('*') && t.isArrayExpression(value) ? value.elements : [value];
    if (!items.length) return;
    for (const item of items) {
      const segment = literal(item);
      if (!segment || !/^[\w.-]+$/.test(segment) || segment === '.' || segment === '..') return;
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export async function webSamples(root: string, flow: Flow) {
  const dynamic = flow.pages.filter((p) => p.status !== 'planned' && p.route?.includes(':'));
  if (!dynamic.length) return [];
  const sources = await webSources(root);
  const samples = new Map<string, string>();
  function add(value: string | null | undefined, expected?: string) {
    if (
      !value ||
      value.length > 512 ||
      !/^\/(?!\/)[\w./-]*$/.test(value) ||
      /(?:^|\/)(?:\.\.?|logout|sign-out|signout|delete|unsubscribe|callback)(?:\/|$)/i.test(value)
    )
      return;
    const page = pageForPath(flow, value);
    if (!page || !dynamic.includes(page) || (expected && expected !== page.id)) return;
    if (expected || !samples.has(page.id)) samples.set(page.id, value);
  }
  for (const [file, text] of sources) {
    if (!/generateStaticParams|getStaticPaths|navigate|router|history|href|\bto\s*=|location\./i.test(text))
      continue;
    try {
      const program = parseSource(text);
      const page = dynamic.find((p) => p.source === file);
      const arrays = new Map<string, t.ArrayExpression | undefined>();
      function valuesFor(name: string) {
        if (!arrays.has(name)) arrays.set(name, collection(program, file, name, sources));
        return arrays.get(name);
      }
      t.traverse(program, (n, parents) => {
        let target: t.Node | undefined;
        if (t.isJSXAttribute(n) && t.isJSXIdentifier(n.name) && ['href', 'to'].includes(n.name.name))
          target = t.isJSXExpressionContainer(n.value) ? n.value.expression : (n.value ?? undefined);
        if (t.isCallExpression(n)) {
          const c = n.callee;
          if (
            t.isIdentifier(c, { name: 'navigate' }) ||
            (t.isMemberExpression(c) &&
              !c.computed &&
              t.isIdentifier(c.object) &&
              t.isIdentifier(c.property) &&
              /^(?:router|Router|history|location)$/.test(c.object.name) &&
              /^(?:push|replace|assign)$/.test(c.property.name))
          )
            target = n.arguments[0];
        }
        if (!target) return;
        add(literal(target));
        // A list rendered with map() may have no visible rows in the isolated frame.
        if (!t.isTemplateLiteral(target) || target.expressions.length !== 1) return;
        const expr = target.expressions[0];
        const prefix = target.quasis[0]?.value.cooked;
        const suffix = target.quasis[1]?.value.cooked;
        if (!prefix?.endsWith('/') || (suffix !== '' && suffix !== '/')) return;
        if (
          !t.isMemberExpression(expr) ||
          expr.computed ||
          !t.isIdentifier(expr.object) ||
          !t.isIdentifier(expr.property)
        )
          return;
        for (const { node } of [...parents].reverse()) {
          if (
            !t.isCallExpression(node) ||
            !t.isMemberExpression(node.callee) ||
            node.callee.computed ||
            !t.isIdentifier(node.callee.property, { name: 'map' }) ||
            !t.isIdentifier(node.callee.object)
          )
            continue;
          const callback = node.arguments[0];
          if (!t.isFunction(callback) || !t.isIdentifier(callback.params[0], { name: expr.object.name }))
            continue;
          for (const row of valuesFor(node.callee.object.name)?.elements.slice(0, 100) ?? []) {
            const value = literal(field(row, expr.property.name));
            if (value && /^[\w.-]+$/.test(value)) add(prefix + value + suffix);
          }
          break;
        }
      });
      if (!page?.route) continue;
      for (const stmt of program.body) {
        if (!t.isExportNamedDeclaration(stmt)) continue;
        const decl = stmt.declaration;
        const variable = t.isVariableDeclaration(decl) ? decl.declarations[0] : undefined;
        const fn = t.isFunctionDeclaration(decl) ? decl : variable?.init;
        if (!t.isFunction(fn)) continue;
        const name = t.isFunctionDeclaration(fn)
          ? fn.id?.name
          : t.isIdentifier(variable?.id)
            ? variable.id.name
            : undefined;
        if (name !== 'generateStaticParams' && name !== 'getStaticPaths') continue;
        const result = returned(fn);
        let rows = name === 'getStaticPaths' ? field(result, 'paths') : result;
        let projection: t.ObjectExpression | undefined, arg: t.Node | undefined;
        if (
          t.isCallExpression(rows) &&
          t.isMemberExpression(rows.callee) &&
          !rows.callee.computed &&
          t.isIdentifier(rows.callee.property, { name: 'map' })
        ) {
          const cb = rows.arguments[0];
          if (!t.isArrowFunctionExpression(cb) && !t.isFunctionExpression(cb)) continue;
          const body = returned(cb);
          const obj = name === 'getStaticPaths' ? field(body, 'params') : body;
          if (!t.isObjectExpression(obj)) continue;
          projection = obj;
          arg = cb.params[0];
          rows = rows.callee.object;
        }
        const values = t.isIdentifier(rows) ? valuesFor(rows.name) : array(rows ?? undefined);
        for (const row of values?.elements.slice(0, 100) ?? []) {
          if (!row || t.isSpreadElement(row)) continue;
          const params = name === 'getStaticPaths' && !projection ? field(row, 'params') : row;
          if (params) add(samplePath(page.route, params, projection, arg), page.id);
          else add(literal(row), page.id);
          if (samples.has(page.id)) break;
        }
      }
    } catch {
      // Unsupported syntax in one file must not prevent scans of other pages.
    }
  }
  return [...samples.values()];
}
