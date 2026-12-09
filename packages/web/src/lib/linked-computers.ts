import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";

const linkedComputersKey = ["linked-computers"];

/** The signed-in member's linked computers, across every workspace. */
export function useLinkedComputers() {
	return useQuery({
		queryKey: linkedComputersKey,
		queryFn: ({ signal }) => Effect.runPromise(client.api.linkedComputers.list(), { signal }),
		// Whether each is online changes as the desktop app opens and closes its link.
		refetchOnMount: "always",
		refetchInterval: 15_000,
	});
}

/** Forgets one of the member's linked computers; its desktop app stops linking until it's linked again. */
export function useForgetLinkedComputer() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (linkedComputer: string) =>
			Effect.runPromise(client.api.linkedComputers.forget({ params: { linkedComputer } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: linkedComputersKey }),
	});
}
