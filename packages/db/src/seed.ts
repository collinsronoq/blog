import { pool } from './index.js';
try {
  for (const [slug, brand] of [['bmw-world','BMW'],['second-test','Example Motors']]) {
    await pool.query(`INSERT INTO publication(slug,config) VALUES($1,$2) ON CONFLICT(slug) DO NOTHING`, [slug, {brand, locale:'en', formats:['news-brief'], release:{autoPublish:false, imageOptional:true}, sourcePolicy:'fixture-v1'}]);
    const publication=(await pool.query('SELECT id,config FROM publication WHERE slug=$1',[slug])).rows[0];
    if(publication.config.phase3SeedVersion!==1) {
      const bmw=slug==='bmw-world';
      const config={...publication.config,phase3SeedVersion:1,sourceAdapters:bmw?['bmw-newsroom']:[],sourcePolicy:bmw?'fixture-bmw-v1':'fixture-example-v1',fixtureSourcePrefix:bmw?'https://fixture.local/bmw/':'https://fixture.local/second/',formats:['news-brief','model-guide','technology-explainer'],terminology:bmw?'generation':'series',release:{...publication.config.release,autoPublish:false,imageOptional:true,pause:!bmw},schedule:{enabled:false,proposalIntervalMinutes:1440},evergreenSeedSource:bmw?'https://fixture.local/bmw/guide-3-series':'https://fixture.local/second/guide-alpha'};
      await pool.query('UPDATE publication SET config=$1,config_version=config_version+1 WHERE id=$2',[config,publication.id]);
    }
    await pool.query(`INSERT INTO publication_config_version(publication_id,version,config) SELECT id,config_version,config FROM publication WHERE id=$1 ON CONFLICT DO NOTHING`,[publication.id]);
    await pool.query(`INSERT INTO membership(publication_id,actor,role) SELECT id,'local-editor','publisher' FROM publication WHERE slug=$1 ON CONFLICT DO NOTHING`, [slug]);
    const stableId=slug==='bmw-world'?'bmw-3-series':'example-alpha';
    const name=slug==='bmw-world'?'3 Series':'Alpha';
    await pool.query(`INSERT INTO catalog_model(publication_id,stable_id,name,vehicle_type,aliases,market_scope) VALUES($1,$2,$3,'car',$4,'worldwide') ON CONFLICT(publication_id,stable_id) DO NOTHING`,[publication.id,stableId,name,JSON.stringify([])]);
    const model=(await pool.query('SELECT id FROM catalog_model WHERE publication_id=$1 AND stable_id=$2',[publication.id,stableId])).rows[0];
    await pool.query(`INSERT INTO catalog_generation(publication_id,model_id,stable_id,name,market_scope) VALUES($1,$2,$3,$4,'worldwide') ON CONFLICT(publication_id,model_id,stable_id) DO NOTHING`,[publication.id,model.id,slug==='bmw-world'?'fixture-g20':'fixture-a1',slug==='bmw-world'?'G20':'A1']);
    const generation=(await pool.query('SELECT id FROM catalog_generation WHERE publication_id=$1 AND model_id=$2',[publication.id,model.id])).rows[0];
    await pool.query(`INSERT INTO catalog_variant(publication_id,generation_id,stable_id,name,market_scope) VALUES($1,$2,$3,$4,'unknown') ON CONFLICT(publication_id,generation_id,stable_id) DO NOTHING`,[publication.id,generation.id,slug==='bmw-world'?'fixture-330i':'fixture-base',slug==='bmw-world'?'330i':'Base']);
  }
  console.log('seeded two publications');
} finally { await pool.end(); }
