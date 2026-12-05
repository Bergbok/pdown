import fs from 'fs';
import path from 'path';
import filenamify from 'filenamify';
import { setTimeout } from 'timers/promises';

/** size of the pieces written to disk, so throttling and progress stay smooth for multi-megabyte blocks */
const WRITE_SLICE_SIZE = 64 * 1024;

/** spaces out byte consumption so that the average rate stays at or below `bytesPerSecond` */
export class Throttle {
	private nextFreeAt = 0;

	constructor(private readonly bytesPerSecond: number) {}

	async consume(bytes: number): Promise<void> {
		const now = performance.now();
		const start = Math.max(now, this.nextFreeAt);
		this.nextFreeAt = start + (bytes / this.bytesPerSecond) * 1000;
		const wait = this.nextFreeAt - now;
		if (wait > 0) await setTimeout(wait);
	}
}

/** turns a name decrypted from a share into a single path segment that is valid on every OS */
export const sanitizeFilename = (name: string): string => filenamify(name, { replacement: '_', maxLength: 255 });

/** returns `dir/name`, or `dir/name (n).ext` when that path is taken, like browser downloads do */
export const availablePath = (dir: string, name: string, isDirectory = false): string => {
	const extension = isDirectory ? '' : path.extname(name);
	const base = extension ? name.slice(0, -extension.length) : name;

	let candidate = path.join(dir, name);
	for (let i = 1; fs.existsSync(candidate); i++) {
		candidate = path.join(dir, `${base} (${i})${extension}`);
	}
	return candidate;
};

export interface FileSink {
	stream: WritableStream<Uint8Array>;
	/** closes the file once the download completed. The SDK releases the writer without closing the stream */
	close(): Promise<void>;
	/** closes and deletes the partially written file */
	discard(): Promise<void>;
}

/** creates a new file (never overwriting) that content can be streamed into */
export const createFileSink = async (filePath: string, onWritten: (bytes: number) => void, throttle?: Throttle): Promise<FileSink> => {
	const handle = await fs.promises.open(filePath, 'wx');
	let closed = false;

	const close = async () => {
		if (closed) return;
		closed = true;
		await handle.close();
	};

	const stream = new WritableStream<Uint8Array>({
		async write(chunk) {
			for (let offset = 0; offset < chunk.byteLength; offset += WRITE_SLICE_SIZE) {
				const slice = chunk.subarray(offset, offset + WRITE_SLICE_SIZE);
				await throttle?.consume(slice.byteLength);
				await handle.write(slice);
				onWritten(slice.byteLength);
			}
		},
		close,
		abort: close
	});

	return {
		stream,
		close,
		discard: async () => {
			await close();
			await fs.promises.rm(filePath, { force: true });
		}
	};
};
