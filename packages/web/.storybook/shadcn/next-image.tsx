// Stands in for Next.js's Image, which shadcn's examples use; a plain image here.
import type { ComponentProps } from "react";

export default function Image(props: ComponentProps<"img">) {
	return <img alt="" {...props} />;
}
