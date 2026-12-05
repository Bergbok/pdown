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
	fmt: {
		...oxfmtConfig,
		ignorePatterns: ['LICENSE.md'],
		printWidth: 150,
		sortPackageJson: false
	},
	staged: {
		'*': 'vp fmt --no-error-on-unmatched-pattern'
	},
	pack: {
		entry: {
			cli: 'src/cli.ts',
			pdown: 'src/pdown.ts'
		},
		format: 'esm',
		platform: 'node',
		dts: true,
		deps: {
			onlyBundle: [
				'@noble/hashes',
				'@openpgp/web-stream-tools',
				'@protontech/crypto',
				'@protontech/drive-sdk',
				'@protontech/openpgp',
				'bcryptjs',
				'core-js',
				'ttag'
			]
		},
		plugins: [
			{
				// https://github.com/ProtonDriveApps/sdk/tree/main/config/js/patches
				name: 'pdown:openpgp-node',
				resolveId: {
					order: 'pre',
					handler(source, importer) {
						if (source === 'openpgp/lightweight') return this.resolve('openpgp', importer, { skipSelf: true });
					}
				}
			}
		],
		fixedExtension: false,
		outDir: 'dist'
	}
});
