/** Each status tone with the glyph that carries it without colour; the type derives from it. */
export const TONE_GLYPH = {
	neutral: "○",
	positive: "●",
	negative: "■",
	caution: "▲",
	info: "◆",
} as const;

export type Tone = keyof typeof TONE_GLYPH;

export const toneClass = (tone: Tone) => `tone--${tone}`;
