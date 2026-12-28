import { TONE_GLYPH, type Tone, toneClass } from "./Tone.ts";

export function StatusBadge({
	tone,
	label,
	detail,
}: {
	tone: Tone;
	label: string;
	detail?: string;
}) {
	return (
		<span className={`badge ${toneClass(tone)}`} title={detail}>
			<span className="badge__glyph" aria-hidden="true">
				{TONE_GLYPH[tone]}
			</span>
			{label}
		</span>
	);
}
