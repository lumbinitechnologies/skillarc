// An inert local provider substitute. It never evaluates submitted code,
// contacts another service or records the student's answer.
import { practiceSimulation } from "./practice-simulator.mjs"
import { billingSimulation } from "./billing-simulator.mjs"

const failures=new Set();
const key=process.env.SKILLARC_SIMULATION_KEY;
export async function simulate(req,send) {
  if(!key?.startsWith('fixture_') || req.headers.authorization!=='Bearer '+key) return send(403,{});
  if(req.method!=='POST') return send(405,{});
  let body='';
  for await (const part of req) {
    body+=part;
    if(body.length>65536) return send(413,{});
  }
  const data=JSON.parse(body);
  if(req.url==='/simulation/fail-next' && ['code','comparison','practice'].includes(data.kind)){
    failures.add(data.kind);
    return send(202,{});
  }
  const kind=req.url.slice('/simulation/'.length);
  if(failures.delete(kind)) return send(503,{});
  if(kind==='practice') return practiceSimulation(data,send);
  if(kind==='billing') return billingSimulation(data,send);
  if (kind==='comparison') {
    if (Object.keys(data).join()!=='count' || !Number.isSafeInteger(data.count) || data.count<1) {
      return send(400,{});
    }
    return send(200,{simulated:true});
  }
  if (kind==='code') {
    if (Object.keys(data).sort().join()!=='language,lines' ||
        !Number.isSafeInteger(data.lines) || data.lines<1 ||
        !['python','javascript','java','cpp'].includes(data.language)) return send(400,{});
    return send(200,{simulated:true,lines:data.lines});
  }
  return send(404,{});
}
