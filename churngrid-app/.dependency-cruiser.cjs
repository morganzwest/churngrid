/** The boundaries in section 11.4 of the plan. */
const outside = '^(node:)?(http|https|http2|net|tls|dgram|dns)(/|$)';
module.exports = {
  forbidden: [
    { name: 'no-circles', severity: 'error', from: {}, to: { circular: true } },
    { name: 'packages-never-import-apps', severity: 'error', from: { path: '^packages' }, to: { path: '^apps' } },
    {
      name: 'only-db-opens-a-database-connection',
      severity: 'error',
      from: { path: '^(apps|packages)', pathNot: '^packages/(db|testing)/|/test/' },
      to: { path: 'node_modules/(postgres|drizzle-orm|pg)/' },
    },
    {
      name: 'only-auth-reads-people',
      severity: 'error',
      from: { path: '^(apps|packages)', pathNot: '^packages/(auth|db)/' },
      to: { path: '^packages/db/src/people' },
    },
    {
      name: 'only-egress-connects-to-the-outside',
      severity: 'error',
      from: { path: '^(apps|packages)', pathNot: '^packages/(egress|testing)/|/test/' },
      to: { path: outside },
    },
    {
      name: 'only-tests-use-testing',
      severity: 'error',
      from: { path: '^(apps|packages)', pathNot: '^packages/testing/|/(test|e2e)/' },
      to: { path: '^packages/testing' },
    },
    {
      name: 'contract-stands-alone',
      severity: 'error',
      from: { path: '^packages/contract/src' },
      to: { path: '^(apps|packages)/', pathNot: '^packages/contract' },
    },
    { name: 'not-to-unresolvable', severity: 'error', from: {}, to: { couldNotResolve: true } },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // Built files, which come and go while other checks run
    exclude: { path: '/\\.next/|next-env' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.mjs', '.cjs', '.js', '.css'],
    },
  },
};
