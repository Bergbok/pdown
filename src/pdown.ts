// Uint8Array base64/hex helpers are used throughout the Proton Drive SDK and are only native from Node.js 25
import 'core-js/proposals/array-buffer-base64';
import fs from 'fs';
import path from 'path';
import winston from 'winston';
import { TypedEmitter } from 'tiny-typed-emitter';
import { NodeType, ProtonDriveError, ValidationError } from '@protontech/drive-sdk';
import { createDriveClient } from './sdk.ts';
import { Throttle, availablePath, createFileSink, sanitizeFilename } from './files.ts';
import type { Logger } from 'winston';
import type { NodeEntity, ProtonDriveClient } from '@protontech/drive-sdk';

type PublicLinkClient = Awaited<ReturnType<ProtonDriveClient['experimental']['authURLAccess']>>;

interface Share {
	client: PublicLinkClient;
	root: NodeEntity;
	shareID: string;
}

interface ShareEntry {
	node: NodeEntity;
	/** sanitized path segments from the share root to the node, including its own name */
	segments: string[];
}

const shareIDRegex = /[A-Za-z0-9]+#[A-Za-z0-9]+/;

/** Proton API code returned for unknown share tokens */
const API_CODE_NOT_FOUND = 2501;

/** how often download progress events are emitted, in milliseconds */
const PROGRESS_INTERVAL = 250;

/** time span that the reported download speed is averaged over, in milliseconds */
const SPEED_WINDOW = 3000;

const collator = new Intl.Collator(undefined, { numeric: true });

const getName = (node: NodeEntity): string => {
	if (node.name.ok) return node.name.value;
	// invalid names still come with a displayable placeholder; undecryptable names do not.
	return node.name.error instanceof Error ? node.uid : node.name.error.name;
};

/** folders first, then by name - the order Proton Drive's web client shows by default */
const compareNodes = (a: NodeEntity, b: NodeEntity) => {
	const aIsFolder = a.type === NodeType.Folder;
	const bIsFolder = b.type === NodeType.Folder;
	if (aIsFolder !== bIsFolder) return aIsFolder ? -1 : 1;
	return collator.compare(getName(a), getName(b));
};

const getApiCode = (error: unknown): number | undefined =>
	error instanceof ProtonDriveError && 'code' in error && typeof error.code === 'number' ? error.code : undefined;

const withShareID = (shareID: string, error: unknown): Error => {
	const message = error instanceof Error ? error.message : String(error);
	if (message.startsWith(`[${shareID}]`)) return error as Error;
	return new Error(`[${shareID}] ${message}`, { cause: error });
};

export interface PDownOptions {
	/** folder that downloads are saved to, defaults to the current working directory */
	downloadPath?: string;
	logger?: Logger;
	/** limits download speed, in kilobytes per second */
	speed?: number;
	/** overrides the User-Agent header sent to Proton's API */
	userAgent?: string;
}

export interface ListResult {
	url: string;
	files: FileInfo;
}

export interface FileInfo {
	/** files contained in folder */
	children?: FileInfo[];
	/** MIME Type returned by Proton's API, `folder` for folders */
	mimeType: string;
	/** folder / filename, might not include a file extension */
	name: string;
	/** size in bytes, as claimed by the uploader */
	size?: number;
}

export interface PDownEvents {
	downloadcomplete: (event: { shareID: string }) => void;
	downloadprogress: (event: { shareID: string; filename: string; progress: number; size: number; speed?: number }) => void;
	downloadstart: (event: { shareID: string; filename: string; size: number }) => void;
	loadcomplete: () => void;
	loadstart: () => void;
}

export default class PDown extends TypedEmitter<PDownEvents> {
	private downloadPath: string;
	private logger: Logger;
	private speed?: number;
	private userAgent?: string;

	constructor(options: PDownOptions = {}) {
		super();
		this.downloadPath = path.resolve(options.downloadPath ?? process.cwd());
		this.logger = options.logger || winston.createLogger({ silent: true });
		this.speed = options.speed;
		this.userAgent = options.userAgent;
	}

	/** authenticates to a public link and resolves its root node, which is the shared file or folder */
	private async openShare(url: string, password?: string): Promise<Share> {
		const shareID = url.match(shareIDRegex)?.[0] ?? url;
		const drive = createDriveClient({ logger: this.logger, userAgent: this.userAgent });

		this.logger.debug(`[${shareID}] Fetching share info`);
		const info = await drive.experimental.getURLAccessInfo(url).catch((error: unknown) => {
			throw getApiCode(error) === API_CODE_NOT_FOUND ? new Error(`[${shareID}] Share not found or invalid URL`) : withShareID(shareID, error);
		});

		if (info.isLegacy) {
			throw new Error(`[${shareID}] Legacy share links are not supported`);
		}

		if (info.isCustomPasswordProtected && !password) {
			throw new Error(`[${shareID}] Permission Denied: no password provided`);
		}

		this.logger.debug(`[${shareID}] Authenticating${info.isCustomPasswordProtected ? ' with password' : ''}`);
		const client = await drive.experimental
			.authURLAccess(url, info.isCustomPasswordProtected ? password : undefined, true)
			.catch((error: unknown) => {
				// the API rejects the SRP proof when the password (custom one or the one in the URL fragment) is wrong.
				if (!(error instanceof ValidationError)) throw withShareID(shareID, error);
				throw info.isCustomPasswordProtected
					? new Error(`[${shareID}] Permission Denied: incorrect password`, { cause: error })
					: new Error(`[${shareID}] Share not found or invalid URL`, { cause: error });
			});

		const root = await client.getRootNode();
		this.logger.debug(`[${shareID}] Opened ${root.type} "${getName(root)}"`);
		return { client, root, shareID };
	}

	private async listChildren(share: Share, folder: NodeEntity): Promise<NodeEntity[]> {
		const uids = await Array.fromAsync(share.client.iterateFolderChildrenNodeUids(folder));
		const children: NodeEntity[] = [];

		for await (const node of share.client.iterateNodes(uids)) {
			if ('missingUid' in node) {
				this.logger.debug(`[${share.shareID}] Skipping missing node ${node.missingUid}`);
			} else if (!node.trashTime) {
				children.push(node);
			}
		}

		this.logger.debug(`[${share.shareID}] Found ${children.length} items in "${getName(folder)}"`);
		return children.sort(compareNodes);
	}

	private async describe(share: Share, node: NodeEntity, depth: number, recursive?: boolean): Promise<FileInfo> {
		if (node.type !== NodeType.Folder) {
			const size = node.activeRevision?.claimedSize;
			return {
				mimeType: node.mediaType ?? 'application/octet-stream',
				name: getName(node),
				...(size !== undefined && { size })
			};
		}

		const info: FileInfo = { mimeType: 'folder', name: getName(node) };
		if (depth === 0 || recursive) {
			info.children = [];
			for (const child of await this.listChildren(share, node)) {
				info.children.push(await this.describe(share, child, depth + 1, recursive));
			}
		}
		return info;
	}

	/** yields every node below `folder` depth-first, so folders always come before their contents */
	private async *walk(share: Share, folder: NodeEntity, parent: string[] = []): AsyncGenerator<ShareEntry> {
		for (const node of await this.listChildren(share, folder)) {
			const segments = [...parent, sanitizeFilename(getName(node))];
			yield { node, segments };
			if (node.type === NodeType.Folder) yield* this.walk(share, node, segments);
		}
	}

	private async download(share: Share): Promise<void> {
		const { shareID, root } = share;
		const isFolder = root.type === NodeType.Folder;
		const filename = getName(root);

		await fs.promises.mkdir(this.downloadPath, { recursive: true });
		const targetRoot = isFolder ? availablePath(this.downloadPath, sanitizeFilename(filename), true) : this.downloadPath;
		const entries = isFolder ? await Array.fromAsync(this.walk(share, root)) : [{ node: root, segments: [sanitizeFilename(filename)] }];
		const files = entries.filter(({ node }) => node.type !== NodeType.Folder);
		const size = files.reduce((total, { node }) => total + (node.activeRevision?.claimedSize ?? 0), 0);

		this.logger.debug(`[${shareID}] Downloading ${files.length} file(s), ${size} bytes to ${targetRoot}`);
		this.emit('downloadstart', { shareID, filename, size });

		const throttle = this.speed ? new Throttle(this.speed * 1000) : undefined;
		const samples: Array<{ time: number; progress: number }> = [];
		let completed = 0;
		let current = 0;
		let lastEmit = 0;

		const reportProgress = (force = false) => {
			const now = performance.now();
			if (!force && now - lastEmit < PROGRESS_INTERVAL) return;
			lastEmit = now;

			const progress = completed + current;
			samples.push({ time: now, progress });
			while (samples.length > 2 && now - samples[0].time > SPEED_WINDOW) samples.shift();
			const elapsed = now - samples[0].time;
			const speed = elapsed > 0 ? ((progress - samples[0].progress) / elapsed) * 1000 : undefined;

			this.emit('downloadprogress', { shareID, filename, progress: Math.min(progress, size), size: Math.max(size, progress), speed });
		};

		if (isFolder) {
			await fs.promises.mkdir(targetRoot);
			for (const { node, segments } of entries) {
				if (node.type === NodeType.Folder) await fs.promises.mkdir(path.join(targetRoot, ...segments));
			}
		}

		for (const { node, segments } of files) {
			const filePath = availablePath(path.join(targetRoot, ...segments.slice(0, -1)), segments.at(-1)!);
			this.logger.debug(`[${shareID}] Downloading ${filePath}`);

			let written = 0;
			const downloader = await share.client.getFileDownloader(node);
			const sink = await createFileSink(
				filePath,
				(bytes) => {
					written += bytes;
					// with a speed limit, progress follows the paced writes instead of the faster network reads.
					if (throttle) {
						current = written;
						reportProgress();
					}
				},
				throttle
			);

			try {
				const controller = downloader.downloadToStream(sink.stream, (downloaded) => {
					if (!throttle) {
						current = downloaded;
						reportProgress();
					}
				});
				await controller.completion();
				await sink.close();
			} catch (error) {
				await sink.discard();
				throw error;
			}

			completed += written;
			current = 0;
		}

		reportProgress(true);
		this.emit('downloadcomplete', { shareID });
	}

	public async dl(urls: Set<string>, password?: string): Promise<PromiseSettledResult<void>[]> {
		this.emit('loadstart');

		return await Promise.allSettled(
			[...urls].map(async (url) => {
				const shareID = url.match(shareIDRegex)?.[0] ?? url;
				try {
					const share = await this.openShare(url, password);
					this.emit('loadcomplete');
					await this.download(share);
				} catch (error) {
					throw withShareID(shareID, error);
				}
			})
		);
	}

	public async ls(urls: Set<string>, recursive?: boolean, password?: string): Promise<PromiseSettledResult<ListResult>[]> {
		this.emit('loadstart');

		const result = await Promise.allSettled(
			[...urls].map(async (url): Promise<ListResult> => {
				const shareID = url.match(shareIDRegex)?.[0] ?? url;
				try {
					const share = await this.openShare(url, password);
					return { url, files: await this.describe(share, share.root, 0, recursive) };
				} catch (error) {
					throw withShareID(shareID, error);
				}
			})
		);

		this.emit('loadcomplete');
		return result;
	}
}
