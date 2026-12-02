import { describe,it,expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { pool } from '../packages/db/src/index.js';

const base='http://127.0.0.1:3463', editorial='/v1/editor/publications/bmw-world';
const headers={authorization:'Bearer local-editor','content-type':'application/json'};
function start(app:'api'|'worker') {return spawn(process.execPath,[new URL(`../apps/${app}/dist/index.js`,import.meta.url).pathname],{env:{...process.env,PORT:'3463',APP_ENV:'test',LOCAL_EDITOR_TOKEN:'local-editor',PUBLISHING_ENABLED:'true',LIVE_SOURCE_MODE:'false',LIVE_MODEL_MODE:'false',WORKER_RETRY_DELAY_SECONDS:'1'},stdio:'ignore'});}
async function stop(child:ChildProcess) {if(child.exitCode!==null||child.signalCode!==null) return;const exited=once(child,'exit');child.kill();await exited;}
async function call(path:string,method='GET',body?:unknown) {const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};}
async function until<T>(fn:()=>Promise<T|undefined>,timeout=60000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('Timed out waiting');}
const submit=async(name:string)=>(await call(editorial+'/submissions','POST',{url:`https://fixture.local/bmw/${name}`})).data.runId as string;
const settled=(id:string,status:string)=>until(async()=>{const r=await call(editorial+'/runs/'+id);return r.data.status===status?r.data:undefined});
const clear=()=>pool.query('TRUNCATE command_key,audit_event,outbox,workflow_run,release,approval,verification,revision,article,story,source_item CASCADE');

describe('Reliability',()=>{
  it('backs off transient failures, survives lost connections and pages public articles',async()=>{
    await clear();
    const api=start('api'),worker=start('worker');
    try {
      await until(async()=>{try{return (await fetch(base+'/health')).ok?true:undefined}catch{return undefined}});
      expect(await call('/ready')).toEqual({status:200,data:{ready:true}});

      // A database error during research is retried three times with a growing delay.
      await pool.query(`CREATE OR REPLACE FUNCTION fail_research() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'temporary research failure'; END $$`);
      await pool.query('CREATE TRIGGER fail_research BEFORE INSERT ON research_brief FOR EACH ROW EXECUTE FUNCTION fail_research()');
      const failing=await submit('announcement-1');
      const exhausted=await until(async()=>{const r=await call(editorial+'/runs/'+failing);return r.data.status==='failed'&&r.data.attempt>=4?r.data:undefined});
      const starts=exhausted.attempts.filter((a:any)=>a.stage==='research').map((a:any)=>Date.parse(a.started_at));
      expect(starts).toHaveLength(4);
      expect(starts[3]-starts[0]).toBeGreaterThan(3000);
      await pool.query('DROP TRIGGER fail_research ON research_brief');
      expect((await call(editorial+'/runs/'+failing+'/retry','POST',{})).status).toBe(202);
      await settled(failing,'completed');

      // Dropping every other connection ends neither process.
      await pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()');
      await new Promise(resolve=>setTimeout(resolve,3000));
      expect(api.exitCode).toBeNull();expect(worker.exitCode).toBeNull();
      await settled(await submit('missing-rights'),'completed');

      expect((await call('/v1/publications/bmw-world/articles')).data).toEqual({items:[],nextCursor:null});
      // Twenty-one published rows, built directly, exercise the page boundary.
      const source=(await pool.query('SELECT publication_id,source_item_id FROM story LIMIT 1')).rows[0];
      for(let i=0;i<21;i++) {
        const slug=`page-${String(i).padStart(2,'0')}`;
        const story=(await pool.query(`INSERT INTO story(publication_id,source_item_id,status) VALUES($1,$2,'review') RETURNING id`,[source.publication_id,source.source_item_id])).rows[0];
        const article=(await pool.query('INSERT INTO article(publication_id,story_id,slug) VALUES($1,$2,$3) RETURNING id',[source.publication_id,story.id,slug])).rows[0];
        const revision=(await pool.query(`INSERT INTO revision(publication_id,article_id,number,title,summary,body) VALUES($1,$2,1,'t','s','[]') RETURNING id`,[source.publication_id,article.id])).rows[0];
        await pool.query('UPDATE article SET public_revision_id=$1 WHERE id=$2',[revision.id,article.id]);
      }
      const first=(await call('/v1/publications/bmw-world/articles')).data;
      expect(first.items).toHaveLength(20);expect(first.nextCursor).toBe('page-19');
      const second=(await call('/v1/publications/bmw-world/articles?cursor='+first.nextCursor)).data;
      expect(second.items.map((a:any)=>a.slug)).toEqual(['page-20']);expect(second.nextCursor).toBeNull();
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS fail_research ON research_brief');
      await pool.query('DROP FUNCTION IF EXISTS fail_research');
      await stop(api);await stop(worker);
      await clear();
      await pool.end();
    }
  },180000);
});
