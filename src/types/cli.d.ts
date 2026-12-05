export interface CliOptions {
	json?: boolean;
	password?: string;
	quiet?: boolean;
	speed?: number;
	userAgent?: string;
	verbose?: boolean;
}

export interface SizeFormatOptions {
	humanReadable?: boolean;
	si?: boolean;
}

export interface DownloadCommandOptions extends CliOptions, SizeFormatOptions {
	output: string;
}

export interface ListCommandOptions extends CliOptions, SizeFormatOptions {
	recursive: boolean;
}
