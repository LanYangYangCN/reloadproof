/**
 * 配置白名单校验 + 归一化。纯叶子模块。
 *
 * 原则：不认识的字段一律报错，不静默忽略。配置里的一个拼写错误如果被忽略，
 * 工具就会拿着「默认值」给出一份看起来很有道理的结论 —— 那比报错危险得多。
 *
 * 注意这里**不解析不变量表达式**：解析失败要变成 RL013 这条 undecidable 结论，
 * 而不是让进程崩掉。能解析是分析器的事，能读入是这里的事。
 */

export class ConfigError extends Error {
  constructor(message, path) {
    super(path ? `${path}：${message}` : message);
    this.name = 'ConfigError';
    this.path = path ?? null;
  }
}

export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const TOP_KEYS = new Set(['name', 'fields', 'invariants', 'reload', 'readers', 'from', 'to']);
const FIELD_KEYS = new Set(['bootOnly']);
const INVARIANT_KEYS = new Set(['id', 'expr', 'why']);
const RELOAD_KEYS = new Set(['mode', 'steps', 'onFailure', 'rollbackOrder']);
const READER_KEYS = new Set(['name', 'mode', 'reads', 'readOrder']);

export const RELOAD_MODES = Object.freeze(['sequential', 'atomic']);
export const FAILURE_MODES = Object.freeze(['abort', 'rollback']);
export const ROLLBACK_ORDERS = Object.freeze(['reverse', 'forward']);
export const READER_MODES = Object.freeze(['snapshot', 'per-field']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkKeys(obj, allowed, path) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      throw new ConfigError(`不认识的字段 ${JSON.stringify(k)}（允许：${[...allowed].sort().join(' / ')}）`, path);
    }
  }
}

function asString(v, path) {
  if (typeof v !== 'string' || v.trim() === '') throw new ConfigError('必须是非空字符串', path);
  return v;
}

function asNumber(v, path) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ConfigError('必须是有限数值', path);
  return v;
}

function asStringArray(v, path) {
  if (!Array.isArray(v)) throw new ConfigError('必须是数组', path);
  return v.map((x, i) => asString(x, `${path}[${i}]`));
}

function uniqueOrThrow(list, path, what) {
  const seen = new Set();
  for (const x of list) {
    if (seen.has(x)) throw new ConfigError(`${what}重复：${JSON.stringify(x)}`, path);
    seen.add(x);
  }
}

export function normalizeConfig(raw) {
  if (!isPlainObject(raw)) throw new ConfigError('配置根必须是一个对象');
  checkKeys(raw, TOP_KEYS, '(root)');

  // ---- fields ----
  if (!isPlainObject(raw.fields)) throw new ConfigError('必须是对象', 'fields');
  const fieldNames = Object.keys(raw.fields);
  if (fieldNames.length === 0) throw new ConfigError('至少声明一个字段', 'fields');
  const fields = fieldNames.map((name) => {
    if (!IDENT.test(name)) {
      throw new ConfigError(`字段名 ${JSON.stringify(name)} 不是合法标识符（表达式里要用它）`, `fields.${name}`);
    }
    const spec = raw.fields[name];
    if (!isPlainObject(spec)) throw new ConfigError('必须是对象（可以为空对象 {}）', `fields.${name}`);
    checkKeys(spec, FIELD_KEYS, `fields.${name}`);
    const bootOnly = spec.bootOnly === undefined ? false : spec.bootOnly;
    if (typeof bootOnly !== 'boolean') throw new ConfigError('bootOnly 必须是布尔值', `fields.${name}.bootOnly`);
    return { name, bootOnly };
  });
  const fieldSet = new Set(fieldNames);

  // ---- from / to ----
  const readValues = (label) => {
    const src = raw[label];
    if (!isPlainObject(src)) throw new ConfigError('必须是对象', label);
    for (const k of Object.keys(src)) {
      if (!fieldSet.has(k)) throw new ConfigError(`字段 ${JSON.stringify(k)} 没有在 fields 里声明`, label);
    }
    const out = {};
    for (const name of fieldNames) {
      if (!Object.prototype.hasOwnProperty.call(src, name)) {
        throw new ConfigError(`缺少字段 ${JSON.stringify(name)} 的取值`, label);
      }
      out[name] = asNumber(src[name], `${label}.${name}`);
    }
    return out;
  };
  const from = readValues('from');
  const to = readValues('to');

  // ---- invariants ----
  if (!Array.isArray(raw.invariants) || raw.invariants.length === 0) {
    throw new ConfigError('至少要声明一条不变量（否则没什么可证明的）', 'invariants');
  }
  const invariants = raw.invariants.map((it, i) => {
    const path = `invariants[${i}]`;
    if (!isPlainObject(it)) throw new ConfigError('必须是对象', path);
    checkKeys(it, INVARIANT_KEYS, path);
    const id = asString(it.id, `${path}.id`);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ConfigError('id 只能含字母数字下划线连字符', `${path}.id`);
    const expr = asString(it.expr, `${path}.expr`);
    const why = it.why === undefined ? null : asString(it.why, `${path}.why`);
    return { id, expr, why };
  });
  uniqueOrThrow(invariants.map((x) => x.id), 'invariants', '不变量 id ');

  // ---- reload ----
  if (!isPlainObject(raw.reload)) throw new ConfigError('必须是对象', 'reload');
  checkKeys(raw.reload, RELOAD_KEYS, 'reload');
  const mode = raw.reload.mode;
  if (!RELOAD_MODES.includes(mode)) {
    throw new ConfigError(`必须是 ${RELOAD_MODES.join(' 或 ')}`, 'reload.mode');
  }
  let steps = null;
  if (mode === 'sequential') {
    if (!Array.isArray(raw.reload.steps) || raw.reload.steps.length === 0) {
      throw new ConfigError('sequential 模式必须给出 steps', 'reload.steps');
    }
    steps = asStringArray(raw.reload.steps, 'reload.steps');
    uniqueOrThrow(steps, 'reload.steps', '写入步骤');
    for (const s of steps) {
      if (!fieldSet.has(s)) throw new ConfigError(`字段 ${JSON.stringify(s)} 没有在 fields 里声明`, 'reload.steps');
    }
  } else if (raw.reload.steps !== undefined) {
    // 结构上允许出现，但这是声明与实现矛盾 —— 交给 RL020 报，不在这里抛。
    steps = asStringArray(raw.reload.steps, 'reload.steps');
    uniqueOrThrow(steps, 'reload.steps', '写入步骤');
    for (const s of steps) {
      if (!fieldSet.has(s)) throw new ConfigError(`字段 ${JSON.stringify(s)} 没有在 fields 里声明`, 'reload.steps');
    }
  }

  const onFailure = raw.reload.onFailure === undefined ? 'abort' : raw.reload.onFailure;
  if (!FAILURE_MODES.includes(onFailure)) {
    throw new ConfigError(`必须是 ${FAILURE_MODES.join(' 或 ')}`, 'reload.onFailure');
  }
  const rollbackOrder = raw.reload.rollbackOrder === undefined ? 'reverse' : raw.reload.rollbackOrder;
  if (!ROLLBACK_ORDERS.includes(rollbackOrder)) {
    throw new ConfigError(`必须是 ${ROLLBACK_ORDERS.join(' 或 ')}`, 'reload.rollbackOrder');
  }

  // ---- readers ----
  if (!Array.isArray(raw.readers)) throw new ConfigError('必须是数组（可以是空数组）', 'readers');
  const readers = raw.readers.map((it, i) => {
    const path = `readers[${i}]`;
    if (!isPlainObject(it)) throw new ConfigError('必须是对象', path);
    checkKeys(it, READER_KEYS, path);
    const name = asString(it.name, `${path}.name`);
    const rmode = it.mode;
    if (!READER_MODES.includes(rmode)) {
      throw new ConfigError(`必须是 ${READER_MODES.join(' 或 ')}`, `${path}.mode`);
    }
    let reads = null;
    if (it.reads !== undefined) {
      reads = asStringArray(it.reads, `${path}.reads`);
      uniqueOrThrow(reads, `${path}.reads`, '读取字段');
      for (const r of reads) {
        if (!fieldSet.has(r)) throw new ConfigError(`字段 ${JSON.stringify(r)} 没有在 fields 里声明`, `${path}.reads`);
      }
    }
    let readOrder = null;
    if (it.readOrder !== undefined) {
      if (rmode !== 'per-field') {
        throw new ConfigError('只有 per-field 读者才有读取顺序', `${path}.readOrder`);
      }
      if (reads === null) {
        throw new ConfigError('声明 readOrder 时必须同时声明 reads（否则顺序覆盖不到全部读取）', `${path}.readOrder`);
      }
      readOrder = asStringArray(it.readOrder, `${path}.readOrder`);
      const a = [...readOrder].sort();
      const b = [...reads].sort();
      if (a.length !== b.length || a.some((x, k) => x !== b[k])) {
        throw new ConfigError('readOrder 必须是 reads 的一个排列（不漏、不重、不多）', `${path}.readOrder`);
      }
    }
    if (rmode === 'snapshot' && reads !== null) {
      throw new ConfigError('snapshot 读者一次拿到整份配置，不应该声明 reads', `${path}.reads`);
    }
    return { name, mode: rmode, reads, readOrder };
  });
  uniqueOrThrow(readers.map((r) => r.name), 'readers', '读者名');

  return {
    name: raw.name === undefined ? '(未命名)' : asString(raw.name, 'name'),
    fields,
    fieldNames,
    fieldSet,
    invariants,
    reload: { mode, steps, onFailure, rollbackOrder },
    readers,
    from,
    to,
  };
}

/** 字段在刷新后的目标值（无论它是否在 steps 里）。 */
export function targetOf(config, field) {
  return config.to[field];
}

/** 字段的启动值（刷新前）。 */
export function originOf(config, field) {
  return config.from[field];
}
