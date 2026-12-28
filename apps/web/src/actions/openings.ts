import {
	type Address,
	bytesToHex,
	formatUnits,
	type Hex,
	hexToBytes,
	isHex,
	size,
	zeroHash,
} from "viem";
import { report, reportDigits } from "./amounts.ts";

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
	if (!isHex(salt) || salt.length !== zeroHash.length)
		throw new Error("Invalid curator salt.");
	return { score: report(input), salt };
}
export function createOpening(input: string) {
	return opening(input, bytesToHex(random(size(zeroHash))));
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

async function encrypt(id: string, vote: Opening, key: CryptoKey) {
	const iv = random(ivBytes);
	const value = {
		score: formatUnits(BigInt(vote.score), reportDigits),
		salt: vote.salt,
	};
	opening(value.score, value.salt);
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
): Promise<Opening> {
	const bytes = await crypto.subtle.decrypt(
		parameters(id, new Uint8Array(hexToBytes(iv))),
		key,
		new Uint8Array(hexToBytes(ciphertext)),
	);
	const value = JSON.parse(new TextDecoder().decode(bytes));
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

export async function exportOpening(
	ref: OpeningRef,
	vote: Opening,
	passphrase: string,
) {
	const salt = random(backupSaltBytes);
	const envelope = await encrypt(
		openingId(ref),
		vote,
		await backupKey(passphrase, salt),
	);
	return JSON.stringify({
		format: databaseName,
		salt: bytesToHex(salt),
		...envelope,
	});
}
export async function importOpening(
	ref: OpeningRef,
	backup: string,
	passphrase: string,
) {
	try {
		const envelope = JSON.parse(backup);
		if (envelope?.format !== databaseName || !isHex(envelope.salt))
			throw new Error();
		const key = await backupKey(
			passphrase,
			new Uint8Array(hexToBytes(envelope.salt)),
		);
		return await decrypt(openingId(ref), envelope, key);
	} catch {
		throw new Error(
			"Cannot open this backup. Check the file, passphrase, account and round.",
		);
	}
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

export async function readOpening(ref: OpeningRef) {
	const id = openingId(ref);
	const record = await storage(id);
	if (record) return decrypt(id, record, record.key);
}

export async function saveOpening(ref: OpeningRef, vote: Opening) {
	const id = openingId(ref);
	const key = await crypto.subtle.generateKey(cipher, false, keyUsage);
	const envelope = await encrypt(id, vote, key);
	await storage(id, { ...envelope, key });
	const stored = await readOpening(ref);
	if (stored?.salt !== vote.salt || stored.score !== vote.score)
		throw new Error(
			"The opening could not be saved on this device. Do not commit.",
		);
}
