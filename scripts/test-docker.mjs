// Exercise a locally built image only. Never pull a tag or reuse a volume.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { port, eventually } from "./test/standalone.mjs";

const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8",timeout:30_000}).trim();
const image=process.argv[2];
if(!image) throw new Error("Pass the local Docker image name or ID to test.");
const volume=docker("volume","create");
let id;
const address=await port();
const origin="http://127.0.0.1:"+address;
async function start(){
	id=docker("run","--detach","--pull=never","--mount","source="+volume+",target=/data",
		"--publish","127.0.0.1:"+address+":3000","--env","PUBLIC_URL="+origin,image);
	await eventually(async()=> {
		try {const response=await fetch(origin+"/api/health",{signal:AbortSignal.timeout(1500)}); return await response.json();}
		catch {return undefined;}
	},value=>value?.status==="ok","container");
}
let cookie;
async function request(path,body,status=200) {
	const res=await fetch(origin+"/api"+path,{method:body?"POST":"GET",headers:{origin,"content-type":"application/json",...(cookie?{cookie}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
	assert.equal(res.status,status,path+" returned "+res.status);
	if(!cookie) cookie=res.headers.getSetCookie().map(token=>token.split(";")[0]).join("; ");
	return res.json();
}
try {
	await start();
	assert.equal((await fetch(origin)).status,200);
	await request("/auth/sign-up/email",{email:"owner@example.test",name:"Rae",password:"disposable-signin"});
	const workspace=await request("/workspaces",{slug:"alpine",name:"Alpine"},201);
	const expected=await request("/me");
	assert.ok(expected.workspaces.some(entry=>entry.id===workspace.id));
	console.log("Created the first member and a workspace with no supplied keys");
	docker("stop","-t","10",id);
	docker("rm",id);
	id=undefined;
	await start();
	const reloaded=await request("/me");
	assert.equal(reloaded.member.id,expected.member.id);
	assert.deepEqual(reloaded.workspaces,expected.workspaces);
	console.log("Recreated the container with only the volume and kept the session and workspace");
} finally {
	if(id)docker("rm","-f",id);
	docker("volume","rm",volume);
}
