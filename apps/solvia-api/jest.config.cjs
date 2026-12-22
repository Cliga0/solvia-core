module.exports = {
  ...require('../../jest.preset.cjs'),
  displayName: 'solvia-api',
  rootDir: '../..',
  testMatch: ['<rootDir>/apps/solvia-api/**/*.spec.ts'],
  moduleNameMapper: {
    '^@solvia/core$': '<rootDir>/packages/core/src/index.ts',
    '^@solvia/database$': '<rootDir>/packages/database/src/index.ts',
    '^@solvia/graphql$': '<rootDir>/packages/graphql/src/index.ts',
    '^@solvia/infrastructure$':
      '<rootDir>/packages/infrastructure/src/index.ts',
    '^@solvia/rest$': '<rootDir>/packages/rest/src/index.ts',
    '^@solvia/record-engine$': '<rootDir>/packages/record-engine/src/index.ts',
    '^@solvia/shared$': '<rootDir>/packages/shared/src/index.ts',
  },
};
