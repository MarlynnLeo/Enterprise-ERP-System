import globals from 'globals';
import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';

export default [
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.es2021,
      },
    },
    rules: {
      // 关键错误检测
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-undef': 'error',
      'no-constant-condition': 'warn',
      'no-unreachable': 'warn',
      'no-useless-catch': 'warn',
      
      // 最佳实践
      // null: ignore 允许 == null / != null（同时覆盖 null 与 undefined）
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      
      // 代码风格（与 Prettier 配合）
      'no-multiple-empty-lines': ['warn', { max: 2 }],
      'no-trailing-spaces': 'warn',
    },
  },
  {
    files: ['backend/tests/**/*.js'],
    languageOptions: {
      globals: globals.jest,
    },
    // Existing test files also declare Jest globals inline; local redeclarations remain errors.
    rules: { 'no-redeclare': ['error', { builtinGlobals: false }] },
  },
  {
    // 忽略的文件/目录
    ignores: [
      'node_modules/**',
      'dist/**',
      'build/**',
      'tmp/**',
      'temp/**',
      'coverage/**',
      'logs/**',
      'uploads/**',
      '*.min.js',
    ],
  },
  eslintConfigPrettier,
];
