module.exports = {
  ...require('../../jest.preset.cjs'),
  displayName: 'solvia-worker',
  rootDir: '../..',
  testMatch: ['<rootDir>/apps/solvia-worker/src/**/*.spec.ts'],
};
