export const roundStories = {
	adoptedScore: [
		"authorAlice",
		"Lantern Shoals ferry adds a second dawn crossing",
		"The harbour board approved a second paper ferry run at dawn. Commuters from the reed villages had petitioned for it all season.",
	],
	challengeFailed: [
		"authorAlice",
		"Lumen lock opened for six folded boats",
		"The register marks six arrivals with a blue square. A second page accounts for two boats missing from the first tally.",
	],
	frontPage: [
		"authorBob",
		"Lantern Shoals evacuates the reed villages ahead of a storm surge",
		"The harbour board ordered every reed village to move inland before the spring tide. Ferries are running through the night.",
	],
	routine: [
		"authorAlice",
		"Lantern Shoals library extends its Thursday hours",
		"The quay library will stay open an hour later on Thursdays. The change follows a request from the evening net menders.",
	],
	zeroScore: [
		"authorBob",
		"Lantern Shoals post office repaints its door the same blue",
		"The door of the quay post office received a fresh coat in its usual shade. No change to opening hours was announced.",
	],
	amended: [
		"authorAlice",
		"Tide clock on the Lantern Shoals quay ran eleven minutes fast",
		"Harbour pilots timed the quay clock against the lighthouse signal over three evenings. The keeper has asked for an independent reading.",
	],
	commit: [
		"authorBob",
		"Salt market on Lantern Shoals moves to the north jetty",
		"Stallholders will trade from the north jetty while the old boardwalk is relaid. The harbour office expects the work to last a month.",
	],
	reveal: [
		"authorAlice",
		"Lantern Shoals school launches a night tide survey",
		"Pupils will log water levels at the breakwater each evening. The survey replaces a ledger the harbour stopped keeping last year.",
	],
	proof: [
		"authorBob",
		"Kelp cooperative on Lantern Shoals elects a new warden",
		"Members chose the drying-rack foreman as warden by a show of hands. The outgoing warden will keep the seed archive.",
	],
	quorumFailure: [
		"authorAlice",
		"Lantern Shoals choir rehearses in the boathouse",
		"The choir moved its weekly practice to the boathouse while the hall roof dries. Rehearsals keep their usual evening slot.",
	],
	provenLeak: [
		"authorBob",
		"Breakwater lamps on Lantern Shoals switch to tide power",
		"Six lamps on the outer breakwater now run from a tide wheel. The harbour office reports the first full week without oil.",
	],
	admission: [
		"authorAlice",
		"Lantern Shoals ropewalk reopens after the winter storms",
		"The ropewalk resumed spinning after its roof beams were replaced. The first coils go to the ferry and the lifeboat crew.",
	],
	funding: [
		"authorBob",
		"Fishing fleet on Lantern Shoals agrees a spawning closure",
		"Skippers agreed to keep clear of the eastern shallows for four weeks. The closure begins at the next new moon.",
	],
	forfeiture: [
		"authorAlice",
		"Lantern Shoals lifeboat crew recruits four volunteers",
		"Four islanders completed the lifeboat crew's first swim test. Their training continues on the slipway each weekend.",
	],
	settled: [
		"authorBob",
		"Lantern Shoals council votes to dredge the inner channel",
		"The council approved dredging the inner channel before the autumn gales. Ferry captains say the shallows have cost them two sailings a week.",
	],
} as const;

export type RoundStory = keyof typeof roundStories;
/** The story whose contested level is appealed: its appeal jury round is keyed `appealRound`. */
export const appealedStory = "settled" satisfies RoundStory;
export const appealRound = "appeal";

/** Every drafted curator of a revealed round reports the value keyed by that round, in thousandths. */
export const reportThousandths = {
	adoptedScore: 720,
	challengeFailed: 810,
	frontPage: 910,
	routine: 230,
	zeroScore: 0,
	amended: 540,
	reveal: 610,
	proof: 470,
	provenLeak: 660,
	admission: 580,
	funding: 430,
	forfeiture: 350,
	settled: 400,
	[appealRound]: 650,
} as const satisfies Partial<Record<RoundStory | typeof appealRound, number>>;

/** Appeal positions in hundredths, each funded by one synthetic backer; `full` positions reach their target. */
export const appealPositions = {
	forfeiture: [{ backer: "backerKofi", proposalHundredths: 55, full: true }],
	settled: [
		{ backer: "backerKofi", proposalHundredths: 40, full: true },
		{ backer: "backerLina", proposalHundredths: 70, full: true },
	],
	admission: [{ backer: "backerLina", proposalHundredths: 85, full: false }],
	funding: [{ backer: "backerKofi", proposalHundredths: 30, full: false }],
	amended: [{ backer: "backerKofi", proposalHundredths: 60, full: false }],
} as const;
