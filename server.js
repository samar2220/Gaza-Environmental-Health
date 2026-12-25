import http from 'node:http';
import { readFile } from 'node:fs/promises';
import {
  createHmac, createSign, randomBytes,
  randomUUID, timingSafeEqual
} from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));

const demo = process.env.DEMO_MODE === '1' && !process.env.RENDER;
const service = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || 'null');
const apiKey = process.env.FIREBASE_API_KEY;
const roles = JSON.parse(process.env.ROLE_EMAILS_JSON || '{}');

const secret = process.env.SESSION_SECRET ||
  (demo ? randomBytes(32).toString('hex') : '');

const ready = demo || Boolean(
  service?.project_id &&
  service?.private_key &&
  service?.client_email &&
  apiKey &&
  secret.length >= 32
);

// Health report options

const options = {
  age: [
    'أقل من 18 سنة',
    '18–35 سنة',
    '36–59 سنة',
    '60 سنة فأكثر'
  ],

  gender: ['ذكر', 'أنثى', 'أفضل عدم الإجابة'],

  area: [
    'شمال غزة',
    'غزة',
    'دير البلح',
    'خان يونس',
    'رفح'
  ],

  exposures: [
    'دخان الحطب',
    'حرق البلاستيك والنايلون',
    'حرق الورق والكرتون',
    'غبار الأنقاض',
    'عوادم المركبات',
    'دخان المولدات'
  ],

  symptoms: [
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

  duration: [
    'أقل من ساعة',
    'ساعة إلى 3 ساعات',
    'أكثر من 3 ساعات'
  ],

  frequency: [
    'يوميًا',
    'عدة مرات أسبوعيًا',
    'أحيانًا'
  ],

  severity: [
    'خفيفة',
    'متوسطة',
    'شديدة',
    'لا توجد أعراض'
  ]
};

const memory = new Map();

const fail = (status, message) =>
  Object.assign(new Error(message), { status });

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

// Data validation

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail(400, 'بيانات غير صالحة');
  }

  const allowed = [
    'id', 'age', 'gender', 'area',
    'exposures', 'symptoms', 'duration',
    'frequency', 'severity', 'consent'
  ];

  if (Object.keys(body).some(key => !allowed.includes(key))) {
    throw fail(400, 'توجد حقول غير مسموحة');
  }

  const out = {};

  for (const key of [
    'age', 'gender', 'area',
    'duration', 'frequency', 'severity'
  ]) {
    if (!options[key].includes(body[key])) {
      throw fail(400, 'يرجى اختيار جميع البيانات المطلوبة');
    }

    out[key] = body[key];
  }

  for (const key of ['exposures', 'symptoms']) {
    if (
      !Array.isArray(body[key]) ||
      !body[key].length ||
      body[key].length > options[key].length ||
      body[key].some(value => !options[key].includes(value))
    ) {
      throw fail(400, 'يرجى تحديد مصادر التعرض والأعراض');
    }

    out[key] = [...new Set(body[key])];
  }

  if (
    out.symptoms.includes('لا توجد أعراض') &&
    (
      out.symptoms.length !== 1 ||
      out.severity !== 'لا توجد أعراض'
    )
  ) {
    throw fail(400, 'لا يمكن الجمع بين عدم وجود أعراض وأعراض أخرى');
  }

  if (
    !out.symptoms.includes('لا توجد أعراض') &&
    out.severity === 'لا توجد أعراض'
  ) {
    throw fail(400, 'يرجى تحديد شدة الأعراض');
  }

  if (body.consent !== true) {
    throw fail(400, 'الموافقة مطلوبة');
  }

  return {
    ...out,
    consent: true,
    synthetic: true
  };
}

// Authentication and session management

function token(value) {
  return createHmac('sha256', secret)
    .update(value)
    .digest('base64url');
}

function equal(a, b) {
  return typeof a === 'string' &&
    typeof b === 'string' &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function session(req) {
  try {
    const cookie = (req.headers.cookie || '')
      .split(';')
      .map(x => x.trim())
      .find(x => x.startsWith('geh_session='));

    if (!cookie) return null;

    const [payload, signature] = cookie.slice(12).split('.');

    if (!equal(token(payload), signature)) return null;

    const data = JSON.parse(
      Buffer.from(payload, 'base64url')
    );

    if (data.exp < Date.now()) return null;

    const role = demo ? data.role : roles[data.email];

    if (!['admin', 'researcher', 'staff'].includes(role)) {
      return null;
    }

    return { ...data, role };

  } catch {
    return null;
  }
}

function cookieHeader(value, age = 3600) {
  return 'geh_session=' + value +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    age + (demo ? '' : '; Secure');
}

async function login(email, password) {
  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    email.length > 254 ||
    password.length > 300
  ) {
    throw fail(400, 'بيانات دخول غير صالحة');
  }

  email = email.trim().toLowerCase();

  if (demo) {
    const role = email.split('@')[0];

    if (
      !['staff', 'researcher', 'admin'].includes(role) ||
      email !== role + '@demo.test' ||
      password !== 'Demo123!'
    ) {
      throw fail(401, 'بيانات الدخول غير صحيحة');
    }

    return { email, role };
  }

  const role = roles[email];

  if (!['staff', 'researcher', 'admin'].includes(role)) {
    throw fail(401, 'بيانات الدخول غير صحيحة أو الحساب غير مصرح');
  }

  const response = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' +
      encodeURIComponent(apiKey),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        password,
        returnSecureToken: true
      }),
      signal: AbortSignal.timeout(12000)
    }
  );

  if (!response.ok) {
    throw fail(401, 'بيانات الدخول غير صحيحة أو الحساب غير مصرح');
  }

  const result = await response.json();

  if (
    result.email?.toLowerCase() !== email ||
    !result.idToken ||
    !result.localId
  ) {
    throw fail(401, 'تعذر التحقق من الحساب');
  }

  return { email, role };
}

// Cloud Firestore connection

let access;

async function googleToken() {
  if (access && access.expires > Date.now() + 60000) {
    return access.value;
  }

  const now = Math.floor(Date.now() / 1000);

  const b64 = value =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

  const jwt = b64({
    alg: 'RS256',
    typ: 'JWT'
  }) + '.' + b64({
    iss: service.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  });

  const signature = createSign('RSA-SHA256')
    .update(jwt)
    .sign(service.private_key, 'base64url');

  const response = await fetch(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt + '.' + signature
      }),
      signal: AbortSignal.timeout(12000)
    }
  );

  if (!response.ok) {
    throw fail(503, 'تعذر الاتصال بقاعدة البيانات');
  }

  const result = await response.json();

  access = {
    value: result.access_token,
    expires: Date.now() + result.expires_in * 1000
  };

  return access.value;
}

const encode = value =>
  typeof value === 'boolean'
    ? { booleanValue: value }
    : Array.isArray(value)
    ? { arrayValue: { values: value.map(encode) } }
    : typeof value === 'number'
    ? { integerValue: String(value) }
    : { stringValue: String(value) };

const decode = value =>
  'booleanValue' in value
    ? value.booleanValue
    : 'arrayValue' in value
    ? (value.arrayValue.values || []).map(decode)
    : 'integerValue' in value
    ? Number(value.integerValue)
    : value.stringValue;

const fields = row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, encode(value)])
  );

const unpack = doc =>
  Object.fromEntries(
    Object.entries(doc.fields || {})
      .map(([key, value]) => [key, decode(value)])
  );

async function firestore(resource, method = 'GET', body) {
  const base =
    'https://firestore.googleapis.com/v1/projects/' +
    encodeURIComponent(service.project_id) +
    '/databases/(default)/documents';

  const response = await fetch(base + resource, {
    method,
    headers: {
      Authorization: 'Bearer ' + await googleToken(),
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    if (response.status === 404 || response.status === 409) {
      throw fail(
        response.status,
        response.status === 409
          ? 'التقرير موجود مسبقًا'
          : 'التقرير غير موجود'
      );
    }

    throw fail(503, 'تعذر تنفيذ العملية في قاعدة البيانات');
  }

  return response.json();
}

// CRUD operations

async function list() {
  if (demo) {
    return [...memory.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const result = [];
  let next = '';

  do {
    const page = await firestore(
      '/reports?pageSize=100' +
      (next ? '&pageToken=' + encodeURIComponent(next) : '')
    );

    result.push(...(page.documents || []).map(unpack));
    next = page.nextPageToken;

  } while (next && result.length < 1000);

  return result.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt)
  );
}

async function get(id) {
  if (demo) {
    if (!memory.has(id)) {
      throw fail(404, 'التقرير غير موجود');
    }

    return memory.get(id);
  }

  return unpack(await firestore('/reports/' + id));
}

async function create(row) {
  if (demo) {
    if (memory.has(row.id)) {
      throw fail(409, 'التقرير موجود مسبقًا');
    }

    memory.set(row.id, row);
    return row;
  }

  await firestore(
    '/reports?documentId=' + row.id,
    'POST',
    { fields: fields(row) }
  );

  return row;
}

async function update(id, row) {
  if (demo) {
    if (!memory.has(id)) {
      throw fail(404, 'التقرير غير موجود');
    }

    memory.set(id, row);
    return row;
  }

  await firestore(
    '/reports/' + id + '?currentDocument.exists=true',
    'PATCH',
    { fields: fields(row) }
  );

  return row;
}

async function remove(id) {
  if (demo) {
    if (!memory.delete(id)) {
      throw fail(404, 'التقرير غير موجود');
    }

    return;
  }

  await firestore('/reports/' + id, 'DELETE');
}

// Synthetic dataset

function sample(i) {
  const pick = (key, n = 0) =>
    options[key][(i + n) % options[key].length];

  const noSymptoms = i % 11 === 0;

  const symptoms = noSymptoms
    ? ['لا توجد أعراض']
    : [
        options.symptoms[i % 8],
        options.symptoms[(i + 3) % 8]
      ];

  return {
    id: '00000000-0000-4000-8000-' +
      String(i + 1).padStart(12, '0'),

    age: pick('age'),
    gender: pick('gender'),
    area: pick('area', Math.floor(i / 5)),

    exposures: [
      pick('exposures'),
      pick('exposures', 2)
    ],

    symptoms,
    duration: pick('duration'),
    frequency: pick('frequency', 1),

    severity: noSymptoms
      ? 'لا توجد أعراض'
      : options.severity[(i + 1) % 3],

    consent: true,
    synthetic: true,

    createdAt: new Date(
      Date.now() - i * 43200000
    ).toISOString(),

    createdBy: 'seed'
  };
}

async function seed() {
  let count = 0;

  for (let i = 0; i < 50; i++) {
    try {
      await create(sample(i));
      count++;
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }

  return count;
}

// Research statistics

function aggregate(rows) {
  const counts = key =>
    options[key].map(label => ({
      label,
      count: rows.filter(row =>
        Array.isArray(row[key])
          ? row[key].includes(label)
          : row[key] === label
      ).length
    }));

  return {
    total: rows.length,

    symptomatic: rows.filter(
      row => !row.symptoms.includes('لا توجد أعراض')
    ).length,

    severe: rows.filter(
      row => row.severity === 'شديدة'
    ).length,

    areas: counts('area'),
    exposures: counts('exposures'),
    symptoms: counts('symptoms'),
    severity: counts('severity'),
    age: counts('age')
  };
}

function publicRow(row) {
  const { createdBy, ...data } = row;
  return data;
}

// HTTP utilities

function json(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });

  res.end(JSON.stringify(data));
}

async function body(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) {
    throw fail(415, 'Content-Type must be application/json');
  }

  let buffer = '';

  for await (const chunk of req) {
    buffer += chunk;

    if (buffer.length > 16384) {
      throw fail(413, 'حجم الطلب كبير');
    }
  }

  try {
    const data = JSON.parse(buffer || '{}');

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error();
    }

    return data;

  } catch {
    throw fail(400, 'طلب غير صالح');
  }
}

const rate = new Map();

function throttle(req) {
  const key = req.socket.remoteAddress + '|' +
    (req.headers['x-forwarded-for'] || '')
      .split(',').at(-1).trim();

  const now = Date.now();

  for (const [key, value] of rate) {
    if (value.until < now) rate.delete(key);
  }

  const old = rate.get(key) || {
    count: 0,
    until: now + 60000
  };

  if (old.count >= 12) {
    throw fail(429, 'محاولات كثيرة، حاول بعد دقيقة');
  }

  old.count++;
  rate.set(key, old);
}

// Frontend files

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8']
};

if (demo) await seed();

// REST API server

const server = http.createServer(async (req, res) => {

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');

  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );

  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  try {

    if (m === 'GET' && assets[p]) {
      const [file, contentType] = assets[p];

      const content = await readFile(path.join(root, file));

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });

      return res.end(content);
    }

    if (m === 'GET' && p === '/health') {
      return json(res, 200, {
        status: 'ok',
        configured: ready,
        mode: demo ? 'demo' : 'cloud'
      });
    }

    if (!p.startsWith('/api/')) {
      throw fail(404, 'Not found');
    }

    if (m === 'GET' && p === '/api/config') {
      return json(res, 200, {
        options,
        demo,
        configured: ready
      });
    }

    if (!ready) {
      throw fail(503, 'يجب إعداد اتصال Firebase أولاً');
    }

    if (
      !['GET', 'HEAD'].includes(m) &&
      (
        req.headers['x-geh-request'] !== '1' ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
    ) {
      throw fail(403, 'طلب غير مصرح');
    }

    // Login

    if (m === 'POST' && p === '/api/login') {
      throttle(req);

      const { email, password } = await body(req);
      const data = await login(email, password);

      const payload = Buffer.from(
        JSON.stringify({
          ...data,
          exp: Date.now() + 3600000
        })
      ).toString('base64url');

      return json(
        res,
        200,
        { role: data.role },
        {
          'Set-Cookie': cookieHeader(
            payload + '.' + token(payload)
          )
        }
      );
    }

    // Logout

    if (m === 'POST' && p === '/api/logout') {
      return json(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': cookieHeader('', 0) }
      );
    }

    const user = session(req);

    if (m === 'GET' && p === '/api/me') {
      return json(res, 200, {
        role: user?.role || null
      });
    }

    if (!user) throw fail(401, 'سجل الدخول أولاً');

    const permit = (...allowed) => {
      if (!allowed.includes(user.role)) {
        throw fail(403, 'لا تملك صلاحية تنفيذ العملية');
      }
    };

    // Read reports

    if (m === 'GET' && p === '/api/reports') {
      permit('admin', 'researcher');

      return json(
        res, 200,
        (await list()).map(publicRow)
      );
    }

    // Research dashboard

    if (m === 'GET' && p === '/api/stats') {
      permit('admin', 'researcher');

      return json(res, 200, aggregate(await list()));
    }

    // Create report

    if (m === 'POST' && p === '/api/reports') {
      permit('staff', 'admin');

      const data = await body(req);
      const row = validate(data);
      const id = data.id || randomUUID();

      if (!uuid.test(id)) {
        throw fail(400, 'معرّف غير صالح');
      }

      try {
        const existing = await get(id);

        if (existing.createdBy === user.email) {
          return json(res, 200, { id, duplicate: true });
        }

        throw fail(409, 'المعرّف مستخدم');

      } catch (error) {
        if (error.status !== 404) throw error;
      }

      await create({
        ...row,
        id,
        createdAt: new Date().toISOString(),
        createdBy: user.email
      });

      return json(res, 201, { id });
    }

    // Generate 50 synthetic records

    if (m === 'POST' && p === '/api/admin/seed') {
      permit('admin');

      return json(res, 200, {
        inserted: await seed()
      });
    }

    // Update and delete reports

    const match = p.match(/^\/api\/reports\/([^/]+)$/);

    if (match && uuid.test(match[1])) {
      permit('admin');

      const id = match[1];

      if (m === 'PUT') {
        const old = await get(id);
        const row = validate(await body(req));

        await update(id, {
          ...old,
          ...row,
          updatedAt: new Date().toISOString()
        });

        return json(res, 200, { id });
      }

      if (m === 'DELETE') {
        await remove(id);
        return json(res, 200, { id });
      }
    }

    throw fail(404, 'المسار غير موجود');

  } catch (error) {
    if (!error.status) {
      console.error('Request failed:', error.name);
    }

    if (!res.headersSent) {
      json(res, error.status || 500, {
        error: error.status
          ? error.message
          : 'تعذر إكمال الطلب'
      });
    } else {
      res.end();
    }
  }
});

// Start the cloud web service

server.listen(
  Number(process.env.PORT || 3000),
  demo ? '127.0.0.1' : '0.0.0.0',
  () => {
    console.log(
      'Gaza Environmental Health listening; ' +
      (
        demo
          ? 'LOCAL DEMO'
          : ready
          ? 'CLOUD CONFIGURED'
          : 'CONFIGURATION REQUIRED'
      )
    );
  }
);
