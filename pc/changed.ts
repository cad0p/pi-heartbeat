/** Tells the page that what is armed in a chat of this session has changed. */
const listeners = new Set<() => void>();

export function onChanged(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Call it after the commit: the page reads the list again at once. */
export function changed(): void {
	for (const tell of listeners) tell();
}
