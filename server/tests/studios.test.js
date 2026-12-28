const test=require('node:test');const assert=require('node:assert/strict');
const {quote,presets,MODELS}=require('../config/studios');
const {validate,providerUrl,narration,imagePrompt,motionPrompt}=require('../services/studioInputs');
const {createProcessor,claim,runOne}=require('../services/studioWorker');
const {beginGeneration}=require('../services/quickAdCredits');
const {quickAdsDb}=require('./helpers/quickAdsDb');
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTf8AAAAASUVORK5CYII=','base64');
const file={buffer:image,mimetype:'image/png'};
const env={ADMIN_EMAIL:'owner@example.test',USD_NGN_RATE:'1500',STUDIO_MIN_MARGIN:'0.2',STUDIO_OVERHEAD_USD:'0.1',STUDIO_ENABLED_MODES:'product_studio,auto_cinematic,fashion_model_5s,auto_voiceover',STUDIO_WORKER_ENABLED:'true',FAL_KEY:'mock',CLOUDINARY_CLOUD_NAME:'mock',CLOUDINARY_API_KEY:'mock',CLOUDINARY_API_SECRET:'mock',STUDIO_MODEL_HAUSA_MALE:'https://res.cloudinary.com/demo/model.png'};
const user={id:'owner',role:'company',status:'active',quickAdCredits:20,quickAdFreePreviewUsed:true};
async function seed(mode='product_studio',input={}){const db=quickAdsDb([user]);const q=quote(mode,env);const {generation}=await beginGeneration(db,{userId:'owner',key:'request-123',style:'studio',model:q.video,creditCost:q.credits,allowFreePreview:false,provider:'studios',leaseMs:86400000});await db.QuickAdGeneration.updateOne({id:generation.id},{$set:{studioInput:{mode,category:'shoes',style:'luxury',...input},sourceImageUrls:['https://res.cloudinary.com/demo/front.png','https://res.cloudinary.com/demo/back.png'],branding:{mode:'none'},outputDurationSeconds:q.duration}});return {db,id:generation.id};}
function processor(options={}){const calls=[];const process=createProcessor({planVehicle:async input=>({sceneOrder:[0,1,0],shots:['push_in','pan','detail'],script:narration(input)}),persistImage:async(c,url,id)=>({public_id:id,secure_url:url}),getFal:async()=>({}),queue:async(fal,model,input,{onSubmitted,requestId})=>{calls.push({model,input,requestId});if(!requestId)await onSubmitted(`req-${calls.length}`);return {data:model===MODELS.image||model===MODELS.tryon?{images:[{url:'https://v3.fal.media/image.png'}]}:{video:{url:'https://v3.fal.media/video.mp4'}}};},persistVideo:async(c,url,g)=>({publicId:g.id,outputUrl:'https://res.cloudinary.com/demo/output.mp4'}),assemble:async(c,clips)=>({publicId:clips[0].publicId,outputUrl:'https://res.cloudinary.com/demo/assembled.mp4'}),...options});return {process,calls};}
test('pricing fails closed and protects lowest bundle margin',()=>{assert.equal(quote('auto_cinematic',{}).available,false);assert.equal(quote('auto_cinematic',env).available,true);assert.equal(quote('commercial_premium',{...env,OPENROUTER_API_KEY:'x',STUDIO_ENABLED_MODES:'commercial_premium'}).available,true);assert.equal(quote('commercial_standard',{...env,OPENROUTER_API_KEY:'x',STUDIO_ENABLED_MODES:'commercial_standard'}).available,false);assert.equal(quote('product_studio',{...env,STUDIO_CREDITS_PRODUCT_STUDIO:'-1'}).available,false);assert.equal(quote('auto_voiceover',env).available,false);assert.equal(presets(env).length,6);});
test('fashion model videos are live with provider keys even when pricing env is unset',()=>{const providers={FAL_KEY:'mock',CLOUDINARY_CLOUD_NAME:'mock',CLOUDINARY_API_KEY:'mock',CLOUDINARY_API_SECRET:'mock'};assert.equal(quote('fashion_model_5s',providers).available,true);assert.equal(quote('fashion_model_10s',providers).credits,3);assert.equal(quote('fashion_model_10s',providers).available,true);assert.equal(quote('product_studio',providers).available,true);assert.equal(quote('product_studio',providers).credits,1);assert.equal(quote('product_studio',{...providers,STUDIO_PRODUCT:'false'}).available,false);assert.equal(quote('product_studio',{...providers,USD_NGN_RATE:'1',STUDIO_MIN_MARGIN:'0.99',STUDIO_OVERHEAD_USD:'50'}).available,true);assert.equal(quote('auto_cinematic',providers).available,false);assert.equal(quote('fashion_model_5s',{...providers,STUDIO_FASHION_MODELS:'false'}).available,false);});
test('validation rejects spoofed files, unknown models, unsupported options and SSRF',()=>{assert.throws(()=>validate({mode:'product_studio',category:'shoes',style:'luxury'},[{buffer:Buffer.from('bad'),mimetype:'image/png'}]));assert.throws(()=>validate({mode:'fashion_mannequin'},[file]));assert.throws(()=>validate({mode:'fashion_model_5s',modelId:'unknown'},[file],presets(env)));for(const url of ['http://res.cloudinary.com/x','https://127.0.0.1/x','https://fal.media.evil.test/x','https://user:pass@fal.media/x'])assert.throws(()=>providerUrl(url));assert.equal(providerUrl('https://v3.fal.media/x'),'https://v3.fal.media/x');});
test('product presentation styles stay distinct and keep the uploaded product',()=>{const motions=new Set();for(const style of ['luxury','reveal','rotation','lifestyle']){const image=imagePrompt({mode:'product_studio',category:'shoes',style,instructions:'keep the red sole'});const motion=motionPrompt({mode:'product_studio',style});assert.match(image,/Preserve exact identity/);assert.match(image,/keep the red sole/);assert.match(motion,/Do not change product colour/);motions.add(motion);}assert.equal(motions.size,4);assert.match(imagePrompt({mode:'product_studio',category:'bags',style:'luxury',instructions:''}),/Clean Showcase/);assert.match(motionPrompt({mode:'product_studio',style:'reveal'}),/dolly-in/);});
test('vehicle script contains supplied facts without generated feature claims',()=>{const script=narration({vehicle:{year:'2018',manufacturer:'Toyota',vehicleModel:'Camry',dealership:'Prime Autos',location:'Lagos'}});assert.match(script,/2018 Toyota Camry/);assert.doesNotMatch(script,/accident|mileage|perfect|engine/);});
test('concurrent workers claim once and debit product credits exactly once',async()=>{const {db,id}=await seed();const jobs=await Promise.all([claim(db,id),claim(db,id)]);assert.equal(jobs.filter(Boolean).length,1);const {process,calls}=processor();await process(db,jobs.find(Boolean));const done=await db.QuickAdGeneration.findOne({id});assert.equal(done.status,'completed');assert.equal(done.creditsUsed,1);assert.equal(done.estimatedTotalCost,.43);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,19);assert.equal(await runOne(db,id,process),false);assert.equal(calls.length,2);});
test('try-on waits for approval and reuses the image after approval',async()=>{const {db,id}=await seed('fashion_model_5s',{modelId:'hausa_male',modelImage:env.STUDIO_MODEL_HAUSA_MALE,motion:'pose'});const {process,calls}=processor();await runOne(db,id,process);assert.equal((await db.QuickAdGeneration.findOne({id})).stage,'awaiting_approval');assert.equal(calls.length,1);assert.equal(calls[0].model,MODELS.image);assert.deepEqual(calls[0].input.image_urls,[env.STUDIO_MODEL_HAUSA_MALE,'https://res.cloudinary.com/demo/front.png']);assert.match(calls[0].input.prompt,/exact garment/);assert.match(calls[0].input.prompt,/full outfit/);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);assert.equal(await runOne(db,id,process),false);await db.QuickAdGeneration.updateOne({id},{$set:{approvedAt:new Date(),stage:'queued'}});await runOne(db,id,process);assert.equal((await db.QuickAdGeneration.findOne({id})).creditsUsed,2);assert.equal(calls.length,2);assert.equal(calls[1].model,MODELS.motion);assert.equal(calls[1].input.start_image_url,'https://v3.fal.media/image.png');assert.equal(calls[1].input.generate_audio,false);});
test('auto generates two five-second clips without enhancing originals by default',async()=>{const {db,id}=await seed('auto_cinematic',{enhance:false,vehicle:{dealership:'Prime'}});const {process,calls}=processor();await runOne(db,id,process);assert.equal(calls.length,2);assert.ok(calls.every(c=>c.model===MODELS.motion&&c.input.duration==='5'));assert.equal((await db.QuickAdGeneration.findOne({id})).creditsUsed,4);});
test('ambiguous submission never resubmits or debits',async()=>{const {db,id}=await seed();await db.QuickAdGeneration.updateOne({id},{$set:{studioAssets:{image0:{model:MODELS.image,submitting:true}}}});const {process,calls}=processor();await runOne(db,id,process);assert.equal(calls.length,0);assert.equal((await db.QuickAdGeneration.findOne({id})).failureCode,'RECONCILIATION_REQUIRED');assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);});
test('restart recovery uses saved provider request IDs',async()=>{const {db,id}=await seed();await db.QuickAdGeneration.updateOne({id},{$set:{studioAssets:{image0:{model:MODELS.image,submitting:true,requestId:'existing-request'}}}});const {process,calls}=processor();await runOne(db,id,process);assert.equal(calls[0].requestId,'existing-request');assert.equal((await db.QuickAdGeneration.findOne({id})).status,'completed');});
test('branding retry preserves media without repeating paid jobs',async()=>{const {db,id}=await seed();await db.QuickAdGeneration.updateOne({id},{$set:{branding:{mode:'name',name:'Store'}}});let attempts=0;const {process,calls}=processor({brand:async(c,g)=>{if(++attempts===1)throw new Error('temporary');return g.media;}});await runOne(db,id,process);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);await db.QuickAdGeneration.updateOne({id},{$set:{workerUntil:new Date(0)}});await runOne(db,id,process);assert.equal(calls.length,2);assert.equal((await db.QuickAdGeneration.findOne({id})).status,'completed');});
const {once}=require('node:events');const {Writable}=require('node:stream');const express=require('express');
const {createStudiosRouter}=require('../routes/studios');
const {createQuickAdMediaRouter}=require('../routes/quickAdMedia');
async function api(t){const db=quickAdsDb([user]);const app=express();app.use(express.json());app.locals.db=db;const authenticate=(req,res,next)=>{if(!req.headers.authorization)return res.sendStatus(401);req.user={id:req.headers['x-owner']||'owner',email:req.headers['x-owner'] ? 'customer@example.test' : env.ADMIN_EMAIL,role:'company'};next();};const cloudinary={uploader:{upload_stream(settings,callback){return new Writable({write(c,e,done){done();},final(done){callback(null,{public_id:settings.public_id,secure_url:`https://res.cloudinary.com/demo/${settings.public_id}.png`});done();}});}}};app.use('/studios',createStudiosRouter({env,cloudinary,authenticate}));app.use('/media',createQuickAdMediaRouter({authenticate,cloudinaryClient:cloudinary}));const server=app.listen(0);await once(server,'listening');t.after(()=>server.close());return {db,base:`http://127.0.0.1:${server.address().port}`};}
const headers={Authorization:'Bearer mock','Idempotency-Key':'request-123'};
function form(){const f=new FormData();f.append('mode','product_studio');f.append('category','shoes');f.append('style','luxury');f.append('images',new Blob([image],{type:'image/png'}),'shoe.png');return f;}
test('API requires authentication, queues durably and reuses idempotency keys',async t=>{const {base,db}=await api(t);assert.equal((await fetch(`${base}/studios/jobs`,{method:'POST',body:form()})).status,401);const first=await fetch(`${base}/studios/jobs`,{method:'POST',headers,body:form()});assert.equal(first.status,202);const job=await first.json();const again=await fetch(`${base}/studios/jobs`,{method:'POST',headers,body:form()});assert.equal(again.status,200);assert.equal((await again.json()).generationId,job.generationId);assert.equal((await db.QuickAdGeneration.find({})).length,1);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);assert.ok((await db.QuickAdGeneration.findOne({id:job.generationId})).sourceImageUrls.length);});
test('API rejects unknown modes and request keys before uploads or reservation',async t=>{const {base,db}=await api(t);let f=form();f.set('mode','expensive-fake');assert.equal((await fetch(`${base}/studios/jobs`,{method:'POST',headers,body:f})).status,400);assert.equal((await fetch(`${base}/studios/jobs`,{method:'POST',headers:{Authorization:'Bearer mock'},body:form()})).status,400);assert.equal((await db.QuickAdGeneration.find({})).length,0);});
test('history metadata editing and deletion enforce ownership without changing credits',async t=>{const {base,db}=await api(t);await db.QuickAdGeneration.create({id:'ad1',userId:'owner',status:'completed',title:'Original',creditUsed:true,creditsUsed:7});const json={...headers,'Content-Type':'application/json'};assert.equal((await fetch(`${base}/media/generations/ad1`,{method:'PATCH',headers:{...json,'x-owner':'other'},body:JSON.stringify({title:'Wrong'})})).status,404);assert.equal((await fetch(`${base}/media/generations/ad1`,{method:'PATCH',headers:json,body:JSON.stringify({title:'Updated'})})).status,200);assert.equal((await db.QuickAdGeneration.findOne({id:'ad1'})).title,'Updated');assert.equal((await fetch(`${base}/media/generations/ad1`,{method:'DELETE',headers:{...headers,'x-owner':'other'}})).status,404);assert.equal((await fetch(`${base}/media/generations/ad1`,{method:'DELETE',headers})).status,200);assert.equal((await fetch(`${base}/media/generations/ad1`,{headers})).status,404);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);assert.equal((await db.QuickAdGeneration.findOne({id:'ad1'})).creditsUsed,7);});
test('approval and cancellation are owner-scoped',async t=>{const {base,db}=await api(t);await db.QuickAdGeneration.create({id:'tryon1',userId:'owner',provider:'studios',status:'pending',stage:'awaiting_approval',sourceImageUrls:['https://res.cloudinary.com/demo/outfit.png'],studioAssets:{tryon:{url:'https://v3.fal.media/image.png'}}});assert.equal((await fetch(`${base}/studios/jobs/tryon1/approve`,{method:'POST',headers:{...headers,'x-owner':'other'}})).status,409);assert.equal((await fetch(`${base}/studios/jobs/tryon1/redo`,{method:'POST',headers})).status,202);assert.equal((await db.QuickAdGeneration.findOne({id:'tryon1'})).tryonRedos,1);assert.equal((await db.QuickAdGeneration.findOne({id:'tryon1'})).stage,'queued');assert.equal((await db.QuickAdGeneration.findOne({id:'tryon1'})).studioAssets.tryon,undefined);assert.equal((await fetch(`${base}/studios/jobs/tryon1/redo`,{method:'POST',headers})).status,409);await db.QuickAdGeneration.updateOne({id:'tryon1'},{$set:{stage:'awaiting_approval'}});assert.equal((await fetch(`${base}/studios/jobs/tryon1/approve`,{method:'POST',headers})).status,200);assert.equal((await db.QuickAdGeneration.findOne({id:'tryon1'})).stage,'queued');assert.equal((await fetch(`${base}/studios/jobs/tryon1/approve`,{method:'POST',headers})).status,409);});
test('voiceover rejects speech that overruns video, retains completed clips and does not charge',async()=>{const {db,id}=await seed('auto_voiceover',{vehicle:{year:'2018',manufacturer:'Toyota',vehicleModel:'Camry',dealership:'Prime',location:'Lagos'},enhance:false});const {process,calls}=processor({speechFetch:async()=>({ok:true,json:async()=>({audio_base64:'AA==',alignment:{character_end_times_seconds:[18]}})})});await runOne(db,id,process);assert.equal(calls.length,3);const job=await db.QuickAdGeneration.findOne({id});assert.equal(job.status,'failed');assert.equal(job.failureCode,'RECONCILIATION_REQUIRED');assert.ok(job.media.publicId);assert.equal((await db.User.findOne({id:'owner'})).quickAdCredits,20);});

test('built-in model selection trusts server assets, not user reference URLs',()=>{
 const models=presets({});
 const input=validate({mode:'fashion_model_5s',modelId:models[0].id,modelImage:'https://evil.test/face',modelAssetKey:'../../secret',background:'studio',motion:'pose'},[file],models);
 assert.equal(input.modelAssetKey,'amina-v1'); assert.equal(input.modelImage,undefined);
 const fs=require('node:fs'),path=require('node:path');
 assert.deepEqual(models,require('../../client/src/data/fashionModels.json'));
 for(const model of models){assert.ok(fs.statSync(path.join(__dirname,'../assets/fashion-models',`${model.assetKey}.webp`)).size>1000);assert.ok(fs.statSync(path.join(__dirname,'../../client/public',model.image)).size>1000);}
});
test('built-in reference stays fixed across approval and garment input remains separate',async()=>{
 const {db,id}=await seed('fashion_model_5s',{modelId:'hausa_female',modelAssetKey:'amina-v1',motion:'pose'});
 const uploads=[];
 const {process,calls}=processor({cloudinary:{uploader:{upload:async(path,options)=>{uploads.push({path,options});return {secure_url:'https://res.cloudinary.com/demo/amina-v1.webp'};}}}});
 await runOne(db,id,process);
 assert.deepEqual(calls[0].input.image_urls,['https://res.cloudinary.com/demo/amina-v1.webp','https://res.cloudinary.com/demo/front.png']);
 assert.match(calls[0].input.prompt,/exact garment/);
 assert.equal((await db.QuickAdGeneration.findOne({id})).stage,'awaiting_approval');
 await db.QuickAdGeneration.updateOne({id},{$set:{approvedAt:new Date(),stage:'queued'}});
 await runOne(db,id,process);
 assert.equal(uploads.length,1); assert.equal(uploads[0].options.overwrite,false);
 assert.equal(calls.length,2); assert.equal(calls[1].input.start_image_url,'https://v3.fal.media/image.png');
 assert.match(calls[1].input.prompt,/No wardrobe changes/);
});
test('unknown bundled model asset cannot read arbitrary files',async()=>{
 const {resolveModelReference}=require('../services/fashionModels');
 await assert.rejects(resolveModelReference({}, {modelId:'hausa_female',modelAssetKey:'../../secret'}),/Unknown model/);
});

test('FASHN CDN results are accepted without trusting lookalike hosts', () => {
  assert.equal(providerUrl('https://cdn.fashn.ai/result.png'), 'https://cdn.fashn.ai/result.png');
  for (const url of ['https://cdn.fashn.ai.evil.test/result', 'https://evil.cdn.fashn.ai/result', 'http://cdn.fashn.ai/result', 'https://user@cdn.fashn.ai/result']) assert.throws(() => providerUrl(url));
});
test('finalization resumes stored media without paying for missing image checkpoints', async () => {
  const { db, id } = await seed();
  await db.QuickAdGeneration.updateOne({ id }, { $set: { media: { publicId: 'saved', outputUrl: 'https://res.cloudinary.com/demo/saved.mp4' }, studioAssets: {} } });
  const { process, calls } = processor();
  await runOne(db, id, process);
  assert.equal(calls.length, 0);
  assert.equal((await db.QuickAdGeneration.findOne({ id })).status, 'completed');
  assert.equal((await db.User.findOne({ id: 'owner' })).quickAdCredits, 19);
});
test('generic recovery never bypasses a studio voiceover', () => {
  const { recoverable } = require('../services/quickAdRecovery');
  assert.equal(recoverable({ provider: 'studios', status: 'failed', media: { publicId: 'saved' } }), false);
});
test('vehicle views follow uploaded order and showcase details are optional', () => {
  const result = validate({ mode: 'auto_cinematic', sourceViews: '["interior","front"]' }, [file, file]);
  assert.deepEqual(result.sourceViews, ['interior', 'front']);
  assert.throws(() => validate({ mode: 'auto_cinematic', sourceViews: '["front"]' }, [file, file]));
  assert.throws(() => validate({ mode: 'auto_voiceover' }, [file, file]), /manufacturer/);
});
test('voiceover includes optional facts and detects overlong scripts before submission', () => {
  const { narrationSummary } = require('../services/studioInputs');
  const vehicle = { year: '2020', manufacturer: 'Toyota', vehicleModel: 'Camry', price: '₦20m', mileage: '40000 km', features: 'Sunroof', contact: '08012345678' };
  const summary = narrationSummary({ vehicle });
  for (const fact of Object.values(vehicle)) assert.ok(summary.script.includes(fact));
  assert.equal(summary.withinLimit, true);
  assert.equal(narrationSummary({ vehicle: { ...vehicle, features: 'Long description '.repeat(40) } }).withinLimit, false);
});

test('ordinary accounts cannot enqueue an unreleased studio before reserving credits', async () => {
  const { createStudiosRouter } = require('../routes/studios');
  const router = createStudiosRouter({ env: { ...env, ADMIN_EMAIL: 'owner@example.test' } });
  for (const mode of ['product_studio', 'auto_cinematic', 'auto_voiceover']) {
    const res = { status(code) { this.code = code; return this; }, json() { return this; } };
    await router.enqueue({ user: { id: 'customer', role: 'company', email: 'customer@example.test' }, app: { locals: {} }, body: { mode } }, res);
    assert.equal(res.code, 403);
  }
});
