module.exports = {
  ...require('../../jest.preset.cjs'),
  displayName: 'database',
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/database/src/**/*.spec.ts'],
  testTimeout: 30000,
};
