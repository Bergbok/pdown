import chalk from 'chalk';
import oxfmtConfig from '@bergbok/oxfmt-config';
import { defineConfig } from 'vite-plus';

export default defineConfig({
	lint: {
		jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
		rules: { 'vite-plus/prefer-vite-plus-imports': 'error' },
		options: { typeAware: true, typeCheck: true }
	},
	test: {
		include: ['**/tests/**/*.test.ts'],
		name: chalk.hex('#6D4AFF')('pdown tests'),
		testTimeout: 30000,
		watch: false
	},
	// https://oxc.rs/docs/guide/usage/formatter/config-file-reference.html
	fmt: {
		...oxfmtConfig,
		ignorePatterns: ['LICENSE.md'],
		printWidth: 150,
		sortPackageJson: false
	},
	staged: {
		// Formats staged files, like the previous `pretty-quick --staged` pre-commit hook.
		'*': 'vp fmt --no-error-on-unmatched-pattern'
	}
});
