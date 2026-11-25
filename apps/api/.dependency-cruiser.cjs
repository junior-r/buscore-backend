/**
 * Hexagonal layer rules for src/ (backend CLAUDE.md §3.2). CI fails on any violation.
 * Layers per context: domain -> application -> infrastructure / presentation.
 */
const FRAMEWORK = '^(@nestjs|nestjs-zod|@prisma|express|bullmq|ioredis|pg)(/|$)';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'domain-is-pure',
      comment: 'domain/ must not import frameworks, Node I/O, or outer layers.',
      severity: 'error',
      from: { path: '/domain/' },
      to: {
        pathNot: ['/domain/', '^src/shared-kernel/domain/'],
        dependencyTypesNot: ['type-only'],
        path: ['/(application|infrastructure|presentation)/', '^src/generated/', FRAMEWORK, '^(node:)?(fs|http|https|net|child_process)$'],
      },
    },
    {
      name: 'application-no-infrastructure',
      comment: 'Use cases depend on ports, never on adapters or controllers.',
      severity: 'error',
      from: { path: '/application/' },
      to: { path: ['/(infrastructure|presentation)/', '^src/generated/', '^(@prisma|express|bullmq|ioredis|pg)(/|$)'] },
    },
    {
      name: 'no-cross-context-internals',
      comment: 'A context may use another context only through its application ports or domain events.',
      severity: 'error',
      from: { path: '^src/contexts/([^/]+)/' },
      to: {
        path: '^src/contexts/([^/]+)/(infrastructure|presentation)/',
        pathNot: '^src/contexts/$1/',
      },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    // Generated Prisma client: edges into it are checked, its own internals are not.
    doNotFollow: { path: ['node_modules', '^src/generated/'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    exclude: { path: '\\.spec\\.ts$' },
  },
};
