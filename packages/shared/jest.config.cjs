module.exports = {
  ...require('../../jest.preset.cjs'),
  displayName: 'shared',
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/shared/**/*.spec.ts'],
};
