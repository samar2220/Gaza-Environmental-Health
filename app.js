const $=id=>document.getElementById(id);
let options={},role=null,currentPage='',toastTimer,editing=null,rowsCache=[];

const roles={
 staff:'موظف تسجيل معتمد',
 researcher:'باحث معتمد',
 admin:'مسؤول النظام'
};

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({
 '&':'&amp;',
 '<':'&lt;',
 '>':'&gt;',
 '"':'&quot;',
 "'":'&#39;'
}[c]));

function toast(text,error=false){
 const el=$('toast');
 el.textContent=text;
 el.classList.toggle('error',error);
 el.hidden=false;
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>el.hidden=true,4600);
}

async function api(url,method='GET',data){
 const r=await fetch('/api/'+url,{
  method,
  headers:{
   'Content-Type':'application/json',
   'X-GEH-Request':'1'
  },
  body:data===undefined?undefined:JSON.stringify(data)
 });

 const json=await r.json();

 if(!r.ok){
  const e=new Error(json.error||'تعذر تنفيذ العملية');
  e.status=r.status;
  throw e;
 }

 return json;
}

// Offline storage

const draftKey='geh-synthetic-draft-v1';

function getDraft(){
 try{
  return JSON.parse(localStorage.getItem(draftKey)||'null');
 }catch{
  return null;
 }
}

function putDraft(data){
 try{
  localStorage.setItem(draftKey,JSON.stringify(data));
  return true;
 }catch{
  return false;
 }
}

function clearDraft(){
 try{
  localStorage.removeItem(draftKey);
 }catch{}
}

function connection(){
 $('connection').textContent=navigator.onLine
 ?'متصل بالإنترنت'
 :'غير متصل · سيتم حفظ التقرير محليًا';
}

window.addEventListener('offline',connection);

window.addEventListener('online',async()=>{
 connection();

 if(role==='staff'||role==='admin')
 await retryDraft();
});

// Form components

const choice=(key,value,type,selected)=>
 '<label class="choice"><input type="'+type+'" name="'+key+'" value="'+esc(value)+'" '+(selected.includes(value)?'checked':'')+'><span>'+esc(value)+'</span></label>';

function group(key,label,data,type='radio',three=false){

 const selected=Array.isArray(data[key])
 ?data[key]
 :[data[key]];

 return '<fieldset><legend>'+label+'</legend><div class="choices'+(three?' three':'')+'">'+options[key].map(x=>choice(key,x,type,selected)).join('')+'</div></fieldset>';
}

function section(num,title,inner){

 return '<section class="section-card"><div class="section-heading"><span>'+num+'</span><h2>'+title+'</h2></div>'+inner+'</section>';
}

// Navigation

function show(page){

 currentPage=page;
 editing=null;

 document.querySelectorAll('#nav button').forEach(
  b=>b.classList.toggle('active',b.dataset.page===page)
 );

 if(page==='report')
 renderForm();

 else if(page==='stats')
 renderStats();

 else
 renderRecords();
}

function shell(userRole){

 role=userRole;

 $('loginView').hidden=!!role;
 $('appView').hidden=!role;

 if(!role)return;

 $('userRole').textContent=roles[role];

 const pages=role==='staff'
 ?[
  ['report','إضافة تقرير صحي']
 ]
 :role==='researcher'
 ?[
  ['stats','البحث والإحصائيات'],
  ['records','التقارير']
 ]
 :[
  ['stats','لوحة التحكم'],
  ['report','إضافة تقرير صحي'],
  ['records','إدارة التقارير']
 ];

 $('nav').innerHTML=pages.map(
  ([p,t])=>'<button type="button" data-page="'+p+'">'+t+'</button>'
 ).join('');

 $('nav').querySelectorAll('button').forEach(
  b=>b.onclick=()=>show(b.dataset.page)
 );

 connection();
 show(pages[0][0]);
 retryDraft();
}

// Health report form

function readForm(form){

 const fd=new FormData(form);
 const row={};

 for(const k of ['age','gender','area','duration','frequency','severity'])
 row[k]=fd.get(k);

 for(const k of ['exposures','symptoms'])
 row[k]=fd.getAll(k);

 row.consent=fd.get('consent')==='on';

 return row;
}

function renderForm(existing=null){

 const pending=!existing?getDraft():null;
 const data=existing||pending?.data||{};

 editing=existing?.id||null;

 $('content').innerHTML=
 '<div class="page-head"><div><h1>'+
 (editing?'تعديل التقرير الصحي':'إضافة تقرير صحي جديد')+
 '</h1><p>اختر البيانات بعد مراجعتها مع المستفيد. لا يُطلب أي اسم أو عنوان دقيق.</p></div></div>'+
 '<form class="report-form" id="reportForm">'+

 section(
 '01',
 'البيانات العامة',
 group('age','الفئة العمرية',data)+
 group('gender','الجنس',data,'radio',true)+
 '<fieldset><legend>المنطقة</legend><select name="area" required><option value="">اختر المنطقة</option>'+
 options.area.map(
  a=>'<option '+(data.area===a?'selected':'')+'>'+esc(a)+'</option>'
 ).join('')+
 '</select></fieldset>'
 )+

 section(
 '02',
 'مصادر التعرض للملوثات',
 '<p class="hint">يمكن تحديد أكثر من مصدر.</p>'+
 group('exposures','مصادر التعرض',data,'checkbox')
 )+

 section(
 '03',
 'الأعراض الصحية',
 '<p class="hint">حدّد جميع الأعراض المُبلغ عنها.</p>'+
 group('symptoms','الأعراض',data,'checkbox')
 )+

 section(
 '04',
 'مدة التعرض وشدة الأعراض',
 group('duration','مدة التعرض اليومية',data,'radio',true)+
 group('frequency','تكرار التعرض',data,'radio',true)+
 group('severity','شدة الأعراض',data,'radio',true)
 )+

 '<section class="section-card">'+
 '<label class="consent">'+
 '<input type="checkbox" name="consent" '+(data.consent?'checked':'')+' required>'+
 '<span>أؤكد الحصول على الموافقة المسبقة من المستفيد أو ولي أمر القاصر. هذا التقرير بيانات اصطناعية لأغراض المشروع فقط.</span>'+
 '</label>'+
 '<div class="actions">'+
 '<button class="primary" type="submit">'+
 (editing?'حفظ التعديلات':'إرسال التقرير الصحي')+
 ' ←</button>'+
 '<button type="button" class="secondary" id="resetReport">'+
 (editing?'إلغاء':'إعادة تعيين')+
 '</button></div>'+
 '<p class="message" id="reportError" role="alert"></p>'+
 '</section></form>';

 const form=$('reportForm');

 const none=[...form.querySelectorAll('[name=symptoms]')].find(
  el=>el.value==='لا توجد أعراض'
 );

 const severity=[...form.querySelectorAll('[name=severity]')];

 const normalize=()=>{

  const isNone=none.checked;

  for(const el of severity){

   el.disabled=isNone
   ?el.value!=='لا توجد أعراض'
   :el.value==='لا توجد أعراض';

   if(isNone)
   el.checked=el.value==='لا توجد أعراض';

   else if(el.value==='لا توجد أعراض')
   el.checked=false;
  }
 };

 form.querySelectorAll('[name=symptoms]').forEach(el=>{

  el.addEventListener('change',()=>{

   if(el.checked){

    if(el===none){

     form.querySelectorAll('[name=symptoms]').forEach(x=>{
      if(x!==none)x.checked=false;
     });

    }else{
     none.checked=false;
    }
   }

   normalize();
  });
 });

 normalize();

 $('resetReport').onclick=()=>{

  if(editing){
   show('records');
  }else if(confirm('هل تريد مسح البيانات؟')){
   clearDraft();
   renderForm();
  }
 };

 form.onsubmit=async e=>{

  e.preventDefault();

  const button=form.querySelector('[type=submit]');
  const data=readForm(form);

  if(
   !data.age||
   !data.gender||
   !data.area||
   !data.duration||
   !data.frequency||
   !data.severity||
   !data.exposures.length||
   !data.symptoms.length||
   !data.consent
  ){

   $('reportError').textContent='يرجى إكمال جميع الحقول والموافقة قبل الإرسال.';

   return;
  }

  const id=editing||getDraft()?.data?.id||crypto.randomUUID();

  data.id=id;
  button.disabled=true;

  $('reportError').textContent='';

  try{

   if(!editing&&!navigator.onLine){

    if(!putDraft({data,queued:true}))
    throw Error('تعذر حفظ التقرير محليًا');

    toast('تم حفظ التقرير مؤقتًا وسيُرسل عند عودة الاتصال');

    return;
   }

   await api(
    editing?'reports/'+editing:'reports',
    editing?'PUT':'POST',
    data
   );

   clearDraft();

   toast(editing?'تم حفظ التعديلات':'تم حفظ التقرير بنجاح');

   show(editing?'records':'report');

  }catch(err){

   if(!editing&&(!err.status||err.status>=500)&&putDraft({data,queued:true})){
    toast('تعذر الاتصال؛ حُفظ التقرير مؤقتًا.',true);
   }else{
    $('reportError').textContent=err.message;
   }

  }finally{

   button.disabled=false;
  }
 };
}

// Offline synchronisation

let retrying=false;

async function retryDraft(){

 const pending=getDraft();

 if(!pending?.queued||!navigator.onLine||retrying||!['staff','admin'].includes(role))
 return;

 retrying=true;

 try{

  await api('reports','POST',pending.data);

  clearDraft();

  toast('تم إرسال التقرير المحفوظ بعد استعادة الاتصال');

  if(currentPage==='report'&&!editing)
  renderForm();

 }catch{

  // Retry after reconnect or login

 }finally{

  retrying=false;
 }
}

// Charts

function chart(title,items,max){

 return '<section class="chart"><h2>'+title+'</h2>'+

 items.map(x=>

 '<div class="bar-row">'+
 '<div class="bar-label">'+
 '<span>'+esc(x.label)+'</span>'+
 '<strong>'+x.count+'</strong></div>'+
 '<div class="bar-track">'+
 '<div class="bar-fill" style="width:'+
 Math.min(100,x.count/Math.max(1,max)*100)+
 '%"></div></div></div>'

 ).join('')+

 '</section>';
}

// Statistics dashboard

async function renderStats(){

 $('content').innerHTML='<div class="empty">جاري تحميل الإحصائيات…</div>';

 try{

  const s=await api('stats');

  if(currentPage!=='stats')return;

  $('content').innerHTML=

  '<div class="page-head"><div><h1>'+
  (role==='admin'?'لوحة التحكم':'البحث والإحصائيات')+
  '</h1>'+
  '<p>ملخص وصفي للبيانات الاصطناعية. لا يمثل نتائج صحية فعلية أو علاقة سببية.</p>'+
  '</div>'+

  (role==='admin'
  ?'<button id="seedBtn" class="primary">إضافة 50 سجلًا تجريبيًا</button>'
  :'')+

  '</div>'+

  '<div class="grid-stats">'+

  '<div class="stat"><strong>'+s.total+'</strong><span>إجمالي التقارير</span></div>'+

  '<div class="stat"><strong>'+s.symptomatic+'</strong><span>تقارير تتضمن أعراضًا</span></div>'+

  '<div class="stat"><strong>'+s.severe+'</strong><span>أعراض شديدة</span></div>'+

  '</div>'+

  '<div class="charts">'+

  chart('توزيع التقارير حسب المنطقة',s.areas,s.total)+

  chart('مصادر التعرض',s.exposures,s.total)+

  chart('الأعراض الصحية المُسجلة',s.symptoms,s.total)+

  chart('شدة الأعراض',s.severity,s.total)+

  chart('الفئات العمرية',s.age,s.total)+

  '</div>';

  if($('seedBtn')){

   $('seedBtn').onclick=async()=>{

    const b=$('seedBtn');

    b.disabled=true;
    b.textContent='جاري إنشاء السجلات…';

    try{

     const r=await api('admin/seed','POST',{});

     toast('تمت إضافة '+r.inserted+' سجلًا جديدًا');

     renderStats();

    }catch(e){

     toast(e.message,true);

     b.disabled=false;
     b.textContent='إضافة 50 سجلًا تجريبيًا';
    }
   };
  }

 }catch(e){

  $('content').innerHTML='<p class="empty">'+esc(e.message)+'</p>';
 }
}

// Report management

async function renderRecords(){

 $('content').innerHTML='<div class="empty">جاري تحميل التقارير…</div>';

 try{

  rowsCache=await api('reports');

  if(currentPage!=='records')return;

  $('content').innerHTML=

  '<div class="page-head"><div><h1>'+

  (role==='admin'?'إدارة التقارير':'التقارير البحثية')+

  '</h1><p>السجلات غير التعريفية والاصطناعية فقط.</p></div></div>'+

  '<div class="filter"><select id="areaFilter">'+

  '<option value="">كل المناطق</option>'+

  options.area.map(x=>'<option>'+esc(x)+'</option>').join('')+

  '</select><span id="rowCount"></span></div>'+

  '<div id="tableWrap"></div>';

  $('areaFilter').onchange=drawRows;

  drawRows();

 }catch(e){

  $('content').innerHTML='<p class="empty">'+esc(e.message)+'</p>';
 }
}

function drawRows(){

 const area=$('areaFilter').value;

 const rows=rowsCache.filter(r=>!area||r.area===area);

 $('rowCount').textContent=rows.length+' تقرير';

 $('tableWrap').innerHTML=rows.length

 ?'<div class="table-card"><table><thead><tr>'+

 '<th>التاريخ</th>'+
 '<th>المنطقة</th>'+
 '<th>العمر / الجنس</th>'+
 '<th>التعرض</th>'+
 '<th>الأعراض</th>'+
 '<th>المدة / التكرار</th>'+
 '<th>الشدة</th>'+

 (role==='admin'?'<th>إدارة</th>':'')+

 '</tr></thead><tbody>'+

 rows.map(r=>

 '<tr><td>'+esc(r.createdAt.slice(0,10))+'</td>'+

 '<td>'+esc(r.area)+'</td>'+

 '<td>'+esc(r.age)+' / '+esc(r.gender)+'</td>'+

 '<td>'+esc(r.exposures.join('، '))+'</td>'+

 '<td>'+esc(r.symptoms.join('، '))+'</td>'+

 '<td>'+esc(r.duration)+' / '+esc(r.frequency)+'</td>'+

 '<td>'+esc(r.severity)+'</td>'+

 (role==='admin'

 ?'<td><button class="secondary edit" data-id="'+esc(r.id)+'">تعديل</button>'+
 '<button class="danger delete" data-id="'+esc(r.id)+'">حذف</button></td>'

 :'')+

 '</tr>'

 ).join('')+

 '</tbody></table></div>'

 :'<div class="empty">لا توجد تقارير مطابقة.</div>';

 document.querySelectorAll('.edit').forEach(b=>{

  b.onclick=()=>renderForm(
   rowsCache.find(x=>x.id===b.dataset.id)
  );
 });

 document.querySelectorAll('.delete').forEach(b=>{

  b.onclick=async()=>{

   if(confirm('حذف هذا السجل التجريبي؟')){

    try{

     await api('reports/'+b.dataset.id,'DELETE');

     toast('تم حذف التقرير');

     renderRecords();

    }catch(e){

     toast(e.message,true);
    }
   }
  };
 });
}

// Password visibility

$('passwordToggle').onclick=()=>{

 const p=$('password');

 p.type=p.type==='password'?'text':'password';

 $('passwordToggle').textContent=
 p.type==='password'?'إظهار':'إخفاء';
};

// Login

$('loginForm').onsubmit=async e=>{

 e.preventDefault();

 const b=e.target.querySelector('[type=submit]');

 b.disabled=true;

 $('loginError').textContent='';

 try{

  const r=await api('login','POST',{

   email:$('email').value,

   password:$('password').value
  });

  $('password').value='';

  shell(r.role);

 }catch(err){

  $('loginError').textContent=err.message;

 }finally{

  b.disabled=false;
 }
};

// Logout

$('logoutBtn').onclick=async()=>{

 try{

  await api('logout','POST',{});

  clearDraft();

  shell(null);

 }catch(e){

  toast(e.message,true);
 }
};

// Application initialisation

(async()=>{

 try{

  const c=await api('config');

  options=c.options;

  if(c.demo){

   $('demoNotice').hidden=false;

   $('demoNotice').textContent=
   'اختبار محلي: staff@demo.test أو researcher@demo.test أو admin@demo.test · كلمة المرور Demo123!';
  }

  if(!c.configured){

   $('loginError').textContent=
   'الخدمة جاهزة للواجهة؛ يجب إعداد Supabase قبل تسجيل الدخول.';

   $('loginForm').querySelector('[type=submit]').disabled=true;

   return;
  }

  const me=await api('me');

  shell(me.role);

 }catch(e){

  $('loginError').textContent=
  'تعذر الاتصال بالخادم. حاول مجددًا.';
 }

})();
