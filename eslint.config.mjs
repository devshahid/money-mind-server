import globals from 'globals';
import pluginJs from '@eslint/js';
import tseslint from 'typescript-eslint';

/** @type {import('eslint').Linter.Config[]} */
export default [
  { files: ['**/*.{js,mjs,cjs,ts}'] },
  { languageOptions: { globals: globals.node } },
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      quotes: ['error', 'single'], // Use single quotes
      'no-undef': 'error',
    },
    ignores: ['node_modules/', 'dist/'],
  },
  {
    // Test files and shared test helpers under __tests__ (e.g. golden harness)
    // use Jest globals (describe/it/expect).
    files: ['**/*.test.ts', '**/*.spec.ts', '**/*.intg.spec.ts', '**/__tests__/**/*.ts'],
    languageOptions: {
      globals: globals.jest,
    },
  },
];
