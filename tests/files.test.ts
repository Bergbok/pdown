import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, afterAll } from 'vite-plus/test';
import { availablePath, sanitizeFilename } from '../src/files.ts';

describe('files', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdown-files-'));

	afterAll(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	describe('sanitizeFilename', () => {
		it('should keep ordinary names', () => {
			expect(sanitizeFilename('cool video.mp4')).toBe('cool video.mp4');
			expect(sanitizeFilename('.hidden')).toBe('.hidden');
			expect(sanitizeFilename('ünïcödé 📁')).toBe('ünïcödé 📁');
		});

		it('should never return path separators or traversal names', () => {
			expect(sanitizeFilename('../../etc/passwd')).toBe('_.._etc_passwd');
			expect(sanitizeFilename('a\\b')).toBe('a_b');
			expect(sanitizeFilename('nul\0byte')).toBe('nul_byte');
			expect(sanitizeFilename('..')).toBe('_');
			expect(sanitizeFilename('.')).toBe('_');
			expect(sanitizeFilename('')).toBe('_');
		});

		it('should produce names that are valid on Windows too', () => {
			expect(sanitizeFilename('a:b?.txt')).toBe('a_b_.txt');
			expect(sanitizeFilename('CON.txt')).toBe('CON_.txt');
			expect(sanitizeFilename('name. ')).toBe('name');
		});
	});

	describe('availablePath', () => {
		it('should number taken file and folder names', () => {
			expect(availablePath(dir, 'example.txt')).toBe(path.join(dir, 'example.txt'));

			fs.writeFileSync(path.join(dir, 'example.txt'), '');
			fs.writeFileSync(path.join(dir, 'example (1).txt'), '');
			expect(availablePath(dir, 'example.txt')).toBe(path.join(dir, 'example (2).txt'));

			fs.mkdirSync(path.join(dir, 'folder.v2'));
			expect(availablePath(dir, 'folder.v2', true)).toBe(path.join(dir, 'folder.v2 (1)'));
		});
	});
});
