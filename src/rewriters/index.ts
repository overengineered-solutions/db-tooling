// `@overengineered-solutions/db-tooling/rewriters` — the SQL runnability +
// namespace transforms shared across the portfolio's single-master replay.

export {
  rewriteForRunnability,
  stripIndexConcurrently,
  commentOutCronLines,
  commentOutVaultLines,
  commentOutCronOrVaultDoBlocks,
  replaceOutsideStringsAndComments,
} from './runnability.js';
export type { RunnabilityOptions, Rewriter } from './runnability.js';

export {
  rewriteNamespace,
  rewritePublicRefs,
  rewriteSearchPath,
} from './namespace.js';
export type { NamespaceOptions } from './namespace.js';
