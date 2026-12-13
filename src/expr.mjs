/**
 * 不变量表达式：词法 → 递归下降 → 求值 → 结构查询。
 *
 * 纯叶子模块：不 import 任何内部模块。
 *
 * 语法（低到高）：
 *   or      := and ('||' and)*
 *   and     := cmp ('&&' cmp)*
 *   cmp     := add (('<'|'<='|'>'|'>='|'=='|'!=') add)?     —— 非结合，a<b<c 直接报错
 *   add     := mul (('+'|'-') mul)*
 *   mul     := unary (('*'|'/'|'%') unary)*
 *   unary   := '!' unary | '-' unary | primary
 *   primary := number | ident | '(' or ')'
 *
 * 比较非结合是刻意的：`a < b < c` 在 C 里合法但几乎总是写错了，
 * 让它报错比让它悄悄变成 `(a<b) < c` 好。
 */

export class ExprError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExprError';
  }
}

const REL = new Set(['<', '<=', '>', '>=', '==', '!=']);
const ADD = new Set(['+', '-']);
const MUL = new Set(['*', '/', '%']);

const TWO_CHAR = ['<=', '>=', '==', '!=', '&&', '||'];
const ONE_CHAR = ['<', '>', '!', '+', '-', '*', '/', '%', '(', ')'];

export function tokenize(src) {
  if (typeof src !== 'string' || src.trim() === '') {
    throw new ExprError('表达式为空');
  }
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR.includes(two)) {
      out.push({ k: 'op', v: two, at: i });
      i += 2;
      continue;
    }
    if (ONE_CHAR.includes(ch)) {
      out.push({ k: 'op', v: ch, at: i });
      i += 1;
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < src.length && src[j] >= '0' && src[j] <= '9') j += 1;
      if (src[j] === '.') {
        j += 1;
        const start = j;
        while (j < src.length && src[j] >= '0' && src[j] <= '9') j += 1;
        if (j === start) throw new ExprError(`小数点后没有数字（位置 ${i}）`);
      }
      const raw = src.slice(i, j);
      out.push({ k: 'num', v: Number(raw), at: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1;
      out.push({ k: 'id', v: src.slice(i, j), at: i });
      i = j;
      continue;
    }
    throw new ExprError(`无法识别的字符 ${JSON.stringify(ch)}（位置 ${i}）`);
  }
  out.push({ k: 'eof', v: '', at: src.length });
  return out;
}

export function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v) => {
    const t = toks[p];
    if (t.k !== 'op' || t.v !== v) throw new ExprError(`期望 ${v}，实际是 ${t.k === 'eof' ? '结尾' : JSON.stringify(t.v)}`);
    p += 1;
    return t;
  };

  function parseOr() {
    let left = parseAnd();
    while (peek().k === 'op' && peek().v === '||') {
      p += 1;
      left = { t: 'bin', op: '||', l: left, r: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseCmp();
    while (peek().k === 'op' && peek().v === '&&') {
      p += 1;
      left = { t: 'bin', op: '&&', l: left, r: parseCmp() };
    }
    return left;
  }

  function parseCmp() {
    const left = parseAdd();
    const t = peek();
    if (t.k === 'op' && REL.has(t.v)) {
      p += 1;
      const right = parseAdd();
      return { t: 'bin', op: t.v, l: left, r: right };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (peek().k === 'op' && ADD.has(peek().v)) {
      const op = peek().v;
      p += 1;
      left = { t: 'bin', op, l: left, r: parseMul() };
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (peek().k === 'op' && MUL.has(peek().v)) {
      const op = peek().v;
      p += 1;
      left = { t: 'bin', op, l: left, r: parseUnary() };
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t.k === 'op' && (t.v === '!' || t.v === '-')) {
      p += 1;
      return { t: 'un', op: t.v, x: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (t.k === 'num') {
      p += 1;
      return { t: 'num', v: t.v };
    }
    if (t.k === 'id') {
      p += 1;
      return { t: 'field', name: t.v };
    }
    if (t.k === 'op' && t.v === '(') {
      p += 1;
      const inner = parseOr();
      eat(')');
      return inner;
    }
    throw new ExprError(`表达式不完整（位置 ${t.at}）`);
  }

  const ast = parseOr();
  if (peek().k !== 'eof') {
    throw new ExprError(`表达式末尾有多余内容 ${JSON.stringify(peek().v)}（位置 ${peek().at}）`);
  }
  return ast;
}

export function evalExpr(node, values) {
  switch (node.t) {
    case 'num':
      return node.v;
    case 'field': {
      if (!Object.prototype.hasOwnProperty.call(values, node.name)) {
        throw new ExprError(`字段 ${node.name} 没有取值`);
      }
      const v = values[node.name];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new ExprError(`字段 ${node.name} 的值不是有限数值`);
      }
      return v;
    }
    case 'un': {
      const x = evalExpr(node.x, values);
      if (node.op === '!') {
        if (typeof x !== 'boolean') throw new ExprError('! 只能作用于布尔值');
        return !x;
      }
      if (typeof x !== 'number') throw new ExprError('一元 - 只能作用于数值');
      return -x;
    }
    case 'bin': {
      const { op } = node;
      if (op === '&&' || op === '||') {
        const l = evalExpr(node.l, values);
        if (typeof l !== 'boolean') throw new ExprError(`${op} 左侧不是布尔值`);
        // 短路：右侧可能是除零，不该在左侧已决定结果时炸掉
        if (op === '&&' && l === false) return false;
        if (op === '||' && l === true) return true;
        const r = evalExpr(node.r, values);
        if (typeof r !== 'boolean') throw new ExprError(`${op} 右侧不是布尔值`);
        return r;
      }
      const l = evalExpr(node.l, values);
      const r = evalExpr(node.r, values);
      if (REL.has(op)) {
        if (op === '==' || op === '!=') {
          const sameKind = typeof l === typeof r;
          const eq = sameKind && l === r;
          return op === '==' ? eq : !eq;
        }
        if (typeof l !== 'number' || typeof r !== 'number') {
          throw new ExprError(`${op} 两侧都必须是数值`);
        }
        if (op === '<') return l < r;
        if (op === '<=') return l <= r;
        if (op === '>') return l > r;
        return l >= r;
      }
      if (typeof l !== 'number' || typeof r !== 'number') {
        throw new ExprError(`${op} 两侧都必须是数值`);
      }
      if (op === '+') return l + r;
      if (op === '-') return l - r;
      if (op === '*') return l * r;
      if (op === '/') {
        if (r === 0) throw new ExprError('除零');
        return l / r;
      }
      if (r === 0) throw new ExprError('对零取模');
      return l % r;
    }
    default:
      throw new ExprError(`未知节点 ${node.t}`);
  }
}

/** 表达式里出现过的字段名，按首次出现顺序。 */
export function collectFields(node, acc = []) {
  if (node.t === 'field') {
    if (!acc.includes(node.name)) acc.push(node.name);
  } else if (node.t === 'un') {
    collectFields(node.x, acc);
  } else if (node.t === 'bin') {
    collectFields(node.l, acc);
    collectFields(node.r, acc);
  }
  return acc;
}

/** 顶层 && 的各个合取项（不展开括号内的 ||）。 */
export function conjuncts(node) {
  if (node.t === 'bin' && node.op === '&&') {
    return [...conjuncts(node.l), ...conjuncts(node.r)];
  }
  return [node];
}

const sideIsField = (n) => n.t === 'field';
const sideIsNum = (n) => n.t === 'num';

/**
 * 是不是「二元字段比较」：`字段 OP 字段` 或 `字段 OP 常量` 或 `常量 OP 字段`。
 *
 * 只有这种形状才能翻译成先后约束（见 order.mjs 的推导）。
 * `retries * timeoutMs <= 30000` 不是 —— 它的左侧是两个字段的乘积，
 * 「把谁后写」这件事不再由一条边表达。这类只能穷举排列。
 */
export function isBinaryFieldCompare(node) {
  if (node.t !== 'bin' || !REL.has(node.op)) return false;
  const { l, r } = node;
  const lOk = sideIsField(l) || sideIsNum(l);
  const rOk = sideIsField(r) || sideIsNum(r);
  if (!lOk || !rOk) return false;
  return sideIsField(l) || sideIsField(r);
}

export function formatAst(node) {
  switch (node.t) {
    case 'num':
      return String(node.v);
    case 'field':
      return node.name;
    case 'un':
      return `${node.op}${formatAst(node.x)}`;
    case 'bin':
      return `(${formatAst(node.l)} ${node.op} ${formatAst(node.r)})`;
    default:
      return '?';
  }
}
