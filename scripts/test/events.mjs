import assert from "node:assert/strict";

/** Read the same SSE frames as the app, including the id only durable events carry. */
export async function follow(client, path, since) {
	const abort = new AbortController();
	const deadline = AbortSignal.timeout(12_000);
	const response=await client.send(path+"/events",{
		signal: AbortSignal.any([abort.signal,deadline]),
		headers:since?{"last-event-id":since}:{},
	});
	assert.equal(response.status,200,"opening "+path+"/events");
	assert.match(response.headers.get("content-type"),/text\/event-stream/);
	const events=[];
	let remainder="";
	const finished=(async()=>{
		for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
			const frames=(remainder+chunk).split("\n\n");
			remainder=frames.pop();
			for(const frame of frames){
				const data=frame.match(/^data: (.*)$/m)?.[1];
				if(data)events.push({id:frame.match(/^id: (.*)$/m)?.[1],event:JSON.parse(data)});
			}
		}
	})().catch(error=>{
		if(deadline.aborted)throw new Error("The event stream did not end in time",{cause:error});
		// Losing access aborts the response instead of sending later frames.
		if(!abort.signal.aborted && !(error instanceof TypeError))throw error;
	});
	// Make any transport error observable through close or ended, even if the
	// test is still sending the operation that revokes access.
	finished.catch(()=>{});
	return {events, ended:finished, close: () => { abort.abort(); return finished; }};
}
