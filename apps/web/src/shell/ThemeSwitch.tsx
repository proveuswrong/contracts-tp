import { useEffect, useState } from "react";
import {
	applyTheme,
	storedPreference,
	THEME_PREFERENCE_LABEL,
	type ThemePreference,
} from "./theme.ts";

const OPTIONS = Object.entries(THEME_PREFERENCE_LABEL).map(
	([value, label]) => ({
		value: value as ThemePreference,
		label,
	}),
);

export function ThemeSwitch() {
	const [preference, setPreference] =
		useState<ThemePreference>(storedPreference);

	useEffect(() => applyTheme(preference), [preference]);

	return (
		<label className="theme-switch">
			<span>Theme</span>
			<select
				value={preference}
				onChange={(event) =>
					setPreference(event.target.value as ThemePreference)
				}
			>
				{OPTIONS.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</select>
		</label>
	);
}
