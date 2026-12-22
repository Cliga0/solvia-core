module.exports = {
  ...require('../../jest.preset.cjs'),
  displayName: 'record-engine',
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/record-engine/src/**/*.spec.ts'],
  moduleNameMapper: {
    '^@solvia/metadata-engine$':
      '<rootDir>/packages/metadata-engine/src/index.ts',
  },
};
