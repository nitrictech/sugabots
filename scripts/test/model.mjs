import { once } from "node:events";
import { createServer } from "node:http";
import { port } from "./standalone.mjs";

/** Only the model provider is a double. Exercise the production HTTP client,
 * streamed OpenAI protocol, Effect activities and tool implementations.
 */
export async function modelProvider(){
	const address = await port();
	const requests = [];
	const pending = [];
	const server = createServer(async (request, response) => {
		if(request.url === "/v1/models") {
			response.writeHead(200, {"content-type":"application/json"});
			response.end('{"data":[]}');
			return;
		}
		if(request.url !== "/v1/chat/completions" || request.headers.authorization !== "Bearer disposable"){
			response.writeHead(403).end();
			return;
		}
		let text="";
		for await(const part of request)text += part;
		const { model, messages, tools }=JSON.parse(text);
		const prompt = messages.findLast(message=>message.role==="user" && !String(message.content).startsWith("[Turn]"));
		const question=JSON.stringify(prompt?.content ?? messages.at(-1).content);
		requests.push(question);
		const id=requests.length;
		const brief=tools?.some(tool=>tool.function.name==="start_chat") &&
			!messages.some(message=>message.role==="tool") && question?.includes("Plan a hike");
		const result=brief ? {tool_calls:[{
			index:0,id:"brief-"+id,type:"function",function:{
				name:"start_chat",arguments:JSON.stringify({title:"Hike",brief:"Write a packing list."}),
			},
		}]} : {content:"Ready for the trail."};
		response.writeHead(200,{"content-type":"text/event-stream"});
		const chunk=(delta,finish_reason=null)=>response.write("data: "+JSON.stringify({
			id:"chatcmpl-"+id,model,created:Math.floor(Date.now()/1000), object:"chat.completion.chunk",
			choices:[{index:0,delta,finish_reason}],...(finish_reason?{usage:{prompt_tokens:250,completion_tokens:11,total_tokens:261}}:{}),
		})+"\n\n");
		chunk({role:"assistant"});
		const finish=()=>{
			chunk(result);
			chunk({},brief?"tool_calls":"stop");
			response.end("data: [DONE]\n\n");
		};
		if(question?.includes("Wait for cancellation") || (question?.includes("Crash before reply") && !requests.slice(0,-1).includes(question))){
			pending.push(finish);
		}else finish();
	});
	server.listen(address,"127.0.0.1");
	await once(server,"listening");
	return {
		baseUrl:"http://127.0.0.1:"+address+"/v1",
		requests,pending,
		close:()=>{ server.closeAllConnections(); server.close(); },
	};
}
