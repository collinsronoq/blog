import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { pool } from '../packages/db/src/index.js';

const base='http://127.0.0.1:3456';
const editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess;
function start(app:'api'|'worker',extra:Record<string,string>={}) {
  return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3456',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',...extra},stdio:'pipe'});
}
async function call(path:string,method='GET',body?:unknown) {
  const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json() as any};
}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=30000):Promise<T> {
  const end=Date.now()+timeout;
  while(Date.now()<end) { const value=await fn(); if(value!==undefined) return value; await new Promise(resolve=>setTimeout(resolve,250)); }
  throw new Error('Timed out waiting for workflow');
}
describe('Phase 1 PostgreSQL workflow',()=>{
  it('ingests, verifies, publishes, corrects and isolates publications',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    api=start('api');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      const submitted=await call(editorial+'/submissions','POST',{url:'https://fixture.local/bmw/announcement-1'});
      expect(submitted.status).toBe(202);
      const runId=submitted.data.runId;
      worker=start('worker',{WORKER_STOP_AFTER_STAGE:'ingest'});
      await until(async()=>worker.exitCode!==null?worker.exitCode:undefined);
      expect(worker.exitCode).toBe(78);
      worker=start('worker');
      await until(async()=>{const r=await call(editorial+'/runs/'+runId);return r.data.status==='completed'?r.data:undefined});
      const stories=await call(editorial+'/stories'); expect(stories.data).toHaveLength(1);
      const article=(await pool.query('SELECT * FROM article WHERE publication_id=(SELECT id FROM publication WHERE slug=$1)',['bmw-world'])).rows[0];
      const rev=article.current_revision_id;
      const hidden=await call('/v1/publications/bmw-world/articles/'+article.slug); expect(hidden.status).toBe(404);
      const cross=await call('/v1/editor/publications/second-test/articles/'+article.id+'/revisions/'+rev); expect(cross.status).toBe(404);
      const crossApprove=await call('/v1/editor/publications/second-test/articles/'+article.id+'/revisions/'+rev+'/approve','POST',{}); expect(crossApprove.status).toBe(404);
      const duplicate=await call(editorial+'/submissions','POST',{url:'https://fixture.local/bmw/announcement-1'}); expect(duplicate.data.duplicate).toBe(true);
      expect((await pool.query('SELECT count(*)::int AS n FROM article WHERE publication_id=$1',[article.publication_id])).rows[0].n).toBe(1);
      expect((await call(editorial+'/articles/'+article.id+'/revisions/'+rev+'/approve','POST',{})).status).toBe(200);
      const crossPublish=await call('/v1/editor/publications/second-test/articles/'+article.id+'/revisions/'+rev+'/publish','POST',{});expect(crossPublish.status).toBe(404);
      const publish=()=>call(editorial+'/articles/'+article.id+'/revisions/'+rev+'/publish','POST',{});
      const attempts=await Promise.all([publish(),publish()]);expect(attempts.every(x=>x.status===202)).toBe(true);
      await until(async()=>{const r=await call('/v1/publications/bmw-world/articles/'+article.slug);return r.status===200?r.data:undefined});
      expect((await call('/v1/publications/second-test/articles/'+article.slug)).status).toBe(404);
      const rerun=await publish();expect(rerun.status).toBe(202);
      await until(async()=>{const r=await call(editorial+'/runs/'+rerun.data.runId);return r.data.status==='completed'?r.data:undefined});
      expect((await pool.query('SELECT count(*)::int AS n FROM release WHERE article_id=$1',[article.id])).rows[0].n).toBe(1);
      const edited=await call(editorial+'/articles/'+article.id+'/revisions','POST',{title:'Corrected fixture announcement',summary:'Corrected summary',body:[{type:'paragraph',text:'BMW announced a fixture vehicle for the worldwide test publication.',claimIds:['c1']} ]});
      expect(edited.status).toBe(202);
      await until(async()=>{const r=await call(editorial+'/runs/'+edited.data.runId);return r.data.status==='review'?r.data:undefined});
      const stale=await call(editorial+'/articles/'+article.id+'/revisions/'+rev+'/publish','POST',{});expect(stale.status).toBe(409);
      const reviewed=await call(editorial+'/articles/'+article.id+'/revisions/'+edited.data.revisionId);
      const overrides=reviewed.data.findings.map((f:any)=>({findingId:f.id,reason:'Checked the corrected wording.'}));
      expect((await call(editorial+'/articles/'+article.id+'/revisions/'+edited.data.revisionId+'/approve','POST',{overrides})).status).toBe(200);
      const correction=await call(editorial+'/articles/'+article.id+'/revisions/'+edited.data.revisionId+'/publish','POST',{correctionNote:'Corrected the summary.'});expect(correction.status).toBe(202);
      await until(async()=>{const r=await call('/v1/publications/bmw-world/articles/'+article.slug);return r.data.number===2?r.data:undefined});
      const audit=await call(editorial+'/audit');expect(audit.data.some((e:any)=>e.action==='release'&&e.detail.correctionNote)).toBe(true);
      expect((await call(editorial+'/articles/'+article.id+'/unpublish','POST',{reason:'Editorial withdrawal'})).status).toBe(200);
      expect((await call('/v1/publications/bmw-world/articles/'+article.slug)).status).toBe(404);
      const finalAudit=await call(editorial+'/audit');expect(finalAudit.data.some((e:any)=>e.action==='unpublish')).toBe(true);
    } finally {api?.kill();worker?.kill();await pool.end();}
  },90000);
});
