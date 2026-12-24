// The icon of the workflows, which Pi Roam does not have: a line from a start to an end.
import type { StepsIcon } from "@earendil-works/pi-roam/v1/web";
import type { ComponentProps } from "react";

/**
 * `conversion-path` of Material Symbols by Google, under the Apache License 2.0
 * (https://www.apache.org/licenses/LICENSE-2.0). As an icon of Pi Roam, it is hidden from a screen reader unless it has a
 * name.
 */
export function PathIcon({ size = 20, children, ...props }: ComponentProps<typeof StepsIcon>) {
	const named = props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined;

	return (
		<svg
			width={size}
			height={size}
			viewBox="0 -960 960 960"
			fill="currentColor"
			focusable="false"
			{...(named ? { role: "img" } : { "aria-hidden": true })}
			{...props}
		>
			<path d="M744-144q-41 0-72-24t-42-60H396q-55 0-93.5-38.5T264-360q0-55 38.5-93.5T396-492h120q34.65 0 59.33-24.75Q600-541.5 600-576.25t-24.67-59.25Q550.65-660 516-660H330q-11 36-42 60t-72 24q-50 0-85-35t-35-85q0-50 35-85t85-35q41 0 72 24t42 60h186q65 0 110.5 45.5T672-576q0 65-45.5 110.5T516-420H396q-24.75 0-42.37 17.68Q336-384.65 336-359.82q0 24.82 17.63 42.32Q371.25-300 396-300h234q11-36 42-60t72-24q50 0 85 35t35 85q0 50-35 85t-85 35ZM216-648q20.4 0 34.2-13.8Q264-675.6 264-696q0-20.4-13.8-34.2Q236.4-744 216-744q-20.4 0-34.2 13.8Q168-716.4 168-696q0 20.4 13.8 34.2Q195.6-648 216-648Z" />
			{children}
		</svg>
	);
}
