// Runs and Board in the left bar of the coding app, below Search, and what the lists of the app leave out.
import { ButtonLink } from "@earendil-works/elanor-react";
import { useLinks, useMessages, usePageView, ViewColumn2Icon } from "@earendil-works/pi-roam/v1/web";
import type { CodingRailRow, CodingRailSection } from "@earendil-works/pi-roam/v1/web/coding";
import type { ReactNode } from "react";
import { BoardKind, RunsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { thermoloopPlugin } from "../plugin.ts";
import { PathIcon } from "./icons.tsx";
import { asksPerson } from "./needs.tsx";
import { IN_CODING, runAt, useBoardPage, useRuns, useRunsPage } from "./pages.ts";
import styles from "./rail.module.css";

export const RAIL_BUTTONS: readonly CodingRailSection[] = [
	{ slot: "header", part: thermoloopPlugin.id("pages"), order: 3, component: PageButtons },
];

/**
 * An icon that takes the item of a list that has it out of sight, by a rule of `rail.module.css`. Pi Roam offers no way
 * to leave a place out of the left bar, or out of the choice of the project of a new chat.
 */
export function HiddenIcon() {
	return <span className={styles.hidden} />;
}

/** The two pages have their buttons. */
export const HIDDEN_ROWS: readonly CodingRailRow[] = [RunsKind, BoardKind].map(({ name }) => ({
	kind: name,
	icon: HiddenIcon,
}));

/** The two come at once, so none moves the other. */
function PageButtons() {
	const { t } = useMessages(messages);
	const page = useRunsPage();
	const board = useBoardPage();
	const links = useLinks();
	const waiting = useRuns()?.filter(asksPerson).length ?? 0;

	if (page === undefined || board === undefined) return null;

	return (
		<>
			<BarLink href={links.href(page, runAt(undefined))} thing={page.thing} icon={<PathIcon />}>
				{t("runs")}
				{waiting === 0 ? null : (
					<span aria-label={t("waiting", waiting)} className={styles.count} role="img">
						{waiting}
					</span>
				)}
			</BarLink>
			<BarLink href={links.href(board, IN_CODING)} thing={board.thing} icon={<ViewColumn2Icon />}>
				{t("board")}
			</BarLink>
		</>
	);
}

function BarLink({
	href,
	thing,
	icon,
	children,
}: {
	readonly href: string;
	readonly thing: string;
	readonly icon: ReactNode;
	readonly children: ReactNode;
}) {
	const view = usePageView();

	// The app keeps the focus while it shows a screen of its own over it, as the Inbox, whose piece starts with `~`.
	const shown =
		view.kind === "app" &&
		view.focus?.kind === "thing" &&
		view.focus.thing === thing &&
		view.piece[0]?.startsWith("~") !== true;

	return (
		<ButtonLink
			aria-current={shown ? "page" : undefined}
			className={styles.button}
			hierarchy="tertiary"
			href={href}
			iconStart={icon}
		>
			<span className={styles.label}>{children}</span>
		</ButtonLink>
	);
}
