/**
 * Pi Roam's page: what is armed in this chat, as rows for the block above the message box where a chat's agents stand
 * (cad0p/pi-subagents-tintinweb draws it). Where nothing draws them, one line under the message box as in the pi CLI's
 * footer; a press opens the list, with a cancel for each. /cancel-timer does what it does in the CLI; alone, it opens
 * the list.
 */
import { Button, Notice } from "@earendil-works/elanor-react";
import {
	defineFacet,
	type MessagesOf,
	type SessionId,
	Translations,
	type Translator,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
	type Access,
	createPortal,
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePressed, useShow, useShownAbove, type Wait } from "./above.ts";
import { composeFooterText } from "./footer.ts";
import { messages, pcTimersPlugin } from "./plugin.ts";
import { TimersRemote } from "./remote.ts";
import styles from "./web.module.css";
import { armedLine, CANCEL_COMMAND, cancelTarget, describeArmed, heartbeatLine, remaining } from "./words.ts";

const CHANGES = ["changes"] as const;
const SHEET = "timers";
/** How long the answer to /cancel-timer stands in the line's place. */
const SAID_MS = 5_000;
/** A cancel with no answer after this long is called off and says so: while its worker is replaced a call can wait for good. */
const ANSWER_MS = 10_000;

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
	const place = `${session}/${conversation}`;
	return <Timers changes={data.changes} conversation={conversation} place={place} reader={can.read} stopper={can.stop} />;
}

type TimersProps = {
	readonly conversation: ConversationKey;
	readonly reader: Reader;
	readonly stopper: Stopper | undefined;
	readonly changes: number;
	/** Which chat's block the rows go to. */
	readonly place: string;
};

function Timers({ conversation, reader, stopper, changes, place }: TimersProps) {
	const { t } = useMessages(messages);
	const { overlap: read } = useAction(reader);
	const { overlap: act, pending } = useAction(stopper);
	const sheet = useSheet();
	const { open } = sheet;
	/** What is armed, and how far the worker's clock is ahead of this page's. */
	const [list, setList] = useState<List & { readonly ahead: number }>();
	const [said, setSaid] = useState<string>();
	/** The rows whose cross was pressed, each until its answer is there; `why`: nothing changed. */
	const [presses, setPresses] = useState<Presses>({});
	/** Why the list's last cancel changed nothing. */
	const [refused, setRefused] = useState<string>();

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

	/** Cancels `what`: the worker's answer, or in words why nothing changed. */
	const ask = useCallback(
		async (what: Cancel): Promise<{ readonly answer: string } | { readonly why: string }> => {
			if (stopper === undefined) return { why: t("mayNot") };
			const late = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const result = await Promise.race([
				act((ctx) => stopper.cancel({ conversation, ...what }, withAbortSignal(late.signal, ctx))),
				new Promise<undefined>((resolve) => {
					timer = setTimeout(() => resolve(undefined), ANSWER_MS);
				}),
			]);
			clearTimeout(timer);
			if (result?.kind === "done") {
				// Off the page with the answer, also when the news of the change never comes.
				setList((before) => before && without(before, what));
				return { answer: result.value };
			}
			late.abort();
			return { why: result === undefined ? t("noAnswer") : t("couldNot", result.error) };
		},
		[stopper, conversation, act, t],
	);

	useEffect(() => {
		if (said === undefined) return;
		const timer = setTimeout(() => setSaid(undefined), SAID_MS);
		return () => clearTimeout(timer);
	}, [said]);

	useEffect(() => {
		const typed: Typed = async (args) => {
			const target = cancelTarget(args);
			if (target.kind === "list") return open(SHEET);
			const result = await ask({ kind: target.kind, id: target.kind === "timer" ? target.id : "" });
			if ("why" in result) throw new Error(result.why);
			setSaid(result.answer);
		};
		chats.add(typed);
		return () => {
			chats.delete(typed);
		};
	}, [ask, open]);

	const rows = useMemo(() => list && rowsOf(list, t, stopper !== undefined, presses), [list, stopper, t, presses]);
	useShow(place, rows);
	usePressed(place, (id) => {
		setPresses((before) => ({ ...before, [id]: {} }));
		const what: Cancel = id === HEARTBEAT ? { kind: "heartbeat", id: "" } : { kind: "timer", id: id.slice(TIMER.length) };
		void ask(what).then((result) =>
			setPresses(({ [id]: _, ...others }) => ("why" in result ? { ...others, [id]: { why: result.why } } : others)),
		);
	});
	const above = useShownAbove(place);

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
				onClick={() => {
					setRefused(undefined);
					void ask(what).then((result) => setRefused("why" in result ? result.why : undefined));
				}}
			>
				{t("cancel")}
			</Button>
		);
	return (
		<>
			{said !== undefined && above ? (
				createPortal(
					<Notice.Root className={styles.said} data-pc-timers-said="" live semantic="information">
						<Notice.Title>{said}</Notice.Title>
					</Notice.Root>,
					document.body,
				)
			) : said !== undefined ? (
				<span className={styles.line} data-pc-timers-said="" role="status">
					{said}
				</span>
			) : line !== undefined && !above ? (
				<button className={styles.line} data-pc-timers="" onClick={() => open(SHEET)} type="button">
					{line}
				</button>
			) : null}
			{sheet.isOpen(SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("kindTitle")}>
					{refused === undefined ? null : <ErrorLine text={refused} />}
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

function without(list: List & { readonly ahead: number }, { kind, id }: Cancel): List & { readonly ahead: number } {
	return {
		...list,
		timers: kind === "heartbeat" ? list.timers : list.timers.filter((timer) => kind === "timer" && timer.id !== id),
		heartbeat: kind === "timer" ? list.heartbeat : undefined,
	};
}

/** By row. */
type Presses = Readonly<Partial<Record<string, { readonly why?: string }>>>;

const HEARTBEAT = "heartbeat";
/** Before a timer's own id, which could be "heartbeat" too. */
const TIMER = "timer:";

/** The next timer first; the heartbeat keeps its place under them, so its beats move no row. */
function rowsOf(
	{ timers, heartbeat, ahead }: List & { readonly ahead: number },
	t: Translator<typeof messages.namespace, MessagesOf<typeof messages>>,
	may: boolean,
	presses: Presses,
): readonly Wait[] {
	const cross = (id: string, words: string) => ({
		id,
		cancel: may ? words : null,
		pending: presses[id] !== undefined && presses[id].why === undefined,
		refused: presses[id]?.why ?? null,
	});
	const rows: Wait[] = timers
		.toSorted((a, b) => a.dueAt - b.dueAt)
		.map(({ id, dueAt, message }) => ({
			...cross(TIMER + id, t("cancelTimer")),
			kind: "timer",
			name: t("timer"),
			names: t("timers"),
			icon: "timer",
			title: message,
			note: t("wakes"),
			dueAt: dueAt - ahead,
		}));
	if (heartbeat !== undefined) {
		rows.push({
			...cross(HEARTBEAT, t("stopHeartbeat")),
			kind: "heartbeat",
			name: t("heartbeat"),
			names: t("heartbeats"),
			icon: "heartbeat",
			title: heartbeat.message,
			note: t("every", remaining(heartbeat.intervalSeconds * 1000, 0)),
			dueAt: heartbeat.nextAt - ahead,
		});
	}
	return rows;
}

/** This page's clock, drawn again each second while something counts down. */
function useNow(counting: boolean): number {
	const [, tick] = useState(0);
	useEffect(() => {
		if (!counting) return;
		const timer = setInterval(() => tick((count) => count + 1), 1_000);
		return () => clearInterval(timer);
	}, [counting]);
	return Date.now();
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
