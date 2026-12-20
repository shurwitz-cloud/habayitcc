/** Local Postgres/Wasm fixture. Network, provider billing, and real email are never used. */
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname,'../src');
const dir = path.join(root,'app/admin/chai-payment-entry');
const partnerId = '11111111-1111-4111-a111-111111111111';
const fixtureEmail = 'pat_fixture@example.test';
const fixtureForm = {
  email:fixtureEmail, amount:'150',expectedMonthly:'150',day:'2026-12-18',method:'Cash',
  originalPayerNotes:'Keep private',generateReceipt:false,sendEmail:false,
};
process.env.RECEIPT_SIGNING_SECRET = 'synthetic-local-fixture-only';

let isolatedDb;
after(async()=>{ if (isolatedDb) await isolatedDb.close(); });
async function setup(t, opts={}) {
  if (!isolatedDb) {
    isolatedDb = new PGlite();
    await isolatedDb.exec(`create role anon; create role authenticated; create role service_role;
    create table public.chai_partners (id uuid primary key, first_name text not null, last_name text not null,
      email text not null, monthly_amount numeric(10,2), status text not null, company text, stripe_subscription_id text);
    create table public.donations (id uuid primary key default gen_random_uuid(), email text, amount numeric(10,2), created_at timestamptz);
    create table public.payments (id uuid primary key default gen_random_uuid(), source_type text not null, source_id uuid not null,
      amount numeric(10,2) not null, stripe_payment_intent_id text, status text not null, paid_at timestamptz,
      created_at timestamptz not null default now(), payment_method text, coverage_months integer);
    create table public.form_submissions (id uuid primary key default gen_random_uuid(), form_type text not null,
      source_id uuid, email text, payload jsonb not null default '{}', created_at timestamptz not null default now());
  `);
    const migration = path.join(root,'../supabase/migrations/0035_standalone_chai_renewal.sql');
    await isolatedDb.exec(fs.readFileSync(migration,'utf8'));
  }
  const pg=isolatedDb;
  await pg.exec('alter table form_submissions drop constraint if exists simulate_audit_failure; truncate form_submissions,payments,donations,chai_partners');
  if (!opts.noPartner) {
    await pg.query(`insert into public.chai_partners values ($1,'Pat','Fixture',$2,$3,'active',$4,$5)`,[partnerId,fixtureEmail,opts.monthly??150,opts.company??null,opts.processor??'existing-provider-id']);
    await pg.query(`insert into public.payments (source_type,source_id,amount,stripe_payment_intent_id,status,paid_at,created_at)
      values ('chai_partner',$1,150,'oct','succeeded','2026-10-01T12:00Z','2026-10-01T12:00Z'),
      ('chai_partner',$1,150,'nov','succeeded','2026-11-27T12:00Z','2026-11-27T12:00Z')`, [partnerId]);
  }
  const toIso=(r)=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,v instanceof Date?v.toISOString():v]));
  const allowed={payments:true,chai_partners:true,donations:true,form_submissions:true};
  const trace=[],mail=[],rpcArgs=[];
  function allowedIdentifier(value) { assert.match(value,/^[a-z_][a-z0-9_]*$/); return value; }
  const db={from(table){
    assert.ok(Object.hasOwn(allowed,table));
    let op='select',cols='',want='array',limit=null,ordering='',payload;
    const args=[],clauses=[];
    const bind=(v)=>`$${args.push(typeof v==='object'&&v!==null?JSON.stringify(v):v)}`;
    const q={
      select(value){cols=value.split(',').map(allowedIdentifier).join(',');return this;},
      eq(c,v){clauses.push(`${allowedIdentifier(c)}=${bind(v)}`);return this;},
      ilike(c,v){clauses.push(`${allowedIdentifier(c)} ilike ${bind(v)}`);return this;},
      in(c,v){clauses.push(`${allowedIdentifier(c)} in (${v.map(bind).join(',')})`);return this;},
      limit(v){assert.ok(Number.isSafeInteger(v)&&v>0);limit=v;return this;},
      order(c,o){ordering=` order by ${allowedIdentifier(c)}${o?.ascending===false?' desc':''}`;return this;},
      maybeSingle(){want='one';return this;},
      insert(v){op='insert';payload=v;return this;},
      update(v){op='update';payload=v;return this;},
      then(resolve,reject){return execute().then(resolve,reject);},
    };
    async function execute(){
      trace.push([op,table]);
      try {
        const where=clauses.length?` where ${clauses.join(' and ')}`:'';
        const returning=cols?` returning ${cols}`:'';
        let sql;
        if(op==='insert') sql=`insert into ${table} (${Object.keys(payload).map(allowedIdentifier).join(',')}) values (${Object.values(payload).map(bind).join(',')})${returning}`;
        else if(op==='update') sql=`update ${table} set ${Object.entries(payload).map(([k,v])=>`${allowedIdentifier(k)}=${bind(v)}`).join(',')}${where}${returning}`;
        else sql=`select ${cols} from ${table}${where}${ordering}${limit?` limit ${limit}`:''}`;
        const res=await pg.query(sql,args);
        if(want==='one'&&res.rows.length>1) return {data:null,error:{code:'fixture_ambiguous'}};
        return {data:want==='one'?(res.rows[0]?toIso(res.rows[0]):null):res.rows.map(toIso),error:null};
      } catch (err) {return {data:null,error:{code:err.code,message:err.message}};}
    }
    return q;
  },async rpc(name, params){
    assert.equal(name,'record_standalone_chai_renewal');
    trace.push(['rpc',name]);rpcArgs.push(structuredClone(params));
    if(opts.beforeRpc) await opts.beforeRpc(pg);
    const values=Object.values(params).map(v=>typeof v==='object'?JSON.stringify(v):v);
    try {
      const result=await pg.query(`select public.record_standalone_chai_renewal(${values.map((_,i)=>`$${i+1}`).join(',')}) as state`,values);
      return {data:result.rows[0].state,error:null};
    }catch(err){return {data:null,error:{code:err.code,message:err.message}};}
  }};
  const modules=new Map();
  function load(base){
    const file=fs.existsSync(`${base}.ts`)?`${base}.ts`:`${base}.tsx`;
    assert.match(file,/\/(chai-payment-entry|donation-finance-entry|lib\/(donations|programs|admin\/crm))\//);
    if(modules.has(file)) return modules.get(file).exports;
    const mod={exports:{}};modules.set(file,mod);
    function local(name){
      if(['node:crypto','crypto','react','react/jsx-runtime'].includes(name))return require(name);
      if(name==='server-only')return {};
      if(name==='@/lib/admin/auth')return {getAdminRole:async()=>opts.denied?'teacher':'admin',requireCapability:async(cap)=>{assert.equal(cap,'crm_finance');return !opts.denied;}};
      if(name==='@/components/admin/AdminLoginForm')return {AdminLoginForm:()=>React.createElement('h1',null,'Finance sign in')};
      if(name==='@/lib/supabase/server')return {createAdminClient:()=>{assert.ok(!opts.noDb);return db;},isServiceRoleConfigured:()=>true};
      if(name==='@/lib/email/client')return {getFromEmail:()=>opts.from??'info@habayitcc.org'};
      if(name==='@/lib/email/donation-receipt')return {
        buildAbsoluteReceiptUrl:p=>`https://preview.example.test${load(path.join(root,'lib/donations/receipt-url')).buildReceiptUrl(p)}`,
        sendDonationReceiptEmailFromRecord:async p=>{mail.push(p);return !opts.emailFailed;},
      };
      if(name.startsWith('@/'))return load(path.join(root,name.slice(2)));
      if(name.startsWith('.'))return load(path.resolve(path.dirname(file),name));
      assert.fail(`Unexpected dependency ${name}`);
    }
    const {outputText}=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
    new Function('require','module','exports',outputText)(local,mod,mod.exports);return mod.exports;
  }
  return {pg,trace,mail,rpcArgs,load,actions:load(path.join(dir,'actions'))};
}
async function record(f, input=fixtureForm) {
  const preview=await f.actions.previewChaiPayment(input);
  assert.equal(preview.state,'clear');
  return f.actions.saveChaiPayment(input,preview.previewTag,true);
}
const state=async(pg)=>{
  const {rows}=await pg.query('select (select count(*) from payments)::int as payments,(select count(*) from form_submissions)::int as forms');
  return rows[0];
};

test('safe page has no CRM route or reads on load; migration leaves old anchors unset',async t=>{
  const f=await setup(t,{noDb:true});
  const page=f.load(path.join(dir,'page'));
  const html=renderToStaticMarkup(await page.default());
  assert.match(html,/Existing Chai Partner payment/);
  assert.doesNotMatch(html,/href="\/admin\/crm|checked=""/);
  assert.equal(page.metadata.referrer,'no-referrer');
  assert.deepEqual(f.trace,[]);
  assert.deepEqual((await f.pg.query('select coverage_starts_at from payments')).rows,[{coverage_starts_at:null},{coverage_starts_at:null}]);
  const {rows}=await f.pg.query(`select has_function_privilege('anon',oid,'execute') as anon,
    has_function_privilege('authenticated',oid,'execute') as authenticated,
    has_function_privilege('service_role',oid,'execute') as service from pg_proc where proname='record_standalone_chai_renewal'`);
  assert.deepEqual(rows,[{anon:false,authenticated:false,service:true}]);
});

test('rate mismatch, non-whole month, no existing partner, and denied capability fail closed',async t=>{
  const f=await setup(t,{monthly:100});
  assert.equal((await f.actions.previewChaiPayment(fixtureForm)).state,'rate_mismatch');
  assert.deepEqual(await f.actions.previewChaiPayment({...fixtureForm,expectedMonthly:'100',amount:'250'}),{state:'non_whole',monthly:'100.00'});
  assert.equal((await f.actions.previewChaiPayment({...fixtureForm,email:'absent@example.test'})).state,'partner_mismatch');
  assert.equal((await f.actions.previewChaiPayment({...fixtureForm,day:'2026-02-29'})).state,'invalid');
  assert.equal((await f.actions.saveChaiPayment(fixtureForm,'f'.repeat(64),false)).state,'invalid');
  assert.deepEqual(await state(f.pg),{payments:2,forms:0});
  const blocked=await setup(t,{denied:true,noDb:true});
  assert.equal((await blocked.actions.previewChaiPayment(fixtureForm)).state,'denied');
  assert.equal((await blocked.actions.sendChaiPaymentEmail(partnerId,true,true)).state,'denied');
});

test('read-only preview totals one month from existing Dec 27 coverage, actual date stays Dec 18',async t=>{
  const f=await setup(t);
  const preview=await f.actions.previewChaiPayment(fixtureForm);
  assert.equal(preview.state,'clear');
  assert.deepEqual({day:preview.plan.day,months:preview.plan.months,before:preview.plan.priorThrough,after:preview.plan.paidThrough},
    {day:'2026-12-18',months:1,before:'2026-12-27',after:'2027-01-27'});
  assert.deepEqual(await state(f.pg),{payments:2,forms:0});
  assert.ok(f.trace.every(op=>op[0]==='select'));
  const saved=await f.actions.saveChaiPayment(fixtureForm,preview.previewTag,true);
  assert.equal(saved.state,'saved');assert.equal(saved.plan.paidThrough,'2027-01-27');
  assert.equal(saved.receipt,null); assert.equal(saved.canSend,false);
  const {rows}=await f.pg.query(`select paid_at, coverage_starts_at, coverage_months, payment_method, source_type, source_id from payments where id=$1`,[saved.id]);
  assert.equal(rows[0].paid_at.toISOString(),'2026-12-18T12:00:00.000Z');
  assert.equal(rows[0].coverage_starts_at.toISOString(),'2026-12-27T12:00:00.000Z');
  assert.equal(rows[0].coverage_months,1);assert.equal(rows[0].payment_method,'Cash');assert.equal(rows[0].source_type,'chai_partner');assert.equal(rows[0].source_id,partnerId);
  assert.deepEqual((await f.pg.query('select monthly_amount,stripe_subscription_id from chai_partners')).rows,[{monthly_amount:'150.00',stripe_subscription_id:'existing-provider-id'}]);
  assert.deepEqual(await state(f.pg),{payments:3,forms:1});
  assert.equal((await f.actions.sendChaiPaymentEmail(saved.id,true,true)).state,'email_blocked');
  assert.deepEqual(f.mail,[]);
});

test('matching gifts, repeated saves, or updated preview are blocked before more writes',async t=>{
  const f=await setup(t);
  const p=await f.actions.previewChaiPayment(fixtureForm);
  await f.pg.exec(`update payments set paid_at='2026-11-28T12:00Z' where stripe_payment_intent_id='nov'`);
  assert.equal((await f.actions.saveChaiPayment(fixtureForm,p.previewTag,true)).state,'stale');
  await f.pg.query(`insert into donations(email,amount,created_at) values($1,150,'2026-12-18T12:00Z')`,[fixtureEmail]);
  assert.equal((await f.actions.previewChaiPayment(fixtureForm)).state,'duplicate');
  await f.pg.exec('delete from donations');
  const saved=await record(f);assert.equal(saved.state,'saved');
  assert.equal((await f.actions.previewChaiPayment(fixtureForm)).state,'duplicate');
  assert.deepEqual(await state(f.pg),{payments:3,forms:1});
});

test('database rejects stale history in the save gap, and an audit failure rolls back the ledger',async t=>{
  const f=await setup(t,{beforeRpc:pg=>pg.exec(`update payments set paid_at='2026-11-29T12:00Z' where stripe_payment_intent_id='nov'`)});
  assert.equal((await record(f)).state,'stale');
  assert.deepEqual(await state(f.pg),{payments:2,forms:0});
  const broken=await setup(t);
  await broken.pg.exec(`alter table form_submissions add constraint simulate_audit_failure check (form_type<>'standalone_chai_renewal')`);
  assert.equal((await record(broken,{...fixtureForm,generateReceipt:true,sendEmail:true})).state,'unverified');
  assert.deepEqual(await state(broken.pg),{payments:2,forms:0});assert.deepEqual(broken.mail,[]);
});

test('stamp actual date in receipt, show only after readback, use stored company and payer only, never resend',async t=>{
  const f=await setup(t,{company:'Fixture Company'});
  const s=await record(f,{...fixtureForm,generateReceipt:true,sendEmail:true});
  assert.equal(s.state,'saved');const params=Object.fromEntries(new URL(s.receipt).searchParams);
  assert.deepEqual({...params,sig:true},{name:'Fixture Company',amount:'150.00',date:'12/18/2026',method:'Cash',memo:'Chai Partner',sig:true});
  assert.equal(f.load(path.join(root,'lib/donations/receipt-url')).verifyReceiptSearchParams(params),true);
  assert.deepEqual(f.mail,[]);
  assert.equal((await f.actions.sendChaiPaymentEmail(s.id,true,false)).state,'email_blocked');
  assert.equal((await f.actions.sendChaiPaymentEmail(s.id,true,true)).state,'email_accepted');
  assert.equal((await f.actions.sendChaiPaymentEmail(s.id,true,true)).state,'email_already_attempted');
  assert.deepEqual(f.mail,[{email:fixtureEmail,firstName:'Pat',lastName:'Fixture',receiptName:'Fixture Company',amountDollars:150,
    paidAt:'2026-12-18T12:00:00.000Z',method:'Cash',memo:'Chai Partner',donationType:'One-Time',includeReceiptLink:true}]);
});
