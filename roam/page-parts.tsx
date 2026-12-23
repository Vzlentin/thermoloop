// What the pages of Runs and Board have in common: the head with the button that makes something, and the empty page.
import { EmptyState, Heading } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import styles from "./page-parts.module.css";

export function PageHead({
	title,
	children,
	act,
}: {
	readonly title: string;
	readonly children?: ReactNode;
	readonly act: ReactNode;
}) {
	return (
		<header className={styles.head}>
			<Heading className={styles.title} level={1} size={3}>
				{title}
			</Heading>
			{children}
			<div className={styles.act}>{act}</div>
		</header>
	);
}

/** Says in one line what to do, with the button for it. */
export function Empty({
	title,
	text,
	act,
}: {
	readonly title: string;
	readonly text: string;
	readonly act: ReactNode;
}) {
	return (
		<EmptyState.Root>
			<EmptyState.Body>
				<EmptyState.Copy>
					<EmptyState.Title level={2}>{title}</EmptyState.Title>
					<EmptyState.Description>{text}</EmptyState.Description>
				</EmptyState.Copy>
				<EmptyState.Actions>{act}</EmptyState.Actions>
			</EmptyState.Body>
		</EmptyState.Root>
	);
}
