import {
	computeLeakSealHash,
	type DeploymentConfig,
	prepareRegisterSealedLeak,
} from "@truth-post/sdk";
import {
	type Address,
	bytesToHex,
	formatUnits,
	type Hex,
	hexToBytes,
	isHex,
} from "viem";
import { report, reportDigits } from "./amounts.ts";
import { hashBytes, isHashInput } from "./input.ts";

export type OpeningRef = {
	deploymentId: string;
	roundId: bigint;
	account: Address;
	commitment: Hex;
};
export function openingId(ref: OpeningRef) {
	return JSON.stringify([
		ref.deploymentId,
		ref.roundId.toString(),
		ref.account.toLowerCase(),
		ref.commitment.toLowerCase(),
	]);
}

const random = (length: number) =>
	crypto.getRandomValues(new Uint8Array(length));
function opening(input: string, salt: unknown) {
	if (!isHashInput(salt)) throw new Error("Invalid curator salt.");
	return { score: report(input), salt };
}
export function createOpening(input: string) {
	return opening(input, bytesToHex(random(hashBytes)));
}
export type Opening = ReturnType<typeof createOpening>;

const cipher = { name: "AES-GCM", length: 256 };
const ivBytes = 12;
const backupSaltBytes = 16;
const backupIterations = 600_000;
const backupDerivation = "PBKDF2";
const keyUsage: KeyUsage[] = ["encrypt", "decrypt"];
const minimumPassphraseLength = 12;
const encoder = new TextEncoder();
const recordStore = "openings";
const databaseName = "truth-post:curator:v1";

function parameters(id: string, iv: Uint8Array<ArrayBuffer>) {
	return { ...cipher, iv, additionalData: encoder.encode(id) };
}

function serialized(vote: Opening) {
	const value = {
		score: formatUnits(BigInt(vote.score), reportDigits),
		salt: vote.salt,
	};
	opening(value.score, value.salt);
	return value;
}

type Secret = ReturnType<typeof serialized> | { nonce: Hex };
async function encrypt(id: string, value: Secret, key: CryptoKey) {
	const iv = random(ivBytes);
	const ciphertext = await crypto.subtle.encrypt(
		parameters(id, iv),
		key,
		encoder.encode(JSON.stringify(value)),
	);
	return {
		iv: bytesToHex(iv),
		ciphertext: bytesToHex(new Uint8Array(ciphertext)),
	};
}

type Envelope = Awaited<ReturnType<typeof encrypt>>;

async function decrypt(
	id: string,
	{ iv, ciphertext }: Envelope,
	key: CryptoKey,
) {
	const bytes = await crypto.subtle.decrypt(
		parameters(id, new Uint8Array(hexToBytes(iv))),
		key,
		new Uint8Array(hexToBytes(ciphertext)),
	);
	return JSON.parse(new TextDecoder().decode(bytes)) as Secret;
}

function asVote(value: Secret) {
	if (!("score" in value)) throw new Error("Invalid ballot backup.");
	return opening(value.score, value.salt);
}

async function backupKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
	if (passphrase.trim().length < minimumPassphraseLength)
		throw new Error(
			`Use a private backup passphrase of at least ${minimumPassphraseLength} characters.`,
		);
	const material = await crypto.subtle.importKey(
		"raw",
		encoder.encode(passphrase),
		backupDerivation,
		false,
		["deriveKey"],
	);
	return crypto.subtle.deriveKey(
		{
			name: backupDerivation,
			hash: "SHA-256",
			salt,
			iterations: backupIterations,
		},
		material,
		cipher,
		false,
		keyUsage,
	);
}

async function exportSecret(id: string, secret: Secret, passphrase: string) {
	const salt = random(backupSaltBytes);
	const envelope = await encrypt(id, secret, await backupKey(passphrase, salt));
	return JSON.stringify({
		format: databaseName,
		salt: bytesToHex(salt),
		...envelope,
	});
}
async function importSecret<T>(
	id: string,
	backup: string,
	passphrase: string,
	parse: (value: Secret) => T,
) {
	try {
		const envelope = JSON.parse(backup);
		if (envelope?.format !== databaseName || !isHex(envelope.salt))
			throw new Error();
		const key = await backupKey(
			passphrase,
			new Uint8Array(hexToBytes(envelope.salt)),
		);
		return parse(await decrypt(id, envelope, key));
	} catch {
		throw new Error(
			"Cannot open this backup. Check the file, passphrase, account and round.",
		);
	}
}

export async function exportOpening(
	ref: OpeningRef,
	vote: Opening,
	passphrase: string,
) {
	return exportSecret(openingId(ref), serialized(vote), passphrase);
}

export async function importOpening(
	ref: OpeningRef,
	backup: string,
	passphrase: string,
) {
	return importSecret(openingId(ref), backup, passphrase, asVote);
}

type RecordValue = Envelope & { key: CryptoKey };

function openStore() {
	return new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(databaseName);
		request.onupgradeneeded = () =>
			request.result.createObjectStore(recordStore);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
	});
}

async function storage(id: string, write?: RecordValue) {
	const db = await openStore();
	try {
		return await new Promise<RecordValue | undefined>((resolve, reject) => {
			const transaction = db.transaction(
				recordStore,
				write ? "readwrite" : "readonly",
				{ durability: "strict" },
			);
			const store = transaction.objectStore(recordStore);
			const request = store.get(id);
			request.onsuccess = () => {
				if (write && request.result === undefined) store.add(write, id);
			};
			transaction.oncomplete = () => resolve(request.result);
			transaction.onabort = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}

async function readSecret(id: string) {
	const record = await storage(id);
	if (record) return decrypt(id, record, record.key);
}

async function saveSecret(id: string, value: Secret) {
	const key = await crypto.subtle.generateKey(cipher, false, keyUsage);
	const envelope = await encrypt(id, value, key);
	await storage(id, { ...envelope, key });
}

export async function readOpening(ref: OpeningRef) {
	const stored = await readSecret(openingId(ref));
	if (stored) return asVote(stored);
}

export async function saveOpening(ref: OpeningRef, vote: Opening) {
	await saveSecret(openingId(ref), serialized(vote));
	const stored = await readOpening(ref);
	if (stored?.salt !== vote.salt || stored.score !== vote.score)
		throw new Error(
			"The opening could not be saved on this device. Do not commit.",
		);
}

type SealRound = Pick<OpeningRef, "deploymentId" | "roundId">;
type SealIdentifier = { accused: Address; seal: Hex };
export type SealRef = SealRound & SealIdentifier;

function sealPrefix({ deploymentId, roundId }: SealRound) {
	return `${JSON.stringify(["seal", deploymentId, String(roundId)])}:`;
}

function nonceId(ref: SealRef) {
	const id: SealIdentifier = {
		accused: ref.accused.toLowerCase() as Address,
		seal: ref.seal.toLowerCase() as Hex,
	};
	return sealPrefix(ref) + JSON.stringify(id);
}

export async function localSeals(round: SealRound): Promise<SealRef[]> {
	const prefix = sealPrefix(round);
	const db = await openStore();
	try {
		const store = db.transaction(recordStore).objectStore(recordStore);
		const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
		const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
			const request = store.getAllKeys(range);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return keys.map((key) => {
			const id: SealIdentifier = JSON.parse(String(key).slice(prefix.length));
			return { ...id, ...round };
		});
	} finally {
		db.close();
	}
}

function asNonce(value: Secret) {
	if (!("nonce" in value) || !isHashInput(value.nonce))
		throw new Error("Invalid seal nonce.");
	return value.nonce;
}
export async function readNonce(ref: SealRef) {
	const stored = await readSecret(nonceId(ref));
	if (stored) return asNonce(stored);
	throw new Error(
		"No nonce found for that seal and curator. Check the address or restore a backup.",
	);
}
type SealBackup = Pick<SealRef, "seal"> & { backup: string };
export async function exportNonce(ref: SealRef, passphrase: string) {
	const backup = await exportSecret(
		nonceId(ref),
		{ nonce: await readNonce(ref) },
		passphrase,
	);
	return JSON.stringify({ seal: ref.seal, backup } satisfies SealBackup);
}

type SealInput = {
	deployment: DeploymentConfig;
	roundId: bigint;
	accused: Address;
	reporter: Address;
	reportThousandths: number;
	salt: Hex;
};
function sealFor(input: SealInput, sealNonce: Hex) {
	const { deployment, roundId, accused } = input;
	const seal = computeLeakSealHash({
		...input,
		chainId: deployment.chainId,
		engine: deployment.addresses.relevanceEngine,
		sealNonce,
	});
	return { deploymentId: deployment.deploymentId, roundId, accused, seal };
}

export async function recoverNonce(
	input: SealInput,
	{
		selected,
		manual,
		backup,
		passphrase,
	}: { selected: string; manual: string; backup: string; passphrase: string },
) {
	const requiredSources = 1;
	if ([selected, manual, backup].filter(Boolean).length !== requiredSources)
		throw new Error(
			"Choose exactly one local seal, backup file or manual nonce.",
		);
	if (manual) {
		const sealNonce = asNonce({ nonce: manual as Hex });
		return { sealNonce, ref: sealFor(input, sealNonce) };
	}
	const file: SealBackup | undefined = backup ? JSON.parse(backup) : undefined;
	const seal = file?.seal ?? selected;
	if (!isHashInput(seal))
		throw new Error("Invalid seal. Check the selected file.");
	const ref = {
		deploymentId: input.deployment.deploymentId,
		roundId: input.roundId,
		accused: input.accused,
		seal,
	};
	const sealNonce = file
		? await importSecret(nonceId(ref), file.backup, passphrase, asNonce)
		: await readNonce(ref);
	if (sealFor(input, sealNonce).seal !== seal)
		throw new Error("The reporter and leaked opening do not match this seal.");
	return { sealNonce, ref };
}
export async function prepareSealedReport(input: SealInput) {
	const nonce = bytesToHex(random(hashBytes));
	const ref = sealFor(input, nonce);
	await saveSecret(nonceId(ref), { nonce });
	if ((await readNonce(ref)) !== nonce)
		throw new Error(
			"Cannot save the secret nonce. Do not register this report.",
		);
	const call = prepareRegisterSealedLeak({
		deployment: input.deployment,
		...ref,
	});
	return { call, ref };
}
