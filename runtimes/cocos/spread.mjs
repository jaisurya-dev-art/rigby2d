// SPDX-License-Identifier: MIT OR Apache-2.0
// Cocos Creator compiles `[...x]` to `[].concat(x)`, which is only right when x is an array: a Set,
// a map's keys or a typed array would end up as one element. The runtime uses all of them, so the
// package build makes every spread an array first: `[...Array.from(x)]`.
import { parseAst } from 'vite';

/** Calls visit(node) for every node of a syntax tree. */
export function walk(node, visit) {
  if (Array.isArray(node)) for (const n of node) walk(n, visit);
  else if (node && typeof node === 'object') {
    if (typeof node.type === 'string') visit(node);
    for (const key of Object.keys(node)) if (key !== 'type' && key !== 'start' && key !== 'end') walk(node[key], visit);
  }
}

/** `code` (an ES module) with every spread in an array, a call or a `new` made an array first. */
export function spreadArrays(code) {
  const inserts = [];
  walk(parseAst(code), (node) => {
    const items = node.type === 'ArrayExpression' ? node.elements : node.type === 'CallExpression' || node.type === 'NewExpression' ? node.arguments : [];
    for (const item of items) {
      if (item?.type !== 'SpreadElement' || item.argument.type === 'ArrayExpression') continue;
      inserts.push([item.argument.start, 'Array.from('], [item.argument.end, ')']);
    }
  });
  let out = '';
  let last = 0;
  for (const [at, text] of inserts.sort((a, b) => a[0] - b[0])) {
    out += code.slice(last, at) + text;
    last = at;
  }
  return out + code.slice(last);
}
