import { plugin } from "@earendil-works/pi-roam/v1";

export const pcTimersPlugin = plugin("pc.timers");

// Keys are LANGUAGE TAGS (a flat { key: "text" } map throws at load: measured
// on pc-apps in a real Pi Roam, 2026-12-22).
export const messages = pcTimersPlugin.messages({
	en: {
		kindTitle: "Timers and heartbeats",
		tickRead: "Read the timers",
		cancel: "Cancel",
		cancelTimer: "Cancel this timer",
		stopHeartbeat: "Stop the heartbeat",
		timer: "Timer",
		timers: "timers",
		heartbeat: "Heartbeat",
		heartbeats: "heartbeats",
		wakes: "Wakes this chat",
		every: (time: string) => `Every ${time}`,
		mayNot: "You can't cancel timers in this chat.",
		couldNot: (why: string) => `Couldn't cancel. ${why}`,
		noAnswer: "No answer yet. Reload the page to see if it was cancelled.",
	},
});
