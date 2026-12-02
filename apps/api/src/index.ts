import Fastify from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z, ZodError } from 'zod';
import { pool, transaction, type PoolClient } from '@blog/db';
import { fixtureSource } from '@blog/integrations';
import { approveSchema, releasable, draftSchema, HttpError, localEnvironment, pitchInputSchema, pitchKey, publishSchema, publishingEnabled, submissionSchema } from '@blog/publishing';

const app=Fastify({logger:true});
app.setErrorHandler((error,request,reply)=>{
  request.log.error(error);
  if(error instanceof HttpError) return reply.status(error.statusCode).send({error:error.message});
  if(error instanceof ZodError) return reply.status(422).send({error:error.message});
  // PostgreSQL class 22 is a data exception, such as a NUL byte in a text value.
  if(error.code?.startsWith('22')) return reply.status(422).send({error:'Invalid input'});
  if(error.statusCode && error.statusCode<500) return reply.status(error.statusCode).send({error:error.message});
  return reply.status(500).send({error:'Internal server error'});
});
app.addHook('preHandler',async(request)=>{
  for(const name of ['id','revisionId']) { const value=params(request)?.[name]; if(value!==undefined && !z.string().uuid().safeParse(value).success) throw new HttpError(422,`Invalid ${name}`); }
});
app.get('/health',async()=>({ok:true}));
// Health says the process is up. Readiness also needs the database and its latest schema.
app.get('/ready',async(request,reply)=>{
  try { await pool.query('SELECT model FROM stage_attempt LIMIT 0'); return {ready:true}; }
  catch(error) { request.log.error(error); return reply.status(503).send({ready:false}); }
});

async function scope(slug:string, token?:string, role?:'editor'|'publisher') {
  const pub=(await pool.query('SELECT * FROM publication WHERE slug=$1',[slug])).rows[0];
  if (!pub) throw new HttpError(404,'Publication not found');
  if (role) {
    if (!token) throw new HttpError(401,'Identity required');
    if (!localEnvironment() || !process.env.LOCAL_EDITOR_TOKEN) throw new HttpError(401,'Verified identity provider is not configured');
    if (!timingSafeEqual(Buffer.from(digest(token)),Buffer.from(digest(`Bearer ${process.env.LOCAL_EDITOR_TOKEN}`)))) throw new HttpError(401,'Invalid identity');
    const actor='local-editor';
    const member=(await pool.query('SELECT role FROM membership WHERE publication_id=$1 AND actor=$2',[pub.id,actor])).rows[0];
    if (!member || (role==='publisher' && member.role!=='publisher')) throw new HttpError(404,'Record not found');
    return {pub,actor,role:member.role as string};
  }
  return {pub,actor:'public',role:'public'};
}
function digest(value:unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function requireFixtureSource(pub:any,url:string) {
  if(typeof pub.config.fixtureSourcePrefix!=='string'||!url.startsWith(pub.config.fixtureSourcePrefix)) throw new HttpError(422,'Source is outside publication policy');
  try { return fixtureSource(url); } catch { throw new HttpError(422,'Unknown fixture source'); }
}
function params(request:any) { return request.params as Record<string,string>; }
const filterSchema=z.object({status:z.string(),origin:z.string(),format:z.string(),model:z.string(),cursor:z.string()}).partial();
function token(request:any) { return request.headers.authorization as string|undefined; }
async function command(request:any, action:(client:PoolClient,pub:any,actor:string,memberRole:string)=>Promise<{status:number;body:unknown}>, role:'editor'|'publisher'='editor') {
  const {pub,actor,role:memberRole}=await scope(params(request).publication,token(request),role);
  const key=request.headers['idempotency-key'] as string|undefined;
  return transaction(async client=>{
    if(!key) return action(client,pub,actor,memberRole);
    const hash=digest([request.method,request.url,request.body]);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[pub.id+':'+key]);
    const existing=(await client.query('SELECT * FROM command_key WHERE publication_id=$1 AND key=$2',[pub.id,key])).rows[0];
    if (existing) { if(existing.request_hash!==hash) throw new HttpError(409,'Idempotency key reused with different request'); return existing.response as {status:number;body:unknown}; }
    const result=await action(client,pub,actor,memberRole);
    await client.query('INSERT INTO command_key(publication_id,key,request_hash,response) VALUES($1,$2,$3,$4)',[pub.id,key,hash,result]);
    return result;
  });
}
app.post('/v1/editor/publications/:publication/submissions',async(request,reply)=>{
  const result=await command(request,async(client,pub)=>{
    const {url}=submissionSchema.parse(request.body);
    requireFixtureSource(pub,url);
    // A concurrent insert of the same URL waits here, then sees the committed item and its run.
    let item=(await client.query(`INSERT INTO source_item(publication_id,canonical_url,checksum,snapshot) VALUES($1,$2,'pending','{}') ON CONFLICT(publication_id,canonical_url) DO NOTHING RETURNING id`,[pub.id,url])).rows[0];
    if(!item) {
      item=(await client.query('SELECT id FROM source_item WHERE publication_id=$1 AND canonical_url=$2 FOR UPDATE',[pub.id,url])).rows[0];
      const prior=(await client.query('SELECT id FROM workflow_run WHERE publication_id=$1 AND source_item_id=$2 ORDER BY created_at LIMIT 1',[pub.id,item.id])).rows[0];
      if(prior) return {status:202,body:{runId:prior.id,duplicate:true}};
    }
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,source_item_id,stage,config_version) VALUES($1,$2,'ingest',$3) RETURNING id`,[pub.id,item.id,pub.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'ingest')`,[pub.id,run.id]);
    return {status:202,body:{runId:run.id}};
  }); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/sources/bmw-newsroom/poll',async(request,reply)=>{
  const result=await command(request,async(client,pub)=>{
    if(process.env.LIVE_SOURCE_MODE!=='true') throw new HttpError(409,'Live source polling requires LIVE_SOURCE_MODE=true');
    if(!Array.isArray(pub.config.sourceAdapters)||!pub.config.sourceAdapters.includes('bmw-newsroom')) throw new HttpError(404,'Source not configured for publication');
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,stage,config_version) VALUES($1,'poll',$2) RETURNING id`,[pub.id,pub.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'poll')`,[pub.id,run.id]);
    return {status:202,body:{runId:run.id}};
  }); return reply.status(result.status).send(result.body);
});
app.get('/v1/editor/publications/:publication/runs/:id',async(request)=>{
  const {pub}=await scope(params(request).publication,token(request),'editor');
  const row=(await pool.query('SELECT id,stage,status,attempt,reason,created_at,updated_at FROM workflow_run WHERE publication_id=$1 AND id=$2',[pub.id,params(request).id])).rows[0];
  if(!row) throw new HttpError(404,'Run not found');
  const attempts=(await pool.query('SELECT stage,attempt,provider,provider_request_id,input_tokens,output_tokens,estimated_cost_usd,status,reason,started_at,completed_at FROM stage_attempt WHERE publication_id=$1 AND run_id=$2 ORDER BY started_at',[pub.id,row.id])).rows;
  return {...row,attempts};
});
app.post('/v1/editor/publications/:publication/runs/:id/retry',async(request,reply)=>{
  const result=await command(request,async(client,pub)=>{
    const run=(await client.query('SELECT * FROM workflow_run WHERE publication_id=$1 AND id=$2 FOR UPDATE',[pub.id,params(request).id])).rows[0];
    if(!run) throw new HttpError(404,'Run not found'); if(run.status!=='failed') throw new HttpError(409,'Run is not failed');
    await client.query(`UPDATE workflow_run SET status='queued',reason=NULL,updated_at=now() WHERE id=$1`,[run.id]);
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,$3) ON CONFLICT(run_id,stage) DO UPDATE SET delivered_at=NULL`,[pub.id,run.id,run.stage]);
    return {status:202,body:{runId:run.id,stage:run.stage}};
  }); return reply.status(result.status).send(result.body);
});
app.get('/v1/editor/publications/:publication/pitches',async(request)=>{
  const {pub}=await scope(params(request).publication,token(request),'editor');
  const q=filterSchema.parse(request.query);
  return (await pool.query(`SELECT p.*,COALESCE((SELECT jsonb_agg(pm.model_id) FROM pitch_model pm WHERE pm.publication_id=p.publication_id AND pm.pitch_id=p.id),'[]'::jsonb) AS model_ids FROM pitch p WHERE p.publication_id=$1 AND ($2::text IS NULL OR p.status=$2) AND ($3::text IS NULL OR p.origin=$3) AND ($4::text IS NULL OR p.format=$4) ORDER BY p.created_at DESC LIMIT 100`,[pub.id,q.status??null,q.origin??null,q.format??null])).rows;
});
app.post('/v1/editor/publications/:publication/pitches',async(request,reply)=>{
  const result=await command(request,async(client,pub,actor)=>{
    const input=pitchInputSchema.parse(request.body);
    for(const url of input.startingSources) requireFixtureSource(pub,url);
    const uniqueModels=[...new Set(input.modelIds)];
    if(uniqueModels.length!==input.modelIds.length) throw new HttpError(422,'Duplicate model IDs');
    const count=(await client.query('SELECT count(*)::int AS n FROM catalog_model WHERE publication_id=$1 AND id=ANY($2::uuid[])',[pub.id,input.modelIds])).rows[0].n;
    if(count!==input.modelIds.length) throw new HttpError(404,'Catalog model not found');
    if(!pub.config.formats?.includes(input.format)) throw new HttpError(422,'Format is not enabled');
    const key=pitchKey(input);
    const pitch=(await client.query(`INSERT INTO pitch(publication_id,origin,format,angle,reader_question,why_now,starting_sources,pitch_key,actor) VALUES($1,'editor',$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(publication_id,pitch_key) DO NOTHING RETURNING id`,[pub.id,input.format,input.angle,input.readerQuestion,input.whyNow,JSON.stringify(input.startingSources),key,actor])).rows[0];
    if(!pitch) throw new HttpError(409,'Pitch overlaps an existing or selected pitch');
    for(const modelId of input.modelIds) await client.query('INSERT INTO pitch_model(publication_id,pitch_id,model_id) VALUES($1,$2,$3)',[pub.id,pitch.id,modelId]);
    return {status:201,body:{pitchId:pitch.id,status:'proposed'}};
  }); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/pitches/propose',async(request,reply)=>{
  const result=await command(request,async(client,pub)=>{
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,stage,config_version) VALUES($1,'propose_pitches',$2) RETURNING id`,[pub.id,pub.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'propose_pitches')`,[pub.id,run.id]);
    return {status:202,body:{runId:run.id}};
  }); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/pitches/:id/select',async(request,reply)=>{
  const result=await command(request,async(client,pub,actor)=>{
    const pitch=(await client.query('SELECT * FROM pitch WHERE publication_id=$1 AND id=$2 FOR UPDATE',[pub.id,params(request).id])).rows[0];
    if(!pitch) throw new HttpError(404,'Pitch not found');
    if(pitch.status!=='proposed') throw new HttpError(409,'Pitch already decided');
    const source=requireFixtureSource(pub,pitch.starting_sources[0]);
    await client.query(`INSERT INTO source_item(publication_id,canonical_url,checksum,snapshot,adapter) VALUES($1,$2,$3,$4,'fixture') ON CONFLICT(publication_id,canonical_url) DO NOTHING`,[pub.id,source.canonicalUrl,source.checksum,source]);
    const item=(await client.query('SELECT id FROM source_item WHERE publication_id=$1 AND canonical_url=$2',[pub.id,source.canonicalUrl])).rows[0];
    const version=(await client.query(`INSERT INTO source_version(publication_id,source_item_id,checksum,snapshot,response_metadata) VALUES($1,$2,$3,$4,$5) ON CONFLICT(publication_id,source_item_id,checksum) DO UPDATE SET checksum=EXCLUDED.checksum RETURNING id`,[pub.id,item.id,source.checksum,source,{provider:'fixture',origin:'selected-pitch'}])).rows[0];
    const story=(await client.query(`INSERT INTO story(publication_id,source_item_id,status,event_key) VALUES($1,$2,'research',$3) RETURNING id`,[pub.id,item.id,`pitch:${pitch.id}`])).rows[0];
    await client.query(`INSERT INTO story_source(publication_id,story_id,source_item_id,relation) VALUES($1,$2,$3,'primary')`,[pub.id,story.id,item.id]);
    await client.query(`UPDATE pitch SET status='selected',selected_story_id=$1,actor=$2,decided_at=now() WHERE id=$3`,[story.id,actor,pitch.id]);
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,source_item_id,source_version_id,pitch_id,stage,config_version) VALUES($1,$2,$3,$4,'research',$5) RETURNING id`,[pub.id,item.id,version.id,pitch.id,pub.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'research')`,[pub.id,run.id]);
    await client.query(`INSERT INTO audit_event(publication_id,actor,action,detail) VALUES($1,$2,'pitch_selected',$3)`,[pub.id,actor,{pitchId:pitch.id,storyId:story.id}]);
    return {status:202,body:{runId:run.id,storyId:story.id}};
  }); return reply.status(result.status).send(result.body);
});
app.get('/v1/editor/publications/:publication/stories',async(request)=>{ const {pub}=await scope(params(request).publication,token(request),'editor'); return (await pool.query('SELECT * FROM story WHERE publication_id=$1 ORDER BY id',[pub.id])).rows; });
app.get('/v1/editor/publications/:publication/articles/:id/revisions/:revisionId',async(request)=>{
  const {pub}=await scope(params(request).publication,token(request),'editor'); const p=params(request);
  const row=(await pool.query(`SELECT r.*,v.outcome,v.findings,a.actor AS approved_by,COALESCE((SELECT jsonb_agg(jsonb_build_object('findingId',o.finding_id,'reason',o.reason,'actor',o.actor) ORDER BY o.finding_id) FROM finding_override o WHERE o.publication_id=r.publication_id AND o.revision_id=r.id),'[]'::jsonb) AS overrides FROM revision r JOIN article ar ON ar.id=r.article_id AND ar.publication_id=r.publication_id LEFT JOIN verification v ON v.publication_id=r.publication_id AND v.revision_id=r.id LEFT JOIN approval a ON a.publication_id=r.publication_id AND a.revision_id=r.id WHERE r.publication_id=$1 AND r.article_id=$2 AND r.id=$3`,[pub.id,p.id,p.revisionId])).rows[0];
  if(!row) throw new HttpError(404,'Revision not found'); return row;
});
app.post('/v1/editor/publications/:publication/articles/:id/revisions',async(request,reply)=>{
  const result=await command(request,async(client,pub)=>{
    const input=draftSchema.parse(request.body), p=params(request);
    const article=(await client.query('SELECT * FROM article WHERE publication_id=$1 AND id=$2 FOR UPDATE',[pub.id,p.id])).rows[0]; if(!article) throw new HttpError(404,'Article not found');
    const current=(await client.query('SELECT number,evidence FROM revision WHERE publication_id=$1 AND id=$2',[pub.id,article.current_revision_id])).rows[0];
    const revision=(await client.query('INSERT INTO revision(publication_id,article_id,number,title,summary,body,evidence) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,number',[pub.id,article.id,current.number+1,input.title,input.summary,JSON.stringify(input.body),JSON.stringify(current.evidence)])).rows[0];
    await client.query('UPDATE article SET current_revision_id=$1 WHERE id=$2',[revision.id,article.id]);
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,article_id,revision_id,stage,config_version) VALUES($1,$2,$3,'verify',$4) RETURNING id`,[pub.id,article.id,revision.id,pub.config_version])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'verify')`,[pub.id,run.id]);
    return {status:202,body:{revisionId:revision.id,runId:run.id}};
  }); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/articles/:id/revisions/:revisionId/approve',async(request,reply)=>{
  const result=await command(request,async(client,pub,actor,memberRole)=>{
    const {overrides}=approveSchema.parse(request.body??{});
    const p=params(request), article=(await client.query('SELECT current_revision_id FROM article WHERE publication_id=$1 AND id=$2 FOR UPDATE',[pub.id,p.id])).rows[0];
    if(!article) throw new HttpError(404,'Article not found'); if(article.current_revision_id!==p.revisionId) throw new HttpError(409,'Stale revision');
    const verification=(await client.query('SELECT outcome,findings FROM verification WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rows[0];
    if(!verification) throw new HttpError(409,'Revision is not verified');
    if(verification.outcome==='blocked') throw new HttpError(409,'Revision is blocked by verification');
    // The first approval and its overrides are final. Repeating the command changes nothing.
    if((await client.query('SELECT 1 FROM approval WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rowCount) return {status:200,body:{approved:true,revisionId:p.revisionId}};
    const ids=overrides.map(o=>o.findingId);
    if(new Set(ids).size!==ids.length || ids.some(id=>!verification.findings.some((f:{id:string})=>f.id===id))) throw new HttpError(422,'Overrides must name each finding of this revision at most once');
    if(overrides.length && memberRole!=='publisher') throw new HttpError(404,'Record not found');
    if(!releasable(verification,ids)) throw new HttpError(409,'Every review finding needs an override');
    await client.query('INSERT INTO approval(publication_id,revision_id,actor) VALUES($1,$2,$3)',[pub.id,p.revisionId,actor]);
    for(const o of overrides) await client.query('INSERT INTO finding_override(publication_id,revision_id,finding_id,reason,actor) VALUES($1,$2,$3,$4,$5)',[pub.id,p.revisionId,o.findingId,o.reason,actor]);
    const overridden=overrides.map(o=>({...verification.findings.find((f:{id:string})=>f.id===o.findingId),overrideReason:o.reason}));
    await client.query(`INSERT INTO audit_event(publication_id,article_id,actor,action,detail) VALUES($1,$2,$3,'approve',$4)`,[pub.id,p.id,actor,{revisionId:p.revisionId,overridden}]);
    return {status:200,body:{approved:true,revisionId:p.revisionId}};
  }); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/articles/:id/revisions/:revisionId/publish',async(request,reply)=>{
  const result=await command(request,async(client,pub,actor)=>{
    if(!publishingEnabled()) throw new HttpError(409,'Publishing disabled'); const p=params(request), input=publishSchema.parse(request.body??{});
    const article=(await client.query('SELECT * FROM article WHERE publication_id=$1 AND id=$2 FOR UPDATE',[pub.id,p.id])).rows[0]; if(!article) throw new HttpError(404,'Article not found');
    if(pub.config.release?.pause===true) throw new HttpError(409,'Publication releases are paused');
    if(article.current_revision_id!==p.revisionId) throw new HttpError(409,'Stale revision');
    const approved=(await client.query('SELECT 1 FROM approval WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rowCount; if(!approved) throw new HttpError(409,'Approval required');
    const verification=(await client.query('SELECT outcome,findings FROM verification WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rows[0];
    const overrides=(await client.query('SELECT finding_id FROM finding_override WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rows.map(row=>row.finding_id);
    if(!releasable(verification,overrides)) throw new HttpError(409,'Revision is not verified');
    if(article.status==='unpublished' && (await client.query('SELECT 1 FROM release WHERE publication_id=$1 AND revision_id=$2',[pub.id,p.revisionId])).rowCount) throw new HttpError(409,'Withdrawn revision cannot be republished; save a new revision');
    const run=(await client.query(`INSERT INTO workflow_run(publication_id,article_id,revision_id,stage,config_version,correction_note,release_generation) VALUES($1,$2,$3,'release',$4,$5,$6) RETURNING id`,[pub.id,p.id,p.revisionId,pub.config_version,input.correctionNote??null,article.release_generation])).rows[0];
    await client.query(`INSERT INTO outbox(publication_id,run_id,stage) VALUES($1,$2,'release')`,[pub.id,run.id]);
    await client.query(`INSERT INTO audit_event(publication_id,article_id,actor,action,detail) VALUES($1,$2,$3,'release_requested',$4)`,[pub.id,p.id,actor,{revisionId:p.revisionId}]);
    return {status:202,body:{runId:run.id}};
  },'publisher'); return reply.status(result.status).send(result.body);
});
app.post('/v1/editor/publications/:publication/articles/:id/unpublish',async(request,reply)=>{
  const result=await command(request,async(client,pub,actor)=>{
    const reason=(request.body as any)?.reason; if(typeof reason!=='string'||!reason.trim()) throw new HttpError(422,'Reason required');
    const row=(await client.query('UPDATE article SET public_revision_id=NULL,status=\'unpublished\',release_generation=release_generation+1 WHERE publication_id=$1 AND id=$2 RETURNING id',[pub.id,params(request).id])).rows[0]; if(!row) throw new HttpError(404,'Article not found');
    await client.query(`INSERT INTO audit_event(publication_id,article_id,actor,action,detail) VALUES($1,$2,$3,'unpublish',$4)`,[pub.id,row.id,actor,{reason}]); return {status:200,body:{unpublished:true}};
  },'publisher'); return reply.status(result.status).send(result.body);
});
app.get('/v1/publications/:publication/models',async(request)=>{
  const {pub}=await scope(params(request).publication);
  return (await pool.query('SELECT id,stable_id,name,vehicle_type,aliases,market_scope FROM catalog_model WHERE publication_id=$1 ORDER BY name',[pub.id])).rows;
});
app.get('/v1/publications/:publication/models/:model/generations',async(request)=>{
  const {pub}=await scope(params(request).publication);
  const model=(await pool.query('SELECT id FROM catalog_model WHERE publication_id=$1 AND stable_id=$2',[pub.id,params(request).model])).rows[0];
  if(!model) throw new HttpError(404,'Model not found');
  return (await pool.query(`SELECT g.stable_id,g.name,g.start_year,g.end_year,g.market_scope,COALESCE((SELECT jsonb_agg(jsonb_build_object('stableId',v.stable_id,'name',v.name,'marketScope',v.market_scope)) FROM catalog_variant v WHERE v.publication_id=g.publication_id AND v.generation_id=g.id),'[]'::jsonb) AS variants FROM catalog_generation g WHERE g.publication_id=$1 AND g.model_id=$2 ORDER BY g.start_year NULLS LAST,g.name`,[pub.id,model.id])).rows;
});
app.get('/v1/publications/:publication/articles',async(request)=>{
  const {pub}=await scope(params(request).publication); const q=filterSchema.parse(request.query);
  const rows=(await pool.query(`SELECT a.slug,a.format,r.title,r.summary,r.number,r.created_at FROM article a JOIN revision r ON r.id=a.public_revision_id AND r.publication_id=a.publication_id WHERE a.publication_id=$1 AND ($2::text IS NULL OR a.slug>$2) AND ($3::text IS NULL OR a.format=$3) AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM article_model am JOIN catalog_model m ON m.id=am.model_id AND m.publication_id=am.publication_id WHERE am.publication_id=a.publication_id AND am.article_id=a.id AND m.stable_id=$4)) ORDER BY a.slug LIMIT 21`,[pub.id,q.cursor??null,q.format??null,q.model??null])).rows;
  const items=rows.slice(0,20);
  // The extra row only shows that another page exists.
  return {items,nextCursor:rows.length>items.length?items[items.length-1].slug:null};
});
app.get('/v1/publications/:publication/articles/:slug',async(request)=>{
  const {pub}=await scope(params(request).publication); const row=(await pool.query(`SELECT a.slug,a.format,r.title,r.summary,r.body,r.number,rel.correction_note FROM article a JOIN revision r ON r.id=a.public_revision_id AND r.publication_id=a.publication_id LEFT JOIN release rel ON rel.publication_id=a.publication_id AND rel.revision_id=r.id WHERE a.publication_id=$1 AND a.slug=$2`,[pub.id,params(request).slug])).rows[0];
  if(!row) throw new HttpError(404,'Article not found'); return row;
});
app.get('/v1/editor/publications/:publication/audit',async(request)=>{const {pub}=await scope(params(request).publication,token(request),'editor');return (await pool.query('SELECT action,detail,created_at FROM audit_event WHERE publication_id=$1 ORDER BY created_at',[pub.id])).rows;});

await app.listen({host:process.env.HOST??'127.0.0.1',port:Number(process.env.PORT??3000)});
