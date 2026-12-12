import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemberAvatar } from "@/screens/member-avatar.tsx";

afterEach(cleanup);

describe("MemberAvatar", () => {
	it("falls back to initials until there is a photo", () => {
		render(<MemberAvatar member={{ name: "Rowan Ellis", email: "rowan@example.com" }} />);

		expect(screen.getByTitle("Rowan Ellis").textContent).toBe("RE");
	});

	it("gives two letters for a single name, so a stack stays even", () => {
		render(<MemberAvatar member={{ name: "Juno", email: "juno@example.com" }} />);

		expect(screen.getByTitle("Juno").textContent).toBe("JU");
	});
});
