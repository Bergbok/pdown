import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync, spawnSync } from 'child_process';
import { describe, it, expect, beforeAll, afterAll } from 'vite-plus/test';

const CLI_PATH = path.resolve('./dist/cli.js');
const TEST_OUTPUT_DIR = path.join(os.tmpdir(), 'pdown-test-output');

/** lists files below `dir` as `relative/path: size` entries */
const listTree = (dir: string): string[] =>
	fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => {
			const filePath = path.join(entry.parentPath, entry.name);
			return `${path.relative(dir, filePath).split(path.sep).join('/')}: ${fs.statSync(filePath).size}`;
		})
		.sort();

describe('CLI', () => {
	beforeAll(() => {
		if (!fs.existsSync(CLI_PATH)) {
			throw new Error(`${CLI_PATH} not found, run \`vp run build\` first`);
		}

		if (!fs.existsSync(TEST_OUTPUT_DIR)) {
			fs.mkdirSync(TEST_OUTPUT_DIR, { recursive: true });
		}
	});

	afterAll(() => {
		if (fs.existsSync(TEST_OUTPUT_DIR)) {
			fs.rmSync(TEST_OUTPUT_DIR, { recursive: true, force: true });
		}
	});

	describe('ls', () => {
		it('should list subfolders with --recursive flag', () => {
			const expected = [
				{
					url: 'https://drive.proton.me/urls/KGER0RS624#LzmiMIuikOuj',
					files: {
						mimeType: 'folder',
						name: 'pdown',
						children: [
							{
								mimeType: 'folder',
								name: 'subfolder',
								children: [
									{
										mimeType: 'folder',
										name: 'subfolder-2',
										children: [
											{
												mimeType: 'video/mp4',
												name: 'example.mp4',
												size: 13924702
											}
										]
									},
									{
										mimeType: 'image/jpeg',
										name: 'example.jpeg',
										size: 1127440
									}
								]
							},
							{
								mimeType: 'text/plain',
								name: 'example.txt',
								size: 3
							}
						]
					}
				}
			];
			const output = execSync(`node ${CLI_PATH} ls KGER0RS624#LzmiMIuikOuj --recursive --json`, { encoding: 'utf8' });
			expect(JSON.parse(JSON.parse(output).message)).toEqual(expected);
		});
	});

	describe('dl', () => {
		it('should be able to download password protected shares', () => {
			execSync(`node ${CLI_PATH} Y5J2AT9QJ0#HjVxIlCjfd99 --password love --output ${TEST_OUTPUT_DIR}`, { encoding: 'utf8' });

			const files = fs.readdirSync(TEST_OUTPUT_DIR);
			expect(files.length).toBeGreaterThan(0);

			const downloadedFile = path.join(TEST_OUTPUT_DIR, files[0]);
			const stats = fs.statSync(downloadedFile);
			expect(stats.size).toBe(1127440);
		});

		it('should reject incorrect share passwords', () => {
			const result = spawnSync('node', [CLI_PATH, 'Y5J2AT9QJ0#HjVxIlCjfd99', '--password', 'hate', '--output', TEST_OUTPUT_DIR], {
				encoding: 'utf8'
			});

			expect(result.status).toBe(1);
			expect(`${result.stdout}${result.stderr}`).toContain('[Y5J2AT9QJ0#HjVxIlCjfd99] Permission Denied: incorrect password');
		});

		it('should recreate the folder structure of folder shares', () => {
			const outputDir = path.join(TEST_OUTPUT_DIR, 'folder-share');
			execSync(`node ${CLI_PATH} KGER0RS624#LzmiMIuikOuj --output ${outputDir}`, { encoding: 'utf8' });

			expect(listTree(outputDir)).toEqual([
				'pdown/example.txt: 3',
				'pdown/subfolder/example.jpeg: 1127440',
				'pdown/subfolder/subfolder-2/example.mp4: 13924702'
			]);
			expect(fs.readFileSync(path.join(outputDir, 'pdown/example.txt'), 'utf8')).toBe(':)\n');
		});
	});
});
