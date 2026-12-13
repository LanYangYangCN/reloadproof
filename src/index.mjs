/**
 * 公开门面。测试与文档都数这个文件的导出个数，所以只放真正想公开的东西。
 */

export { VERSION, TOOL } from './version.mjs';

export {
  RULES,
  VERDICTS,
  SEVERITIES,
  EXIT,
  EXIT_CODES,
  ruleOf,
  ruleCodes,
} from './rules.mjs';

export {
  ExprError,
  tokenize,
  parse,
  evalExpr,
  collectFields,
  conjuncts,
  isBinaryFieldCompare,
  formatAst,
} from './expr.mjs';

export {
  ConfigError,
  normalizeConfig,
  targetOf,
  originOf,
  IDENT,
  RELOAD_MODES,
  FAILURE_MODES,
  ROLLBACK_ORDERS,
  READER_MODES,
} from './config.mjs';

export {
  changingFields,
  varyingFields,
  stateFor,
  formatState,
  maskKey,
  prefixMasks,
  intervalMasks,
  allMasks,
  reachableMasks,
  projectMasks,
} from './states.mjs';

export {
  deriveConstraints,
  topoSort,
  sccs,
  edgesWithin,
  searchSafeOrder,
} from './order.mjs';

export { analyzeConfig, AnalyzeError, ENUM_LIMIT, MASK_LIMIT } from './analyze.mjs';

export { verdictOf, countsOf, exitOf, isFailing } from './verdict.mjs';

export {
  renderCheck,
  renderJson,
  renderRules,
  renderExplain,
  renderTrace,
  renderOrder,
} from './report.mjs';

export { run, main, USAGE } from './cli.mjs';
