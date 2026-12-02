import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { pool } from '../packages/db/src/index.js';
import { parseNewsroomFeed, requireLiveModelAccess, NEWSROOM_FEED } from '../packages/integrations/src/index.js';

const base='http://127.0.0.1:3457', editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
let api:ChildProcess,worker:ChildProcess;
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3457',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false'},stdio:'pipe'});}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=45000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting for run');}
async function submit(name:string,status:'completed'|'review') {const r=await call(editorial+'/submissions','POST',{url:`https://fixture.local/bmw/${name}`});expect(r.status).toBe(202);return until(async()=>{const run=await call(editorial+'/runs/'+r.data.runId);return run.data.status===status?{...run.data,id:r.data.runId}:undefined;});}
describe('Phase 2 offline news fixtures',()=>{
  it('parses a bounded official RSS item and rejects other hosts',()=>{
    const xml=`<rss><channel><item><title>BMW test announcement</title><link>https://newsroom.bmwgroup.com/global/test/</link><guid>https://newsroom.bmwgroup.com/global/test/</guid><description><![CDATA[<p>BMW test update.</p>]]></description></item></channel></rss>`;
    expect(NEWSROOM_FEED).toBe('https://newsroom.bmwgroup.com/global/feed/en');
    expect(parseNewsroomFeed(xml)[0]).toMatchObject({title:'BMW test announcement',body:'BMW test update.',market:'unknown'});
    expect(()=>parseNewsroomFeed(xml.replaceAll('newsroom.bmwgroup.com','127.0.0.1'))).toThrow();
    const old=process.env.LIVE_MODEL_MODE;process.env.LIVE_MODEL_MODE='false';
    try {expect(()=>requireLiveModelAccess()).toThrow('disabled');} finally {if(old===undefined) delete process.env.LIVE_MODEL_MODE;else process.env.LIVE_MODEL_MODE=old;}
  });
  it('groups duplicates, holds uncertain facts and publishes without an unapproved image',async()=>{
    await pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');
    api=start('api');worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      const main=await submit('announcement-1','completed');
      await submit('announcement-1-translated','completed');
      expect((await pool.query('SELECT count(*)::int AS n FROM story')).rows[0].n).toBe(1);
      expect((await pool.query(`SELECT count(*)::int AS n FROM story_source WHERE relation='translation'`)).rows[0].n).toBe(1);
      const regional=await submit('announcement-1-regional','review');expect(regional.reason).toContain('Regional');
      expect((await pool.query(`SELECT count(*)::int AS n FROM story_source WHERE relation='regional_update'`)).rows[0].n).toBe(1);
      const ambiguous=await submit('ambiguous-trim','review');expect(ambiguous.reason).toContain('Ambiguous');
      expect((await pool.query('SELECT count(*)::int AS n FROM story')).rows[0].n).toBe(1);
      const unsupported=await submit('unsupported-spec','review');expect(unsupported.reason).toContain('Research needs editorial resolution');
      const evidence=(await pool.query(`SELECT c.market,c.variant,e.canonical_url FROM claim c JOIN research_brief b ON b.id=c.brief_id JOIN evidence e ON e.brief_id=b.id WHERE b.source_version_id=$1`,[(await pool.query('SELECT source_version_id FROM workflow_run WHERE id=$1',[main.id])).rows[0].source_version_id])).rows[0];
      expect(evidence).toMatchObject({market:'worldwide',variant:null,canonical_url:'https://fixture.local/bmw/announcement-1'});
      const missing=await submit('missing-rights','completed');
      expect((await pool.query(`SELECT rights_decision FROM asset WHERE source_version_id=(SELECT source_version_id FROM workflow_run WHERE id=$1)`,[missing.id])).rows[0].rights_decision).toBe('unknown');
      const article=(await pool.query('SELECT * FROM article WHERE id=(SELECT article_id FROM workflow_run WHERE id=$1)',[missing.id])).rows[0];
      expect((await call(editorial+'/articles/'+article.id+'/revisions/'+article.current_revision_id+'/approve','POST',{})).status).toBe(200);
      const publish=await call(editorial+'/articles/'+article.id+'/revisions/'+article.current_revision_id+'/publish','POST',{});expect(publish.status).toBe(202);
      await until(async()=>{const publicRead=await call('/v1/publications/bmw-world/articles/'+article.slug);return publicRead.status===200?publicRead.data:undefined});
      expect((await pool.query('SELECT count(*)::int AS n FROM revision_asset WHERE revision_id=$1',[article.current_revision_id])).rows[0].n).toBe(0);
      const retryRun=(await pool.query(`INSERT INTO workflow_run(publication_id,source_item_id,source_version_id,stage,status,config_version) SELECT publication_id,source_item_id,source_version_id,'draft','failed',config_version FROM workflow_run WHERE id=$1 RETURNING id`,[main.id])).rows[0];
      const retry=await call(editorial+'/runs/'+retryRun.id+'/retry','POST',{});expect(retry.status).toBe(202);
      await until(async()=>{const run=await call(editorial+'/runs/'+retryRun.id);return run.data.status==='completed'?run.data:undefined});
      expect((await pool.query('SELECT count(*)::int AS n FROM research_brief')).rows[0].n).toBe(3);
      const poll=await call(editorial+'/sources/bmw-newsroom/poll','POST',{});expect(poll.status).toBe(409);
    } finally {api?.kill();worker?.kill();await pool.end();}
  },120000);
});
