module.exports = {
  testEnvironment: 'node',
  clearMocks: true,
  setupFiles: ['reflect-metadata'],
  transformIgnorePatterns: [
    '/node_modules/(?!(.*/node_modules/)?(@nestjs|@graphql-yoga|graphql-yoga|@envelop|@graphql-tools)/)',
  ],
  transform: {
    '^.+\\.(t|j|mj)s$': [
      '@swc/jest',
      {
        jsc: {
          parser: {
            syntax: 'typescript',
            tsx: false,
            decorators: true,
          },
          transform: {
            legacyDecorator: true,
            decoratorMetadata: true,
          },
          target: 'es2022',
        },
        module: {
          type: 'commonjs',
        },
      },
    ],
  },
};
