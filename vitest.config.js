/** @type {import('vitest').UserConfig} */
module.exports = {
  testEnvironment: 'node',
  test: {
    globals: true,
    include: ['tests/**/*.test.js'],
    testTimeout: 10000,
  },
  env: {
    NODE_ENV: 'test',
  },
};
