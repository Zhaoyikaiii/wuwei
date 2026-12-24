import {defineConfig, globalIgnores} from 'eslint/config'
import tseslint from 'typescript-eslint'
import globals from 'globals'

// Non-blocking advisory lint rules that warn when TS/JS files or functions grow
// large enough to consider splitting. Works both from `viewer/` and repo root.
const advisoryRules = {
  'max-lines': ['warn', {max: 600, skipBlankLines: true, skipComments: true}],
  'max-lines-per-function': ['warn', {max: 120, skipBlankLines: true, skipComments: true, IIFEs: true}],
  complexity: ['warn', 18],
  'max-depth': ['warn', 4],
}

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/dist-desktop/**',
    '**/node_modules/**',
    '**/tests/**',
    '**/*.test.{js,mjs,cjs,ts,tsx}',
    '**/src/mygo.ts',
    '**/src/style.d.css.ts',
    '**/src/vendor.d.ts',
    '**/src/locales/**',
  ]),
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {globals: globals.nodeBuiltin},
    rules: {
      ...advisoryRules,
      'max-lines': ['warn', {max: 500, skipBlankLines: true, skipComments: true}],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {ecmaFeatures: {jsx: true}},
    },
    rules: advisoryRules,
  },
)
