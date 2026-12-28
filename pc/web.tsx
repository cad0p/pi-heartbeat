/**
 * Pi Roam's page: what is armed in this chat, in one line under the message box as in the pi CLI's footer. A press
 * opens the list, with a cancel for each. /cancel-timer does what it does in the CLI; alone, it opens the list.
 */
import { Button } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
	type Access,
	ErrorLine,
	RowList,
	SheetFrame,
	useAction,
	useHeld,
	useMessages,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { composeFooterText } from "./footer.ts";
import { messages, pcTimersPlugin } from "./plugin.ts";
import { TimersRemote } from "./remote.ts";
import styles from "./web.module.css";
import { armedLine, CANCEL_COMMAND, cancelTarget, describeArmed, heartbeatLine, remaining } from "./words.ts";

const CHANGES = ["changes"] as const;
const SHEET = "timers";
/** How long the answer to /cancel-timer stands in the line's place. */
const SAID_MS = 5_000;

type Reader = Access<typeof TimersRemote, "read">;
type Stopper = Access<typeof TimersRemote, "stop">;
type List = Awaited<ReturnType<Reader["list"]>>;
type Cancel = Omit<Parameters<Stopper["cancel"]>[0], "conversation">;

/** pc-tenant's patch page-commands runs what a plugin puts here when a person sends its name. */
const TYPED = Symbol.for("pi.composer-commands");
type Typed = (args: string) => Promise<void>;
/** The chats this page shows. The patch doesn't say where a command was typed, so with two of them none is guessed. */
const chats = new Set<Typed>();

function takeName(): void {
	const page = globalThis as { [TYPED]?: Map<string, Typed> };
	page[TYPED] ??= new Map();
	page[TYPED].set(CANCEL_COMMAND.name, async (args) => {
		const [chat, another] = chats;
		if (chat === undefined) {
			throw new Error("The timers are not ready in this chat yet. Try again in a moment.");
		}
		if (another !== undefined) {
			throw new Error("Two chats are open here. Close one and send it again.");
		}
		await chat(args);
	});
}

function Part({ where: { session, conversation } }: ComposerButtonProps) {
	return session === undefined || conversation === undefined ? null : (
		<Held conversation={conversation} key={`${session}/${conversation}`} session={session} />
	);
}

function Held({ session, conversation }: { readonly session: SessionId; readonly conversation: ConversationKey }) {
	const hold = useHeld(TimersRemote, { session }, CHANGES);
	if (hold.kind !== "ready") return null;
	const { can, data } = hold.held;
	if (!can.read) return null;
	return <Timers changes={data.changes} conversation={conversation} reader={can.read} stopper={can.stop} />;
}

type TimersProps = {
	readonly conversation: ConversationKey;
	readonly reader: Reader;
	readonly stopper: Stopper | undefined;
	readonly changes: number;
};

function Timers({ conversation, reader, stopper, changes }: TimersProps) {
	const { t } = useMessages(messages);
	const { overlap: read } = useAction(reader);
	const { overlap: act, pending, error } = useAction(stopper);
	const sheet = useSheet();
	const { open } = sheet;
	/** What is armed, and how far the worker's clock is ahead of this page's. */
	const [list, setList] = useState<List & { readonly ahead: number }>();
	const [said, setSaid] = useState<string>();

	useEffect(() => {
		let current = true;
		void changes;
		void read((ctx) => reader.list({ conversation }, ctx)).then((result) => {
			if (current && result.kind === "done") setList({ ...result.value, ahead: result.value.now - Date.now() });
		});
		return () => {
			current = false;
		};
	}, [reader, conversation, changes, read]);

	useEffect(() => {
		if (said === undefined) return;
		const timer = setTimeout(() => setSaid(undefined), SAID_MS);
		return () => clearTimeout(timer);
	}, [said]);

	useEffect(() => {
		const typed: Typed = async (args) => {
			const target = cancelTarget(args);
			if (target.kind === "list") return open(SHEET);
			if (stopper === undefined) throw new Error(t("mayNot"));
			const id = target.kind === "timer" ? target.id : "";
			const result = await act((ctx) => stopper.cancel({ conversation, kind: target.kind, id }, ctx));
			if (result.kind === "failed") throw new Error(result.error);
			if (result.kind === "done") setSaid(result.value);
		};
		chats.add(typed);
		return () => {
			chats.delete(typed);
		};
	}, [stopper, conversation, act, open, t]);

	const timers = list?.timers ?? [];
	const heartbeat = list?.heartbeat;
	const now = useNow(timers.length > 0 || heartbeat !== undefined) + (list?.ahead ?? 0);
	const line = composeFooterText(
		[{ name: "timers", items: [...timers, ...(heartbeat ? [heartbeat] : [])] as never }],
		[{ name: "timers", describe: () => describeArmed({ heartbeat: heartbeat?.nextAt, timers }, now) }],
		{ nowMs: now, sessionId: "", sessionIds: [] },
	);
	const cancel = (what: Cancel) =>
		stopper && (
			<Button
				className={styles.cancel}
				disabled={pending}
				hierarchy="secondary"
				onClick={() => void act((ctx) => stopper.cancel({ conversation, ...what }, ctx))}
			>
				{t("cancel")}
			</Button>
		);
	return (
		<>
			{said !== undefined ? (
				<span className={styles.line} data-pc-timers-said="" role="status">
					{said}
				</span>
			) : line !== undefined ? (
				<button className={styles.line} data-pc-timers="" onClick={() => open(SHEET)} type="button">
					{line}
				</button>
			) : null}
			{sheet.isOpen(SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("kindTitle")}>
					{error === undefined ? null : <ErrorLine text={error} />}
					{line === undefined ? <p className={styles.none}>{armedLine([], undefined)}</p> : null}
					<RowList>
						{heartbeat === undefined ? null : (
							<ValueRow
								control={cancel({ kind: "heartbeat", id: "" })}
								description={<span className={styles.message}>{`${heartbeatLine(heartbeat)}\n${heartbeat.message}`}</span>}
								label={<span className={styles.label}>{`heartbeat ${remaining(heartbeat.nextAt, now)}`}</span>}
							/>
						)}
						{timers.map(({ id, dueAt, message }) => (
							<ValueRow
								control={cancel({ kind: "timer", id })}
								description={<span className={styles.message}>{message}</span>}
								key={id}
								label={<span className={styles.label}>{`${id} ${remaining(dueAt, now)}`}</span>}
							/>
						))}
					</RowList>
				</SheetFrame>
			) : null}
		</>
	);
}

/** This page's clock, again each second while something counts down. */
function useNow(counting: boolean): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!counting) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [counting]);
	return now;
}

/** `/cancel-timer` in the message box's `/` list. The space after a pick closes the list, as Pi Roam's own does. */
function Suggestion({ query, report }: TextSourceProps) {
	useEffect(() => {
		const { name, description } = CANCEL_COMMAND;
		const score = rankLabel(query, name);
		const items = score > 0 ? [{ key: name, label: name, hint: description, score, insert: `/${name} ` }] : [];
		report({ query, items, done: true });
	}, [query, report]);
	return null;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	// Before any chat is ready: a name nobody took goes to the model as a message.
	takeName();
	composerPart(self, { slot: "below", part: pcTimersPlugin.id("line"), component: Part });
	composerPart(self, {
		slot: "suggestions",
		part: pcTimersPlugin.id("cancel-timer"),
		trigger: { character: "/", position: "start" },
		completes: { kind: "text", title: messages.message("kindTitle"), source: Suggestion },
	});
});
