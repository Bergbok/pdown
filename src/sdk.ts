import packageJSON from '../package.json' with { type: 'json' };
import { inspect } from 'util';
import { CryptoProxy } from '@protontech/crypto';
import { Api as CryptoApi } from '@protontech/crypto/proxy/endpoint/api.ts';
import { computeKeyPassword, generateKeySalt, getSrp } from '@protontech/crypto/srp';
import { MemoryCache, OpenPGPCryptoWithCryptoProxy, ProtonDriveClient } from '@protontech/drive-sdk';
import type { Logger } from 'winston';
import type {
	CachedCryptoMaterial,
	Logger as SDKLogger,
	MetricEvent,
	ProtonDriveAccount,
	ProtonDriveClientContructorParameters,
	ProtonDriveHTTPClient,
	ProtonDriveHTTPClientBlobRequest,
	ProtonDriveHTTPClientJsonRequest,
	ProtonDriveTelemetry
} from '@protontech/drive-sdk';

/** not re-exported from the SDK's entry point */
type SRPModule = ProtonDriveClientContructorParameters['srpModule'];

/**
 * identifies pdown to Proton as required by the SDK usage guidelines.
 *
 * @see https://github.com/ProtonDriveApps/sdk#operational-requirements
 */
export const APP_VERSION = `external-drive-pdown@${packageJSON.version}-stable`;

export interface DriveClientOptions {
	logger: Logger;
	userAgent?: string;
}

let openPGPCryptoModule: OpenPGPCryptoWithCryptoProxy | undefined;

/** the crypto proxy keeps its endpoint in module state, so it is set up once per process */
const getOpenPGPCryptoModule = () => {
	if (!openPGPCryptoModule) {
		CryptoApi.init({});
		CryptoProxy.setEndpoint(new CryptoApi(), (endpoint) => endpoint.clearKeyStore());
		openPGPCryptoModule = new OpenPGPCryptoWithCryptoProxy(CryptoProxy);
	}
	return openPGPCryptoModule;
};

class HTTPClient implements ProtonDriveHTTPClient {
	constructor(private readonly options: DriveClientOptions) {}

	async fetchJson(request: ProtonDriveHTTPClientJsonRequest): Promise<Response> {
		const headers = this.prepareHeaders(request.headers);
		let body = request.body;
		if (request.json !== undefined) {
			headers.set('Content-Type', 'application/json');
			body = JSON.stringify(request.json);
		}
		return this.fetch(request, headers, body);
	}

	async fetchBlob(request: ProtonDriveHTTPClientBlobRequest): Promise<Response> {
		return this.fetch(request, this.prepareHeaders(request.headers), request.body);
	}

	private prepareHeaders(headers: Headers): Headers {
		headers.set('x-pm-appversion', APP_VERSION);
		if (this.options.userAgent) headers.set('User-Agent', this.options.userAgent);
		return headers;
	}

	private async fetch(request: ProtonDriveHTTPClientJsonRequest, headers: Headers, body?: XMLHttpRequestBodyInit): Promise<Response> {
		const timeout = AbortSignal.timeout(request.timeoutMs);
		const response = await fetch(request.url, {
			method: request.method,
			headers,
			body: body as BodyInit | undefined,
			signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
		});
		this.options.logger.debug(`[sdk:http] ${request.method} ${request.url} -> ${response.status}`);
		return response;
	}
}

const noAccount = () => Promise.reject(new Error('pdown accesses public links anonymously'));

/** public links are accessed anonymously, so there are no own addresses and no sender keys to verify against */
const anonymousAccount: ProtonDriveAccount = {
	getOwnPrimaryAddress: noAccount,
	getOwnAddresses: noAccount,
	getOwnAddress: noAccount,
	hasProtonAccount: async () => false,
	getPublicKeys: async () => []
};

const srpModule: SRPModule = {
	getSrp: (version, modulus, serverEphemeral, salt, password) =>
		getSrp({ Version: version, Modulus: modulus, ServerEphemeral: serverEphemeral, Salt: salt }, { password }),
	getSrpVerifier: () => Promise.reject(new Error('Creating SRP verifiers is not supported')),
	computeKeyPassword,
	generateKeySalt
};

const formatSDKError = (error: unknown) => (error instanceof Error ? `: ${error.message}` : error === undefined ? '' : `: ${inspect(error)}`);

/** routes SDK logs to pdown's debug log; failures are surfaced to the user through rejected promises instead */
const createTelemetry = (logger: Logger): ProtonDriveTelemetry => ({
	getLogger: (name: string): SDKLogger => ({
		debug: (message) => logger.debug(`[sdk:${name}] ${message}`),
		info: (message) => logger.debug(`[sdk:${name}] ${message}`),
		warn: (message) => logger.debug(`[sdk:${name}] ${message}`),
		error: (message, error) => logger.debug(`[sdk:${name}] ${message}${formatSDKError(error)}`)
	}),
	recordMetric: (event: MetricEvent) => logger.debug(`[sdk:metric] ${event.eventName}`)
});

export const createDriveClient = (options: DriveClientOptions): ProtonDriveClient =>
	new ProtonDriveClient({
		httpClient: new HTTPClient(options),
		entitiesCache: new MemoryCache<string>(),
		cryptoCache: new MemoryCache<CachedCryptoMaterial>(),
		account: anonymousAccount,
		openPGPCryptoModule: getOpenPGPCryptoModule(),
		srpModule,
		telemetry: createTelemetry(options.logger)
	});
