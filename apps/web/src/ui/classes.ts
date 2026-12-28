/** Joins the class names that apply, skipping the ones a condition switched off. */
export function classes(...names: (string | false | undefined)[]): string {
	return names.filter((name) => name).join(" ");
}
