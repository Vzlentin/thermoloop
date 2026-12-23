// How a person starts a workflow, from a card or without one: the project, the workflow, and the button. A new project
// comes from the dialog of Pi Roam.
import { Button, Dropdown, Field, IconButton, Text, TextArea } from "@earendil-works/elanor-react";
import { type Context, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	AddThing,
	ErrorLine,
	ExpandMoreIcon,
	Menu,
	type ThingViewProps,
	useAction,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { CARD_CHARS, FIRST_WORKFLOW, type Offer, type RunsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { type Projects, useProjects, usePi, useRuns } from "./pages.ts";
import styles from "./start.module.css";

type Action = ReturnType<typeof useAction>;

/** What can say which workflows take a text in a project: the board, and the list of the runs. */
type Workflows = Parameters<typeof useAction>[0] & {
	workflows(input: { project: WorkspaceId }, ctx: Context): Promise<readonly Offer[]>;
};

type Start = {
	readonly action: Action;
	readonly primary?: boolean;
	readonly disabled?: boolean;
	start(workflow: string, project: WorkspaceId, ctx: Context): Promise<unknown>;
};

export function Failure({ action: { error } }: { readonly action: Action }) {
	return error === undefined ? null : <ErrorLine text={error} />;
}

/** Starts the first workflow, or one that the person chooses. Without a project it asks for one, and then starts. */
export function StartButton({
	project,
	write,
	children,
	...how
}: Start & {
	readonly project: WorkspaceId | undefined;
	readonly write: Workflows;
	/** What the button says. */
	readonly children: ReactNode;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();

	if (project === undefined) return <StartIn {...how}>{children}</StartIn>;
	const { action, disabled = false, start } = how;
	const go = (workflow: string) => void action.run((ctx) => start(workflow, project, ctx));

	return (
		<span className={styles.start}>
			<Button {...looksOf(how)} onClick={() => go(FIRST_WORKFLOW)}>
				{children}
			</Button>
			<Menu.Root popup={popup}>
				<Menu.Trigger render={<IconButton aria-label={t("startWith")} disabled={disabled} />}>
					<ExpandMoreIcon />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner align="end" sideOffset={4}>
						<Menu.Popup className={styles.offers}>
							<Offers project={project} write={write} go={go} />
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</span>
	);
}

function looksOf({ action, primary = false, disabled = false }: Start) {
	return {
		density: primary ? "default" : "compact",
		hierarchy: primary ? "primary" : "secondary",
		pending: action.pending,
		disabled,
	} as const;
}

/** Asks for the project, and starts the first workflow there. */
function StartIn({ children, ...how }: Start & { readonly children: ReactNode }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const projects = useProjects();
	const { action, start } = how;
	const go = (project: WorkspaceId) => void action.run((ctx) => start(FIRST_WORKFLOW, project, ctx));
	const { make, dialog } = useNewProject(go);

	return (
		<>
			<Menu.Root popup={popup}>
				<Menu.Trigger render={<Button {...looksOf(how)} />}>{children}</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner align="end" sideOffset={4}>
						<Menu.Popup className={styles.offers}>
							<Menu.Group>
								<Menu.GroupLabel>{t("chooseProject")}</Menu.GroupLabel>
								{projects.map(({ project, name }) => (
									<Menu.Item key={project} onClick={() => go(project)}>
										{name}
									</Menu.Item>
								))}
							</Menu.Group>
							<Menu.Item icon={<AddIcon />} onClick={make}>
								{t("newProject")}
							</Menu.Item>
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
			{dialog}
		</>
	);
}

/** The dialog of Pi Roam that makes a project, which `make` opens. */
function useNewProject(made: (project: WorkspaceId) => void) {
	const pi = usePi();
	const [making, setMaking] = useState(false);

	return {
		make: () => setMaking(true),
		dialog:
			making && pi !== undefined ? (
				<AddThing
					start={{ kind: Project.name }}
					workspace={pi}
					onAdded={(added) => {
						setMaking(false);
						if (added.kind === "workspace") made(added.workspace);
					}}
					onClose={() => setMaking(false)}
				/>
			) : null,
	};
}

/** The workflows that take a text in `project`, read once the menu opens. */
function Offers({
	project,
	write,
	go,
}: {
	readonly project: WorkspaceId;
	readonly write: Workflows;
	go(workflow: string): void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(write);
	const read = useEffectEvent(() => overlap((ctx) => write.workflows({ project }, ctx)));
	const [answer, setAnswer] = useState<Awaited<ReturnType<typeof read>>>();

	useEffect(() => {
		void read().then(setAnswer);
	}, [project]);

	if (answer === undefined) return <Text>{t("startLoading")}</Text>;

	if (answer.kind === "failed") return <ErrorLine text={answer.error} />;

	return answer.value.map(({ name, description }) => (
		<Menu.Item key={name} onClick={() => go(name)}>
			<span className={styles.offer}>
				{name}
				<span className={styles.offerText}>{description}</span>
			</span>
		</Menu.Item>
	));
}

/** The item of a list of projects that makes a new one. */
const NEW = "new";

/** The project of a card, which is `optional`, or of a run. Null is none. */
export function ProjectChoice({
	optional = false,
	projects,
	value,
	onChange,
}: {
	readonly optional?: boolean;
	readonly projects: Projects;
	readonly value: WorkspaceId | null;
	onChange(next: WorkspaceId | null): void;
}) {
	const { t } = useMessages(messages);
	const { make, dialog } = useNewProject(onChange);
	const items = [
		...itemsOf(projects),
		...(optional ? [{ value: null, label: t("noProject") }] : []),
		{ value: NEW, label: t("newProject") } as const,
	];

	return (
		<>
			<Choice<WorkspaceId | typeof NEW | null>
				label={t("cardProject")}
				items={items}
				value={value}
				onChange={(next) => (next === NEW ? make() : onChange(next))}
			/>
			{dialog}
		</>
	);
}

export const itemsOf = (projects: Projects) => projects.map(({ project, name }) => ({ value: project, label: name }));

/** A list that shows its label above it, or tells it to a screen reader alone. */
export function Choice<Value extends string | null>({
	label,
	bare = false,
	items,
	value,
	onChange,
}: {
	readonly label: string;
	readonly bare?: boolean;
	readonly items: readonly { readonly value: Value; readonly label: string }[];
	readonly value: Value;
	onChange(next: Value): void;
}) {
	const { t } = useMessages(messages);

	return (
		// SAFETY: without a button that clears it, the next value is the one of an item.
		<Dropdown.Root items={items} value={value} onValueChange={(next) => onChange(next as Value)}>
			{bare ? null : <Dropdown.Label>{label}</Dropdown.Label>}
			<Dropdown.Trigger {...(bare ? { "aria-label": label } : {})}>
				<Dropdown.Value placeholder={t("chooseProject")} />
				<Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

/** Starts a run without a card. `open` gets its key. */
export function RunForm({
	write,
	open,
	close,
}: {
	readonly write: NonNullable<ThingViewProps<typeof RunsKind>["held"]["can"]["write"]>;
	open(key: string): void;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(write);
	const projects = useProjects();
	const runs = useRuns();
	const [id] = useState(uuidv7);
	const [draft, setDraft] = useState("");
	const [picked, setPicked] = useState<WorkspaceId | null>(null);
	const text = draft.trim();
	const last = runs?.find(({ place }) => projects.some(({ project }) => project === place))?.place;
	const recent = projects.toSorted((a, b) => Number(b.project === last) - Number(a.project === last));
	const project = picked ?? recent[0]?.project;

	return (
		<div className={styles.form}>
			<Field.Root>
				<Field.Label>{t("runText")}</Field.Label>
				<TextArea autoFocus maxLength={CARD_CHARS.text} rows={8} value={draft} onValueChange={setDraft} />
				<Field.Description>{t("runTextHint")}</Field.Description>
			</Field.Root>
			<ProjectChoice projects={recent} value={project ?? null} onChange={setPicked} />
			<Failure action={action} />
			<div className={styles.formEnd}>
				<Button hierarchy="tertiary" onClick={close}>
					{t("cancel")}
				</Button>
				<StartButton
					primary
					action={action}
					disabled={text === ""}
					project={project}
					start={async (workflow, project, ctx) => open(await write.start({ id, text, project, workflow }, ctx))}
					write={write}
				>
					{t("start")}
				</StartButton>
			</div>
		</div>
	);
}
