/** Move to the message field without changing the reading position or reaching behind settings. */
export function focusComposer(page: HTMLElement): boolean {
	const message = page.querySelector<HTMLElement>('[data-chat-composer] [contenteditable="true"]');
	if (!message || message.closest("[inert]") || !message.getClientRects().length) return false;
	message.focus({ preventScroll: true });
	return document.activeElement === message;
}
