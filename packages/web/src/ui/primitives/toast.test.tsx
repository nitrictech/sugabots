import { cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it } from "vitest";
import { ToastProvider, useToastActions } from "@/ui/primitives/toast.tsx";

afterEach(cleanup);

it("shows a toast sent when its screen first opens", async () => {
	function Screen() {
		const { add } = useToastActions();
		useEffect(() => {
			add({ title: "Upload paused" });
		}, [add]);
		return null;
	}

	render(
		<ToastProvider>
			<Screen />
		</ToastProvider>,
	);
	expect(await screen.findByRole("dialog", { name: "Upload paused" })).toBeDefined();
});
