/**
 * The block above the message box, where a chat's agents stand: what this plugin hands over to be drawn there. Data
 * only, in places every plugin on the page shares by name, each per "<session>/<conversation>", so that neither side
 * needs the other. The same words stand in cad0p/pi-subagents-tintinweb, roam/waits.tsx, which draws the rows.
 */
import { plugin, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";

/** One row. The rows of one `kind` fold to one count: `name` for one, `names` for more. */
export type Wait = {
	readonly id: string;
	readonly kind: string;
	readonly name: string;
	readonly names: string;
	readonly icon: "timer" | "heartbeat";
	readonly title: string;
	/** What happens then, beside the time. */
	readonly note: string;
	/** By this page's clock. */
	readonly dueAt: number;
	/** What the cross does, in words; null: this person may not. */
	readonly cancel: string | null;
	/** A press on the cross is on its way. */
	readonly pending: boolean;
	/** Why the last press on the cross changed nothing. */
	readonly refused: string | null;
};

const OWNER = "pc.timers";
const background = plugin("pc.background");
const Rows = background.pageSlot<{ readonly [owner: string]: readonly Wait[] }>("rows", { initial: {} });
const Pressed = background.pageSlot<{ readonly owner: string; readonly id: string } | null>("pressed", { initial: null });
const Drawn = background.pageSlot<boolean>("drawn", { initial: false });

/** Whether the rows are drawn above, so that no line is needed below. */
export function useShownAbove(place: string): boolean {
	const [drawn] = usePageSlot(Drawn, place);
	return drawn;
}

/** Hands `rows` over while the chat is on the page. */
export function useShow(place: string, rows: readonly Wait[] | undefined): void {
	const [all, setAll] = usePageSlot(Rows, place);
	// With the same chat on the page twice, the one that stays puts them back.
	const there = OWNER in all;
	useEffect(() => {
		if (rows !== undefined && !there) setAll((before) => ({ ...before, [OWNER]: rows }));
	}, [rows, there, setAll]);
	useEffect(() => {
		if (rows === undefined) return;
		setAll((before) => ({ ...before, [OWNER]: rows }));
		return () => setAll(({ [OWNER]: ours, ...others }) => (ours === undefined || ours === rows ? others : { ...others, [OWNER]: ours }));
	}, [rows, setAll]);
}

/** Calls `act` with the row whose cross was pressed, once, however often the chat is on the page. */
export function usePressed(place: string, act: (id: string) => void): void {
	const [pressed, setPressed] = usePageSlot(Pressed, place);
	useEffect(() => {
		if (pressed?.owner !== OWNER) return;
		let taken = false;
		setPressed((now) => {
			taken = now === pressed;
			return taken ? null : now;
		});
		if (taken) act(pressed.id);
	});
}
