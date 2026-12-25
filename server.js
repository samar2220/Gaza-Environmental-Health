import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=path.dirname(fileURLToPath(import.meta.url));
const demo=process.env.DEMO_MODE==='1' && !process.env.RENDER;

// Supabase cloud configuration
const supabaseUrl=(process.env.SUPABASE_URL||'').trim().replace(/\/+$/,'');
const publishableKey=(process.env.SUPABASE_PUBLISHABLE_KEY||'').trim();
const secretKey=(process.env.SUPABASE_SECRET_KEY||'').trim();

let roles={};

try {
  const value=JSON.parse(process.env.ROLE_EMAILS_JSON||'{}');
  if(value && typeof value==='object' && !Array.isArray(value)) roles=value;
} catch {
  console.error('Invalid ROLE_EMAILS_JSON configuration');
}

const secret=process.env.SESSION_SECRET || (demo?randomBytes(32).toString('hex'):'');

const ready=demo||Boolean(
  /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(supabaseUrl) &&
  publishableKey.startsWith('sb_publishable_') &&
  secretKey.startsWith('sb_secret_') &&
  secret.length>=32 &&
  Object.values(roles).some(role=>['admin','researcher','staff'].includes(role))
);

const options={
  age:[
    'أقل من 18 سنة',
    '18–35 سنة',
    '36–59 سنة',
    '60 سنة فأكثر'
  ],
  gender:[
    'ذكر',
    'أنثى',
    'أفضل عدم الإجابة'
  ],
  area:[
    'شمال غزة',
    'غزة',
    'دير البلح',
    'خان يونس',
    'رفح'
  ],
  exposures:[
    'دخان الحطب',
    'حرق البلاستيك والنايلون',
    'حرق الورق والكرتون',
    'غبار الأنقاض',
    'عوادم المركبات',
    'دخان المولدات'
  ],
  symptoms:[
    'احمرار العين',
    'تهيج العين',
    'دموع العين',
    'تهيج الأنف',
    'السعال',
    'ضيق التنفس',
    'الصداع',
    'الدوخة',
    'لا توجد أعراض'
  ],
  duration:[
    'أقل من ساعة',
    'ساعة إلى 3 ساعات',
    'أكثر من 3 ساعات'
  ],
  frequency:[
    'يوميًا',
    'عدة مرات أسبوعيًا',
    'أحيانًا'
  ],
  severity:[
    'خفيفة',
    'متوسطة',
    'شديدة',
    'لا توجد أعراض'
  ]
};

const memory=new Map();

const fail=(status,message)=>Object.assign(
  new Error(message),
  {status}
);

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function validate(body){

 if(!body||typeof body!=='object'||Array.isArray(body))
 throw fail(400,'بيانات غير صالحة');

 const allowed=[
  'id',
  'age',
  'gender',
  'area',
  'exposures',
  'symptoms',
  'duration',
  'frequency',
  'severity',
  'consent'
 ];

 if(Object.keys(body).some(k=>!allowed.includes(k)))
 throw fail(400,'توجد حقول غير مسموحة');

 const out={};

 for(const k of ['age','gender','area','duration','frequency','severity']){

  if(!options[k].includes(body[k]))
  throw fail(400,'يرجى اختيار جميع البيانات المطلوبة');

  out[k]=body[k];
 }

 for(const k of ['exposures','symptoms']){

  if(
    !Array.isArray(body[k])||
    !body[k].length||
    body[k].length>options[k].length||
    body[k].some(v=>!options[k].includes(v))
  )
  throw fail(400,'يرجى تحديد مصادر التعرض والأعراض');

  out[k]=[...new Set(body[k])];
 }

 if(
  out.symptoms.includes('لا توجد أعراض')&&
  (out.symptoms.length!==1||
  out.severity!=='لا توجد أعراض')
 )
 throw fail(400,'لا يمكن الجمع بين عدم وجود أعراض وأعراض أخرى');

 if(
  !out.symptoms.includes('لا توجد أعراض')&&
  out.severity==='لا توجد أعراض'
 )
 throw fail(400,'يرجى تحديد شدة الأعراض');

 if(body.consent!==true)
 throw fail(400,'الموافقة مطلوبة');

 return {
  ...out,
  consent:true,
  synthetic:true
 };
}

// Session security

function token(value){

 return createHmac('sha256',secret)
 .update(value)
 .digest('base64url');
}

function equal(a,b){

 return typeof a==='string'&&
 typeof b==='string'&&
 a.length===b.length&&
 timingSafeEqual(Buffer.from(a),Buffer.from(b));
}

function session(req){

 try{

  const cookie=(req.headers.cookie||'')
  .split(';')
  .map(x=>x.trim())
  .find(x=>x.startsWith('geh_session='));

  if(!cookie)return null;

  const [payload,signature]=cookie.slice(12).split('.');

  if(!equal(token(payload),signature))
  return null;

  const data=JSON.parse(
   Buffer.from(payload,'base64url')
  );

  if(data.exp<Date.now())return null;

  const role=demo?data.role:roles[data.email];

  if(!['admin','researcher','staff'].includes(role))
  return null;

  return {...data,role};

 }catch{
  return null;
 }
}

function cookieHeader(value,age=3600){

 return 'geh_session='+value+
 '; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+
 (demo?'':'; Secure');
}

// Supabase Authentication

async function login(email,password){

 if(
  typeof email!=='string'||
  typeof password!=='string'||
  email.length>254||
  password.length>300
 )
 throw fail(400,'بيانات دخول غير صالحة');

 email=email.trim().toLowerCase();

 if(demo){

  const role=email.split('@')[0];

  if(
   !['staff','researcher','admin'].includes(role)||
   email!==role+'@demo.test'||
   password!=='Demo123!'
  )
  throw fail(401,'بيانات الدخول غير صحيحة');

  return {email,role};
 }

 const role=roles[email];

 if(!['staff','researcher','admin'].includes(role))
 throw fail(401,'بيانات الدخول غير صحيحة أو الحساب غير مصرح');

 const r=await fetch(
  supabaseUrl+'/auth/v1/token?grant_type=password',
  {
   method:'POST',
   headers:{
    apikey:publishableKey,
    'Content-Type':'application/json'
   },
   body:JSON.stringify({email,password}),
   signal:AbortSignal.timeout(12000),
   redirect:'error'
  }
 );

 if(!r.ok){

  if(r.status===429)
  throw fail(429,'محاولات كثيرة، حاول لاحقًا');

  if(r.status>=500)
  throw fail(503,'تعذر الاتصال بخدمة تسجيل الدخول');

  throw fail(401,'بيانات الدخول غير صحيحة أو الحساب غير مصرح');
 }

 const result=await r.json();

 if(
  result.user?.email?.toLowerCase()!==email||
  !result.access_token||
  !result.user?.id
 )
 throw fail(401,'تعذر التحقق من الحساب');

 return {email,role};
}

// Supabase PostgreSQL Database

async function database(query='',method='GET',data,prefer){

 const headers={
  apikey:secretKey,
  'Content-Type':'application/json'
 };

 if(prefer)headers.Prefer=prefer;

 const r=await fetch(
  supabaseUrl+'/rest/v1/reports'+query,
  {
   method,
   headers,
   body:data===undefined?undefined:JSON.stringify(data),
   signal:AbortSignal.timeout(15000),
   redirect:'error'
  }
 );

 if(!r.ok){

  if(r.status===409)
  throw fail(409,'التقرير موجود مسبقًا');

  console.error(
   'Supabase database request failed:',
   r.status
  );

  throw fail(503,'تعذر تنفيذ العملية في قاعدة البيانات');
 }

 const content=await r.text();

 return content?JSON.parse(content):null;
}

async function list(){

 if(demo)
 return [...memory.values()].sort(
  (a,b)=>b.createdAt.localeCompare(a.createdAt)
 );

 const result=[];

 for(let offset=0;offset<1000;offset+=100){

  const page=await database(
   '?select=*&order=createdAt.desc,id.asc&limit=100&offset='+offset
  );

  if(!Array.isArray(page))
  throw fail(503,'تعذر قراءة التقارير');

  result.push(...page);

  if(page.length<100)break;
 }

 return result;
}

const filterId=id=>'?id=eq.'+encodeURIComponent(id);

async function get(id){

 if(demo){

  if(!memory.has(id))
  throw fail(404,'التقرير غير موجود');

  return memory.get(id);
 }

 const rows=await database(
  filterId(id)+'&select=*'
 );

 if(!rows.length)
 throw fail(404,'التقرير غير موجود');

 return rows[0];
}

async function create(row){

 if(demo){

  if(memory.has(row.id))
  throw fail(409,'التقرير موجود مسبقًا');

  memory.set(row.id,row);

  return row;
 }

 await database(
  '',
  'POST',
  row,
  'return=minimal'
 );

 return row;
}

async function update(id,row){

 if(demo){

  if(!memory.has(id))
  throw fail(404,'التقرير غير موجود');

  memory.set(id,row);

  return row;
 }

 const rows=await database(
  filterId(id),
  'PATCH',
  row,
  'return=representation'
 );

 if(!rows.length)
 throw fail(404,'التقرير غير موجود');

 return rows[0];
}

async function remove(id){

 if(demo){

  if(!memory.delete(id))
  throw fail(404,'التقرير غير موجود');

  return;
 }

 const rows=await database(
  filterId(id),
  'DELETE',
  undefined,
  'return=representation'
 );

 if(!rows.length)
 throw fail(404,'التقرير غير موجود');
}

// Generate synthetic data

function sample(i){

 const pick=(k,n=0)=>options[k][(i+n)%options[k].length];

 const no=i%11===0;

 const symptoms=no
 ?['لا توجد أعراض']
 :[
  options.symptoms[i%8],
  options.symptoms[(i+3)%8]
 ];

 return {
  id:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),
  age:pick('age'),
  gender:pick('gender'),
  area:pick('area',Math.floor(i/5)),
  exposures:[
   pick('exposures'),
   pick('exposures',2)
  ],
  symptoms,
  duration:pick('duration'),
  frequency:pick('frequency',1),
  severity:no?'لا توجد أعراض':options.severity[(i+1)%3],
  consent:true,
  synthetic:true,
  createdAt:new Date(Date.now()-i*43200000).toISOString(),
  createdBy:'seed'
 };
}

async function seed(){

 if(!demo){

  const rows=await database(
   '?on_conflict=id',
   'POST',
   Array.from({length:50},(_,i)=>sample(i)),
   'resolution=ignore-duplicates,return=representation'
  );

  return rows.length;
 }

 let count=0;

 for(let i=0;i<50;i++){

  try{

   await create(sample(i));
   count++;

  }catch(e){

   if(e.status!==409)throw e;
  }
 }

 return count;
}

// Dashboard statistics

function aggregate(rows){

 const counts=k=>options[k].map(label=>({
  label,
  count:rows.filter(
   r=>Array.isArray(r[k])
   ?r[k].includes(label)
   :r[k]===label
  ).length
 }));

 return {
  total:rows.length,
  symptomatic:rows.filter(
   r=>!r.symptoms.includes('لا توجد أعراض')
  ).length,
  severe:rows.filter(
   r=>r.severity==='شديدة'
  ).length,
  areas:counts('area'),
  exposures:counts('exposures'),
  symptoms:counts('symptoms'),
  severity:counts('severity'),
  age:counts('age')
 };
}

function publicRow(row){

 const {createdBy,...data}=row;

 return data;
}

function json(res,status,data,headers={}){

 res.writeHead(status,{
  'Content-Type':'application/json; charset=utf-8',
  'Cache-Control':'no-store',
  ...headers
 });

 res.end(JSON.stringify(data));
}

async function body(req){

 if(
  !(req.headers['content-type']||'')
  .startsWith('application/json')
 )
 throw fail(415,'Content-Type must be application/json');

 let b='';

 for await(const chunk of req){

  b+=chunk;

  if(b.length>16384)
  throw fail(413,'حجم الطلب كبير');
 }

 try{

  const data=JSON.parse(b||'{}');

  if(!data||typeof data!=='object'||Array.isArray(data))
  throw Error();

  return data;

 }catch{

  throw fail(400,'طلب غير صالح');
 }
}

// Login rate limiting

const rate=new Map();

function throttle(req){

 const key=req.socket.remoteAddress+'|'+
 (req.headers['x-forwarded-for']||'')
 .split(',')
 .at(-1)
 .trim();

 const now=Date.now();

 for(const [k,v] of rate){

  if(v.until<now)
  rate.delete(k);
 }

 const old=rate.get(key)||{
  count:0,
  until:now+60000
 };

 if(old.count>=12)
 throw fail(429,'محاولات كثيرة، حاول بعد دقيقة');

 old.count++;

 rate.set(key,old);
}

// Static Assets

const assets={
 '/':['index.html','text/html; charset=utf-8'],
 '/style.css':['style.css','text/css; charset=utf-8'],
 '/app.js':['app.js','text/javascript; charset=utf-8']
};

if(demo)await seed();

// Node.js REST API Server

const server=http.createServer(async(req,res)=>{

 res.setHeader(
  'X-Content-Type-Options',
  'nosniff'
 );

 res.setHeader(
  'Referrer-Policy',
  'no-referrer'
 );

 res.setHeader(
  'X-Frame-Options',
  'DENY'
 );

 // Content Security Policy with Google Fonts support

 res.setHeader(
  'Content-Security-Policy',
  "default-src 'self'; "+
  "script-src 'self'; "+
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "+
  "font-src 'self' https://fonts.gstatic.com; "+
  "img-src 'self' data:; "+
  "connect-src 'self'; "+
  "object-src 'none'; "+
  "frame-ancestors 'none'; "+
  "base-uri 'none'; "+
  "form-action 'self'"
 );

 const url=new URL(req.url,'http://localhost');

 const p=url.pathname;

 const m=req.method;

 try{

  if(m==='GET'&&assets[p]){

   const [file,contentType]=assets[p];

   res.writeHead(200,{
    'Content-Type':contentType,
    'Cache-Control':'no-cache'
   });

   return res.end(
    await readFile(path.join(root,file))
   );
  }

  if(m==='GET'&&p==='/health')
  return json(res,200,{
   status:'ok',
   configured:ready,
   mode:demo?'demo':'cloud'
  });

  if(!p.startsWith('/api/'))
  throw fail(404,'Not found');

  if(m==='GET'&&p==='/api/config')
  return json(res,200,{
   options,
   demo,
   configured:ready
  });

  if(!ready)
  throw fail(503,'يجب إعداد اتصال Supabase أولاً');

  if(
   !['GET','HEAD'].includes(m)&&
   (
    req.headers['x-geh-request']!=='1'||
    req.headers['sec-fetch-site']==='cross-site'
   )
  )
  throw fail(403,'طلب غير مصرح');

  if(m==='POST'&&p==='/api/login'){

   throttle(req);

   const {email,password}=await body(req);

   const data=await login(email,password);

   const payload=Buffer.from(
    JSON.stringify({
     ...data,
     exp:Date.now()+3600000
    })
   ).toString('base64url');

   return json(
    res,
    200,
    {role:data.role},
    {
     'Set-Cookie':cookieHeader(
      payload+'.'+token(payload)
     )
    }
   );
  }

  if(m==='POST'&&p==='/api/logout')
  return json(
   res,
   200,
   {ok:true},
   {'Set-Cookie':cookieHeader('',0)}
  );

  const user=session(req);

  if(m==='GET'&&p==='/api/me')
  return json(res,200,{
   role:user?.role||null
  });

  if(!user)
  throw fail(401,'سجل الدخول أولاً');

  const permit=(...allowed)=>{

   if(!allowed.includes(user.role))
   throw fail(403,'لا تملك صلاحية تنفيذ العملية');
  };

  if(m==='GET'&&p==='/api/reports'){

   permit('admin','researcher');

   return json(
    res,
    200,
    (await list()).map(publicRow)
   );
  }

  if(m==='GET'&&p==='/api/stats'){

   permit('admin','researcher');

   return json(
    res,
    200,
    aggregate(await list())
   );
  }

  if(m==='POST'&&p==='/api/reports'){

   permit('staff','admin');

   const data=await body(req);

   const row=validate(data);

   const id=data.id||randomUUID();

   if(!uuid.test(id))
   throw fail(400,'معرّف غير صالح');

   try{

    const existing=await get(id);

    if(existing.createdBy===user.email)
    return json(res,200,{
     id,
     duplicate:true
    });

    throw fail(409,'المعرّف مستخدم');

   }catch(e){

    if(e.status!==404)throw e;
   }

   await create({
    ...row,
    id,
    createdAt:new Date().toISOString(),
    createdBy:user.email
   });

   return json(res,201,{id});
  }

  if(m==='POST'&&p==='/api/admin/seed'){

   permit('admin');

   return json(res,200,{
    inserted:await seed()
   });
  }

  const match=p.match(/^\/api\/reports\/([^/]+)$/);

  if(match&&uuid.test(match[1])){

   permit('admin');

   const id=match[1];

   if(m==='PUT'){

    const old=await get(id);

    const row=validate(await body(req));

    await update(id,{
     ...old,
     ...row,
     updatedAt:new Date().toISOString()
    });

    return json(res,200,{id});
   }

   if(m==='DELETE'){

    await remove(id);

    return json(res,200,{id});
   }
  }

  throw fail(404,'المسار غير موجود');

 }catch(e){

  if(!e.status)
  console.error('Request failed:',e.name);

  if(!res.headersSent){

   json(res,e.status||500,{
    error:e.status?e.message:'تعذر إكمال الطلب'
   });

  }else{

   res.end();
  }
 }
});

// Start cloud server

server.listen(
 Number(process.env.PORT||3000),
 demo?'127.0.0.1':'0.0.0.0',
 ()=>console.log(
  'Gaza Environmental Health listening; '+
  (demo?'LOCAL DEMO':ready?'CLOUD CONFIGURED':'CONFIGURATION REQUIRED')
 )
);
