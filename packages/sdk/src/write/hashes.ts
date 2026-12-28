import {
	type AbiParameter,
	type AbiParameterToPrimitiveType,
	encodeAbiParameters,
	keccak256,
} from "viem";
import { hashSchema } from "./hashSchema.generated.ts";

type Encoding = (typeof hashSchema)[keyof typeof hashSchema];
type Input<T extends Encoding> = { chainId: number } & {
	[Field in Extract<
		T["fields"][number],
		{ name: string }
	> as Field["name"]]: AbiParameterToPrimitiveType<Field>;
};

function hash<T extends Encoding>(schema: T, input: Input<T>) {
	const params: readonly AbiParameter[] = schema.fields;
	const values = schema.fields.map((field) =>
		"value" in field
			? (field.value ?? BigInt(input.chainId))
			: input[field.name as keyof Input<T>],
	);
	return keccak256(encodeAbiParameters(params, values));
}

export function computeCommitmentHash(
	input: Input<typeof hashSchema.commitment>,
) {
	return hash(hashSchema.commitment, input);
}

export function computeLeakSealHash(input: Input<typeof hashSchema.leakSeal>) {
	return hash(hashSchema.leakSeal, input);
}
