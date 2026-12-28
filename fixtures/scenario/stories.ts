import { roundStories } from "./rounds.ts";

export const tideClockCorrection = {
	headline: "Tide clock on the Lantern Shoals quay ran seven minutes fast",
	summary:
		"An independent reading against the lighthouse signal puts the drift at seven minutes. The earlier figure counted the signal's own four-minute delay.",
};

export const stories = {
	...roundStories,
	withdrawn: [
		"authorAlice",
		"Glassfin ferry timetable lists two moonrise runs",
		"An early timetable on the paper pier shows a second crossing. The harbour office has recalled that edition.",
	],
	timeout: [
		"authorBob",
		"Thirteen cloud bells sounded at the paper harbour",
		"The watch log counts thirteen strokes across the floating piers. The final three marks appear on a loose page.",
	],
	debunked: [
		"authorBob",
		"All nine windmills on Thread Island turned at dusk",
		"A preliminary sketch shows all nine sails in motion. The witness drew the scene from the western ridge.",
	],
	nonFalsifiable: [
		"authorAlice",
		"The Echo Arch holds the perfect amount of wonder",
		"A guest book describes the effect of walking beneath the arch. Its entries offer impressions rather than a measure of wonder.",
	],
	underDispute: [
		"authorBob",
		"Five lantern barges docked at the floating library",
		"Five seals appear on the landing sheet. Two bear the same imprint and the return ledger is still being counted.",
	],
	withdrawalPending: [
		"authorAlice",
		"Night gardeners sowed eight rows of silver reeds",
		"A planting card credits the night shift with eight rows. The garden desk has requested a recount before its next issue.",
	],
	pendingEdit: [
		"authorBob",
		"Tideglass pier recorded four green flashes",
		"The keeper logged four pulses on the tide dial. A second observer has supplied a more precise time for the final flash.",
	],
	noAssessment: [
		"authorAlice",
		"Three origami trams reached the hilltop loop",
		"The last of the three paper trams reached the summit before the wind changed. All three tickets carry the summit stamp.",
	],
	budgetPaused: [
		"authorBob",
		"Route L7 added two kite lifts at Coil Junction",
		"Inspectors recorded two working lifts on the floating tram route. The count excludes the spare frame stored below the platform.",
	],
} as const;

export const objections = {
	challengeFailed:
		"The first sheet only lists four folded boats. Did the final two enter through another lock?",
	debunked:
		"The final mill log shows that two sails were tied down for the entire evening.",
	nonFalsifiable:
		"No observation could distinguish perfect wonder from imperfect wonder. The guest book supplies no test.",
	underDispute:
		"Two mooring seals match. The same vessel may have been counted twice.",
	queued:
		"The return ledger puts a barge at a different quay during the count.",
	timeout:
		"The bell register lacks a countersignature on the loose page. Only ten strokes appear on the bound sheet.",
};

export const lacksCriteria = (
	key: keyof typeof stories | keyof typeof objections,
) => key === "nonFalsifiable";
export const reasonFor = (key: keyof typeof objections) =>
	lacksCriteria(key) ? "NonFalsifiable" : "Debunking";
export const decisions = {
	challengeFailed: "ChallengeFailed",
	debunked: "Debunked",
	nonFalsifiable: "Debunked",
} as const;
