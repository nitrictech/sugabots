/** An IP address as a number, for matching against ranges. */
export interface IpAddress {
	readonly family: 4 | 6;
	readonly value: bigint;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;

/** Parses an IP address in its standard text form; anything else, a hostname included, is undefined. */
export function parseIpAddress(text: string): IpAddress | undefined {
	const ipv4 = parseIpv4(text);
	if (ipv4 !== undefined) return { family: 4, value: ipv4 };
	const ipv6 = parseIpv6(text);
	if (ipv6 !== undefined) return { family: 6, value: ipv6 };
	return undefined;
}

/** 4 or 6 for an IP address, 0 for anything else, as `node:net`'s `isIP` answers. */
export function ipAddressFamily(text: string): 0 | 4 | 6 {
	return parseIpAddress(text)?.family ?? 0;
}

function parseIpv4(text: string): bigint | undefined {
	const octets = IPV4.exec(text)?.slice(1).map(Number);
	if (!octets || octets.some((octet) => octet > 255)) return undefined;
	return octets.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);
}

function parseIpv6(text: string): bigint | undefined {
	// A zone ("fe80::1%eth0") names an interface on this host, never a remote one.
	if (!text.includes(":") || text.includes("%")) return undefined;
	const halves = text.split("::");
	if (halves.length > 2) return undefined;
	const groupsOf = (half: string | undefined) => (half ? half.split(":") : []);
	const head = groupsOf(halves[0]);
	const tail = groupsOf(halves[1]);
	// The last 32 bits may be written as an IPv4 address, as in "::ffff:127.0.0.1".
	const last = (halves.length === 2 ? tail : head).at(-1);
	const embedded = last === undefined ? undefined : parseIpv4(last);
	const words: bigint[] = [];
	const wordsOf = (groups: string[]) => {
		for (const group of groups) {
			if (group === last && embedded !== undefined) {
				words.push(embedded >> 16n, embedded & 0xffffn);
			} else if (IPV6_GROUP.test(group)) {
				words.push(BigInt(Number.parseInt(group, 16)));
			} else {
				return false;
			}
		}
		return true;
	};
	if (!wordsOf(head)) return undefined;
	const headWords = words.length;
	if (!wordsOf(tail)) return undefined;
	const missing = 8 - words.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
	words.splice(
		headWords,
		0,
		...Array.from({ length: halves.length === 2 ? missing : 0 }, () => 0n),
	);
	return words.reduce((value, word) => (value << 16n) | word, 0n);
}
