/** Removes characters outside the XML 1.0 character repertoire from Office text and attributes. */
export const xmlText = (text: string) =>
	text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "");
