import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { standalone, eventually } from "./test/standalone.mjs";
import { follow } from "./test/events.mjs";
import { modelProvider } from "./test/model.mjs";

const server = await standalone();
const model = await modelProvider();
const { origin } = server;
function client() {
	let cookie = "";
	const send = (path,options={})=>fetch(origin+"/api"+path,{
		signal:AbortSignal.timeout(15_000),
		...options,
		headers:{origin,...(cookie?{cookie}:{}),...options.headers},
	});
	async function json(path,body, status=200, method=body?"POST":"GET"){
		const response=await send(path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
		if(path.startsWith("/auth/sign-")) {
			// Intentionally keep the old cookie after signing out to test revocation.
			if(!cookie)cookie=response.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
		}
		const text=await response.text();
		assert.equal(response.status,status,method+" "+path+" returned "+response.status+" "+(response.ok?"":text.slice(0,220)));
		return text? JSON.parse(text) : null;
	}
	const register=(name)=>json("/auth/sign-up/email",{email:name.toLowerCase()+"@example.test",name,password:"disposable-test-member"});
	return {send,json,register};
}
try {
	await server.start();
	const page=await fetch(origin+"/workspaces/example");
	assert.equal(page.status,200);
	assert.match(page.headers.get("content-type"),/html/);
	const script=(await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)[1];
	const asset=await fetch(origin+script);
	assert.match(asset.headers.get("content-type"),/javascript/);
	await asset.body.cancel();
	const owner=client(), {json} = owner;
	await json("/me",undefined,401);
	await owner.register("Rae");
	const workspace=await json("/workspaces",{name:"Ember",slug:"ember"},201);
	const space="/workspaces/"+workspace.slug;
	const providers=space+"/model-providers";
	const provider=await json(providers,{provider:{name:"Trail",apiFormat:"openai",baseUrl:model.baseUrl,apiKey:"disposable"}},201);
	const models=providers+"/"+provider.id+"/models";
	const catalog=await json(models,{model:{modelId:"hiking-v1",capabilities:["tools"],contextLength:32_000}},201);
	await json(models+"/"+catalog.models[0].id,{changes:{enabled:true}},204,"PATCH");
	const bot=await json(space+"/bots",{name:"Hiker",model:"hiking-v1"},201);
	const project=await json(space+"/projects",{name:"Trail walks",visibility:"private",leadBotId:bot.id},201);
	const projectPath="/projects/"+project.id;
	console.log("Web assets, sign-up, workspace, model discovery, bot and project");
	const brief={retryKey:crypto.randomUUID(),message:"Plan a hike"};
	const {chat}=await json(projectPath+"/chats",brief,201);
	const path="/chats/"+chat.id;
	const snapshot=()=>json(path);
	const approvals=()=>json(space+"/chats/approvals");
	const pending=await eventually(approvals, list=>list.waiting.length,"start_chat approval");
	const {call}=pending.waiting[0];
	assert.equal(call.tool,"start_chat");
	assert.equal(call.status,"awaiting_approval");
	assert.equal((await json(projectPath+"/chats",brief,201)).chat.id,chat.id);
	assert.equal(model.requests.length,1);
	await server.stop("SIGKILL");
	await server.start();
	assert.deepEqual((await approvals()).waiting[0].call,call);
	const decide=()=>owner.send("/tool-calls/"+call.id+"/approval",{
		method:"POST",headers:{"content-type":"application/json"},
		body:JSON.stringify({approvalId:call.approval.id,decision:"allow_once"}),
	});
	const decisions=await Promise.all(Array.from({length:8},decide));
	const statuses=decisions.map(r=>r.status);
	assert.equal(statuses.filter(status=>status===202).length,1);
	for(const response of decisions) {
		if(response.status===202) continue;
		const problem=await response.json();
		// A decision is either in conflict or has already left the approval list.
		assert.ok(["ToolApprovalConflict", "ToolApprovalNotFound"].includes(problem.error?._tag), JSON.stringify(problem));
		assert.equal(response.status,problem.error._tag==="ToolApprovalConflict"?409:404);
	}
	const complete = item=>item.messages.at(-1)?.status==="complete";
	const parent=await eventually(snapshot,complete,"parent reply");
	const reply=parent.messages.at(-1);
	assert.equal(reply.content,"Ready for the trail.");
	assert.equal(reply.parts[0].status,"completed");
	const childPath="/chats/"+reply.parts[0].output.chat.id;
	const child=await eventually(()=>json(childPath),complete,"child reply");
	assert.equal(child.messages.at(-1).content,reply.content);
	assert.equal(model.requests.length,3);
	console.log("A durable approval survives SIGKILL, one of eight decisions wins and both chats finish");
	const search=await json(space+"/search",{query:"trail"});
	assert.ok(JSON.stringify(search).includes(chat.id));
	console.log("Workspace search");
	const live=await follow(owner,path);
	const messagePath=path+"/messages";
	const question={retryKey:crypto.randomUUID(),message:"More tips please"};
	await json(messagePath,question,201);
	const has=(events,type)=>events.some(frame=>frame.event.type===type);
	await eventually(()=>live.events, events=>has(events,"message.completed"), "live reply");
	const created=live.events.find(frame=>frame.event.type==="message.created");
	assert.ok(created.id);
	assert.equal(live.events.filter(frame=>frame.event.type==="message.completed").length,1);
	await live.close();
	const replay=await follow(owner,path,created.id);
	await eventually(()=>replay.events,events=>has(events,"message.completed"),"replayed completion");
	assert.deepEqual(replay.events.filter(frame=>frame.event.type==="message.completed"),live.events.filter(frame=>frame.event.type==="message.completed"));
	assert.ok(!replay.events.some(frame=>frame.id===created.id));
	await replay.close();
	await json(messagePath,question,201);
	await json(messagePath,{...question,message:"Wrong body"},409);
	assert.equal(model.requests.length,4);
	console.log("Live message, Last-Event-ID replay and retry keys");

	await json(messagePath,{retryKey:crypto.randomUUID(),message:"Wait for cancellation"},201);
	await eventually(()=>model.pending,requests=>requests.length>0,"pending model stream");
	const writing=await snapshot();
	const [{turnId,replyId}]=writing.permissions.interruptTurns;
	await json(path+"/turns/"+turnId+"/interrupt",{},202);
	model.pending.shift()();
	const interrupted=await eventually(snapshot,item=>!item.permissions.interruptTurns.length,"cancellation");
	const last=interrupted.messages.find(m=>m.id===replyId);
	assert.equal(last.status,"cancelled");
	assert.notEqual(last.content,"Ready for the trail.");
	console.log("Interrupted a model request in flight",last.status);
	for(const [kind, formats] of [["markdown",["pdf","word"]],["slides",["pdf","powerpoint"]]]) {
		const {fileId}=await json(projectPath+"/files",{kind},201);
		for(const format of formats) {
			const download=await owner.send("/files/"+fileId+"/"+format);
			const bytes=Buffer.from(await download.arrayBuffer());
			assert.equal(download.status,200,format+" "+bytes.toString("utf8",0,200));
			assert.ok(bytes.length>100);
			assert.equal(bytes.toString("utf8",0,2),format==="pdf"?"%P":"PK");
		}
	}
	console.log("Rendered Markdown and slides in PDF, Word and PowerPoint");
	const upload=await owner.send(path+"/files?name=packing.txt&type=text%2Fplain",{method:"POST",body:"Tent and boots",headers:{"content-type":"application/octet-stream"}});
	const body=await upload.text();
	assert.equal(upload.status,201,body.slice(0,160));
	const fileId=JSON.parse(body).id;
	const attachment=path+"/files/"+fileId;
	await json(messagePath,{retryKey:crypto.randomUUID(),message:"Check this list",attachments:[fileId]},201);
	const withAttachment=await eventually(snapshot,complete,"attached file");
	const readAttachment=async()=> {
		const download=await owner.send(attachment);
		assert.equal(download.status,200);
		assert.equal(await download.text(),"Tent and boots");
	};
	await readAttachment();
	const editor=client();
	const registered=await editor.register("Jules");
	await server.verify();
	const invite=await json(space+"/invitations",{email:registered.user.email,role:"editor"},201);
	await editor.json("/invitations/"+invite.id+"/accept",{});
	await editor.json(path,undefined,404);
	await json(projectPath+"/members",{memberId:registered.user.id},204);
	await editor.json(path);
	const removed=await follow(editor,path);
	await eventually(()=>removed.events,events=>has(events,"ready"),"editor's connection");
	await json(projectPath+"/members/"+registered.user.id,undefined,204,"DELETE");
	await removed.ended;
	await editor.json(path,undefined,404);
	await editor.json(attachment,undefined,404);
	assert.ok(!JSON.stringify(await editor.json(space+"/search",{query:"trail"})).includes(chat.id));
	console.log("Revocation removes the chat, search result, file and live connection");
	await server.stop();
	const backup=join(server.directory,"restored");
	for(const name of ["state","files"]) await cp(join(server.directory,name),join(backup,name),{recursive:true});
	await server.start(backup);
	await readAttachment();
	assert.equal((await snapshot()).messages.length,withAttachment.messages.length);
	await editor.json(path,undefined,404);
	console.log("Stopped-volume copy restored with file bytes, chat history, sessions and permissions");
	const crashed={retryKey:crypto.randomUUID(),message:"Crash before reply"};
	const requestsBefore=model.requests.length;
	await json(messagePath,crashed,201);
	await eventually(()=>model.pending,requests=>requests.length>0,"model waiting for crash");
	await server.stop("SIGKILL");
	await server.start(backup);
	// No inbound request, even a health check, until workerd has fired
	// its durable alarm. An unacknowledged provider call can run twice.
	await eventually(()=>model.requests,calls=>calls.length>=requestsBefore+2,"alarm recovery without traffic",50_000);
	const recovered=await eventually(snapshot,complete,"reply after crash");
	assert.equal(recovered.messages.length,withAttachment.messages.length+2);
	assert.equal(recovered.messages.at(-1).content,"Ready for the trail.");
	assert.equal(model.requests.length,requestsBefore+2);
	console.log("Without any incoming request the alarm recovered an interrupted execution and committed one reply");
	const signedOut=await follow(owner,path);
	await json("/auth/sign-out",{});
	await signedOut.ended;
	await json("/me",undefined,401);
	await json(path,undefined,401);
	console.log("Revoked cookie and open stream");
} catch(error) {
	console.error(server.log().slice(-3200));
	throw error;
} finally {
	await server.close();
	model.close();
}
