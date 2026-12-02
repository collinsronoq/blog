import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { pool } from '../packages/db/src/index.js';

const base='http://127.0.0.1:3459', editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess|undefined;
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3459',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false'},stdio:'ignore'});}
async function stopWorker() {if(!worker||worker.exitCode!==null||worker.signalCode!==null) return;const exited=once(worker,'exit');worker.kill();await exited;}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=45000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting for run');}
const run=async(id:string)=>(await call(editorial+'/runs/'+id)).data;
const completed=(id:string)=>until(async()=>{const r=await run(id);return r.status==='completed'?r:undefined});
// Waits out the queue's automatic retries: one attempt plus two retries.
const exhausted=(id:string)=>until(async()=>{const r=await run(id);return r.status==='failed'&&r.attempt>=3?r:undefined});
async function setPause(pause:boolean) {
  await pool.query(`WITH updated AS (UPDATE publication SET config=jsonb_set(config,'{release,pause}',to_jsonb($1::boolean)),config_version=config_version+1 WHERE slug='bmw-world' RETURNING id,config_version,config) INSERT INTO publication_config_version(publication_id,version,config) SELECT * FROM updated`,[pause]);
}

describe('Release safety',()=>{
  it('keeps correction notes, honors a later pause and allows corrected releases after unpublishing',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    api=start('api');worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      const submitted=await call(editorial+'/submissions','POST',{url:'https://fixture.local/bmw/announcement-1'});
      await completed(submitted.data.runId);
      const article=(await pool.query('SELECT * FROM article')).rows[0];
      const path=editorial+'/articles/'+article.id;
      const publicRead=()=>call('/v1/publications/bmw-world/articles/'+article.slug);
      const approve=async(rev:string)=>expect((await call(path+'/revisions/'+rev+'/approve','POST',{})).status).toBe(200);
      const publish=(rev:string,body:unknown={})=>call(path+'/revisions/'+rev+'/publish','POST',body);
      const revise=async()=>{
        const text='BMW announced a fixture vehicle for the worldwide test publication.';
        const edit=await call(path+'/revisions','POST',{title:text,summary:text,body:[{type:'paragraph',text,claimIds:['c1']}]});
        expect(edit.status).toBe(202);await completed(edit.data.runId);await approve(edit.data.revisionId);return edit.data.revisionId as string;
      };

      const first=article.current_revision_id;await approve(first);
      await completed((await publish(first)).data.runId);

      // Automatic retries must not turn the failure message into a correction note.
      const second=await revise();
      expect((await publish(second,{correctionNote:'   '})).status).toBe(422);
      const noNote=await exhausted((await publish(second)).data.runId);
      expect(noNote.reason).toBe('Correction note required');
      expect((await publicRead()).data.number).toBe(1);

      // A pause set after queueing blocks the release; the note survives failure and manual retry.
      await stopWorker();
      const queued=await publish(second,{correctionNote:'Corrected the title.'});expect(queued.status).toBe(202);
      await setPause(true);
      worker=start('worker');
      expect((await exhausted(queued.data.runId)).reason).toBe('Publication releases are paused');
      expect((await publicRead()).data.number).toBe(1);
      await setPause(false);
      expect((await call(editorial+'/runs/'+queued.data.runId+'/retry','POST',{})).status).toBe(202);
      expect((await completed(queued.data.runId)).reason).toBeNull();
      expect((await publicRead()).data).toMatchObject({number:2,correction_note:'Corrected the title.'});

      // Unpublishing invalidates a release that is already queued, including on manual retry.
      const third=await revise();
      await stopWorker();
      const outstanding=await publish(third,{correctionNote:'Third version.'});
      expect((await call(path+'/unpublish','POST',{reason:'Editorial withdrawal'})).status).toBe(200);
      worker=start('worker');
      await exhausted(outstanding.data.runId);
      expect((await publicRead()).status).toBe(404);
      expect((await call(editorial+'/runs/'+outstanding.data.runId+'/retry','POST',{})).status).toBe(202);
      await until(async()=>{const r=await run(outstanding.data.runId);return r.status==='failed'&&r.attempt>3?r:undefined});
      expect((await publicRead()).status).toBe(404);

      // A withdrawn revision stays withdrawn. A new one needs a note and a fresh request.
      const fourth=await revise();
      const missing=await exhausted((await publish(fourth)).data.runId);
      expect(missing.reason).toBe('Correction note required');
      await completed((await publish(fourth,{correctionNote:'Restored with corrections.'})).data.runId);
      expect((await publicRead()).data).toMatchObject({number:4,correction_note:'Restored with corrections.'});
      expect((await pool.query('SELECT prior_revision_id FROM release WHERE revision_id=$1',[fourth])).rows[0].prior_revision_id).toBe(second);
      expect((await call(path+'/unpublish','POST',{reason:'Second withdrawal'})).status).toBe(200);
      expect((await publish(fourth,{correctionNote:'Again.'})).status).toBe(409);
      expect((await publicRead()).status).toBe(404);
    } finally {
      api?.kill();await stopWorker();
      await setPause(false);
      await pool.end();
    }
  },180000);
});
