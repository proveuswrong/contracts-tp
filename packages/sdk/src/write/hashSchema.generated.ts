export const hashSchema = {
	commitment: {
		fields: [
			{
				value:
					"0x6039ecfbcb35001fb1917237d41a4b25ad8f38db32cbaf2e45cce187e775e636",
				type: "bytes32",
			},
			{ value: null, type: "uint256" },
			{ name: "engine", type: "address" },
			{ name: "roundId", type: "uint256" },
			{ name: "curator", type: "address" },
			{ name: "reportThousandths", type: "uint16" },
			{ name: "salt", type: "bytes32" },
		],
	},
	leakSeal: {
		fields: [
			{
				value:
					"0x1299608fd0b2ed647888e10bc8c68f394afe9acbf7cfc5c69779dc80b80670ad",
				type: "bytes32",
			},
			{ value: null, type: "uint256" },
			{ name: "engine", type: "address" },
			{ name: "roundId", type: "uint256" },
			{ name: "accused", type: "address" },
			{ name: "reporter", type: "address" },
			{ name: "reportThousandths", type: "uint16" },
			{ name: "salt", type: "bytes32" },
			{ name: "sealNonce", type: "bytes32" },
		],
	},
} as const;
