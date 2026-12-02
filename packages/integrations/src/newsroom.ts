import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';

export const NEWSROOM_FEED='https://newsroom.bmwgroup.com/global/feed/en';
const host='newsroom.bmwgroup.com';
const maxBytes=512_000;
function publicAddress(address:string):boolean {
  const family=isIP(address);
  if(family===4) {
    const [a,b]=address.split('.').map(Number);
    return !(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===192&&b===0)||(a===198&&b>=18&&b<=19));
  }
  if(family===6) {const s=address.toLowerCase();return !(s==='::'||s==='::1'||s.startsWith('fc')||s.startsWith('fd')||s.startsWith('fe8')||s.startsWith('fe9')||s.startsWith('fea')||s.startsWith('feb')||s.startsWith('::ffff:'));}
  return false;
}
export async function fetchNewsroomFeed(url=NEWSROOM_FEED,redirects=0):Promise<string> {
  const target=new URL(url);
  if(target.protocol!=='https:'||target.hostname!==host||target.username||target.password||target.port||redirects>2) throw new Error('Newsroom URL rejected');
  const addresses=await lookup(host,{all:true,verbatim:true});
  if(!addresses.length||addresses.some(entry=>!publicAddress(entry.address))) throw new Error('Newsroom DNS address rejected');
  const pinned=addresses[0];
  return new Promise((resolve,reject)=>{
    const req=https.get(target,{headers:{'user-agent':'BMWEditorialBot/0.2 (local opt-in; contact owner)','accept':'application/xml'},lookup:(_hostname,_options,callback)=>callback(null,pinned.address,pinned.family)},response=>{
      if(response.statusCode && [301,302,303,307,308].includes(response.statusCode)) {
        const location=response.headers.location;response.resume();
        if(!location) return reject(new Error('Redirect without location'));
        fetchNewsroomFeed(new URL(location,target).toString(),redirects+1).then(resolve,reject);return;
      }
      if(response.statusCode!==200) {response.resume();reject(new Error(`Newsroom returned ${response.statusCode}`));return;}
      if(!String(response.headers['content-type']??'').includes('xml')) {response.resume();reject(new Error('Newsroom returned non-XML content'));return;}
      let size=0;const chunks:Buffer[]=[];
      response.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>maxBytes){req.destroy(new Error('Newsroom feed exceeds size limit'));return;}chunks.push(chunk);});
      response.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error',reject);
    });
    req.setTimeout(10_000,()=>req.destroy(new Error('Newsroom timeout')));
    req.on('error',reject);
  });
}
const itemSchema=z.object({title:z.string().min(1),link:z.string().url(),guid:z.string().url(),description:z.string().optional(),'content:encoded':z.string().optional(),pubDate:z.string().optional()});
export const newsroomSourceSchema=z.object({canonicalUrl:z.string().url(),checksum:z.string().regex(/^[a-f0-9]{64}$/),title:z.string().min(1),summary:z.string(),body:z.string().min(1).max(1000),eventKey:z.string().min(1),action:z.literal('new'),market:z.literal('unknown'),variant:z.null(),candidateImage:z.literal(false),publishedAt:z.string().nullable()});
function plain(html:string):string {return html.replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/\s+/g,' ').trim();}
export function parseNewsroomFeed(xml:string,limit=5) {
  if(xml.length>maxBytes) throw new Error('Newsroom feed exceeds size limit');
  const parsed=new XMLParser({ignoreAttributes:true,processEntities:false}).parse(xml);
  const items=parsed?.rss?.channel?.item;
  if(!items) throw new Error('Newsroom RSS items missing');
  const entries=Array.isArray(items)?items:[items];
  return entries.slice(0,Math.min(Math.max(limit,0),10)).map(raw=>{
    const item=itemSchema.parse(raw);
    const url=new URL(item.link),guid=new URL(item.guid);
    if(url.protocol!=='https:'||url.hostname!==host||guid.hostname!==host||!url.pathname.startsWith('/global/')) throw new Error('Newsroom item URL rejected');
    const summary=plain(item.description??'').slice(0,600);
    const fullBody=plain(item['content:encoded']??item.description??'');
    const body=fullBody.slice(0,1000);
    const title=plain(item.title).slice(0,240);
    const eventKey=`newsroom:${guid.pathname}`;
    return newsroomSourceSchema.parse({canonicalUrl:url.toString(),checksum:createHash('sha256').update([title,fullBody].join('\n')).digest('hex'),title,summary,body,eventKey,action:'new',market:'unknown',variant:null,candidateImage:false,publishedAt:item.pubDate??null});
  });
}
