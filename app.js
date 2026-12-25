const $ = id => document.getElementById(id);

let options = {};
let role = null;
let currentPage = '';
let editing = null;
let rowsCache = [];
let toastTimer;
let retrying = false;

const roles = {
    staff: 'موظف تسجيل معتمد',
    researcher: 'باحث معتمد',
    admin: 'مسؤول النظام'
};

// Escape text displayed in HTML

const esc = value => String(value ?? '').replace(
    /[&<>"']/g,
    char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]
);

// Notifications

function toast(text, error = false) {
    const element = $('toast');

    element.textContent = text;
    element.classList.toggle('error', error);
    element.hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        element.hidden = true;
    }, 4600);
}

// REST API connection

async function api(url, method = 'GET', data) {
    const response = await fetch('/api/' + url, {
        method,

        headers: {
            'Content-Type': 'application/json',
            'X-GEH-Request': '1'
        },

        body: data === undefined
            ? undefined
            : JSON.stringify(data)
    });

    const result = await response.json();

    if (!response.ok) {
        const error = new Error(
            result.error || 'تعذر تنفيذ العملية'
        );

        error.status = response.status;

        throw error;
    }

    return result;
}

// ===================================
// OFFLINE STORAGE
// ===================================

const draftKey = 'geh-synthetic-draft-v1';

function getDraft() {
    try {
        return JSON.parse(
            localStorage.getItem(draftKey) || 'null'
        );
    } catch {
        return null;
    }
}

function putDraft(data) {
    try {
        localStorage.setItem(
            draftKey,
            JSON.stringify(data)
        );

        return true;

    } catch {
        return false;
    }
}

function clearDraft() {
    try {
        localStorage.removeItem(draftKey);
    } catch {
        // Storage may be unavailable
    }
}

function connection() {
    $('connection').textContent =
        navigator.onLine
            ? '● متصل بالإنترنت'
            : '● غير متصل بالإنترنت';
}

window.addEventListener('offline', connection);

window.addEventListener('online', async () => {
    connection();

    if (role === 'staff' || role === 'admin') {
        await retryDraft();
    }
});

async function retryDraft() {
    const pending = getDraft();

    if (
        !pending?.queued ||
        !navigator.onLine ||
        retrying ||
        !['staff', 'admin'].includes(role)
    ) {
        return;
    }

    retrying = true;

    try {
        await api('reports', 'POST', pending.data);

        clearDraft();

        toast('تم إرسال التقرير المحفوظ بعد استعادة الاتصال');

        if (currentPage === 'report' && !editing) {
            renderForm();
        }

    } catch {
        // Retry later when the connection returns
    } finally {
        retrying = false;
    }
}

// ===================================
// ROLE-BASED NAVIGATION
// ===================================

function shell(userRole) {
    role = userRole;

    $('loginView').hidden = Boolean(role);
    $('appView').hidden = !role;

    if (!role) return;

    $('userRole').textContent = roles[role];

    let pages;

    if (role === 'staff') {
        pages = [
            ['report', '✚ إضافة تقرير صحي']
        ];

    } else if (role === 'researcher') {
        pages = [
            ['stats', '▥ البحث والإحصائيات'],
            ['records', '▤ التقارير الصحية']
        ];

    } else {
        pages = [
            ['stats', '▦ لوحة التحكم'],
            ['report', '✚ إضافة تقرير صحي'],
            ['records', '▤ إدارة التقارير']
        ];
    }

    $('nav').innerHTML = pages.map(([page, title]) => `
        <button type="button" data-page="${page}">
            ${title}
        </button>
    `).join('');

    $('nav').querySelectorAll('button').forEach(button => {
        button.onclick = () => show(button.dataset.page);
    });

    connection();

    show(pages[0][0]);

    retryDraft();
}

function show(page) {
    currentPage = page;
    editing = null;

    document.querySelectorAll('#nav button').forEach(button => {
        button.classList.toggle(
            'active',
            button.dataset.page === page
        );
    });

    if (page === 'report') {
        renderForm();

    } else if (page === 'stats') {
        renderStats();

    } else {
        renderRecords();
    }
}

// ===================================
// HEALTH REPORT FORM
// ===================================

function choice(key, value, type, selected) {
    return `
        <label class="choice">

            <input
                type="${type}"
                name="${key}"
                value="${esc(value)}"
                ${selected.includes(value) ? 'checked' : ''}
            >

            <span>${esc(value)}</span>

        </label>
    `;
}

function group(key, label, data, type = 'radio', three = false) {
    const selected = Array.isArray(data[key])
        ? data[key]
        : [data[key]];

    return `
        <fieldset>

            <legend>${label}</legend>

            <div class="choices ${three ? 'three' : ''}">

                ${options[key].map(value =>
                    choice(key, value, type, selected)
                ).join('')}

            </div>

        </fieldset>
    `;
}

function section(number, title, content) {
    return `
        <section class="section-card">

            <div class="section-heading">

                <span>${number}</span>

                <h2>${title}</h2>

            </div>

            ${content}

        </section>
    `;
}

function readForm(form) {
    const formData = new FormData(form);
    const report = {};

    for (const key of [
        'age',
        'gender',
        'area',
        'duration',
        'frequency',
        'severity'
    ]) {
        report[key] = formData.get(key);
    }

    for (const key of ['exposures', 'symptoms']) {
        report[key] = formData.getAll(key);
    }

    report.consent = formData.get('consent') === 'on';

    return report;
}

function renderForm(existing = null) {
    const pending = !existing ? getDraft() : null;

    const data = existing || pending?.data || {};

    editing = existing?.id || null;

    $('content').innerHTML = `

        <div class="page-head">

            <div>

                <h1>
                    ${editing
                        ? 'تعديل التقرير الصحي'
                        : 'إضافة تقرير صحي جديد'}
                </h1>

                <p>
                    اختر البيانات بعد مراجعتها مع المستفيد.
                    لا يُطلب أي اسم أو عنوان دقيق.
                </p>

            </div>

        </div>

        <form class="report-form" id="reportForm">

            ${section(
                '01',
                'البيانات العامة',

                group('age', 'الفئة العمرية', data) +

                group(
                    'gender',
                    'الجنس',
                    data,
                    'radio',
                    true
                ) +

                `
                <fieldset>

                    <legend>المنطقة</legend>

                    <select name="area" required>

                        <option value="">اختر المنطقة</option>

                        ${options.area.map(area => `
                            <option
                                ${data.area === area ? 'selected' : ''}
                            >
                                ${esc(area)}
                            </option>
                        `).join('')}

                    </select>

                </fieldset>
                `
            )}

            ${section(
                '02',
                'مصادر التعرض للملوثات',

                '<p class="hint">يمكن اختيار أكثر من مصدر.</p>' +

                group(
                    'exposures',
                    'مصادر التعرض',
                    data,
                    'checkbox'
                )
            )}

            ${section(
                '03',
                'الأعراض الصحية',

                '<p class="hint">حدد جميع الأعراض المبلغ عنها.</p>' +

                group(
                    'symptoms',
                    'الأعراض',
                    data,
                    'checkbox'
                )
            )}

            ${section(
                '04',
                'مدة التعرض وشدة الأعراض',

                group(
                    'duration',
                    'مدة التعرض اليومية',
                    data,
                    'radio',
                    true
                ) +

                group(
                    'frequency',
                    'تكرار التعرض',
                    data,
                    'radio',
                    true
                ) +

                group(
                    'severity',
                    'شدة الأعراض',
                    data,
                    'radio',
                    true
                )
            )}

            <section class="section-card">

                <label class="consent">

                    <input
                        type="checkbox"
                        name="consent"
                        ${data.consent ? 'checked' : ''}
                        required
                    >

                    <span>
                        أؤكد الحصول على الموافقة المسبقة من
                        المستفيد أو ولي أمر القاصر.
                        هذا التقرير بيانات اصطناعية لأغراض
                        المشروع الأكاديمي فقط.
                    </span>

                </label>

                <div class="actions">

                    <button class="primary" type="submit">

                        ${editing
                            ? 'حفظ التعديلات'
                            : 'إرسال التقرير الصحي'}

                        ←

                    </button>

                    <button
                        type="button"
                        class="secondary"
                        id="resetReport"
                    >

                        ${editing ? 'إلغاء' : 'إعادة تعيين'}

                    </button>

                </div>

                <p
                    class="message"
                    id="reportError"
                    role="alert"
                ></p>

            </section>

        </form>
    `;

    const form = $('reportForm');

    const none = [...form.querySelectorAll('[name=symptoms]')]
        .find(element => element.value === 'لا توجد أعراض');

    const severity = [
        ...form.querySelectorAll('[name=severity]')
    ];

    // No symptoms is mutually exclusive

    const normalize = () => {
        const isNone = none.checked;

        for (const element of severity) {

            element.disabled = isNone
                ? element.value !== 'لا توجد أعراض'
                : element.value === 'لا توجد أعراض';

            if (isNone) {
                element.checked =
                    element.value === 'لا توجد أعراض';

            } else if (element.value === 'لا توجد أعراض') {
                element.checked = false;
            }
        }
    };

    form.querySelectorAll('[name=symptoms]').forEach(element => {

        element.addEventListener('change', () => {

            if (element.checked) {

                if (element === none) {

                    form.querySelectorAll('[name=symptoms]')
                        .forEach(item => {

                            if (item !== none) {
                                item.checked = false;
                            }

                        });

                } else {
                    none.checked = false;
                }
            }

            normalize();
        });
    });

    normalize();

    $('resetReport').onclick = () => {

        if (editing) {
            show('records');

        } else if (confirm('هل تريد مسح البيانات؟')) {
            clearDraft();
            renderForm();
        }
    };

    // Submit health report

    form.onsubmit = async event => {

        event.preventDefault();

        const button = form.querySelector('[type=submit]');
        const data = readForm(form);

        if (
            !data.age ||
            !data.gender ||
            !data.area ||
            !data.duration ||
            !data.frequency ||
            !data.severity ||
            !data.exposures.length ||
            !data.symptoms.length ||
            !data.consent
        ) {
            $('reportError').textContent =
                'يرجى إكمال جميع الحقول والموافقة قبل الإرسال.';

            return;
        }

        const id = editing ||
            getDraft()?.data?.id ||
            crypto.randomUUID();

        data.id = id;

        button.disabled = true;
        $('reportError').textContent = '';

        try {

            if (!editing && !navigator.onLine) {

                if (!putDraft({ data, queued: true })) {
                    throw new Error(
                        'تعذر حفظ التقرير محليًا'
                    );
                }

                toast(
                    'تم حفظ التقرير مؤقتًا وسيُرسل عند عودة الاتصال'
                );

                return;
            }

            await api(
                editing ? 'reports/' + editing : 'reports',
                editing ? 'PUT' : 'POST',
                data
            );

            clearDraft();

            toast(
                editing
                    ? 'تم حفظ التعديلات'
                    : 'تم حفظ التقرير بنجاح'
            );

            show(editing ? 'records' : 'report');

        } catch (error) {

            if (
                !editing &&
                (!error.status || error.status >= 500) &&
                putDraft({ data, queued: true })
            ) {
                toast(
                    'تعذر الاتصال؛ تم حفظ التقرير مؤقتًا.',
                    true
                );

            } else {
                $('reportError').textContent = error.message;
            }

        } finally {
            button.disabled = false;
        }
    };
}

// ===================================
// RESEARCH DASHBOARD
// ===================================

function chart(title, items, max) {
    return `
        <section class="chart">

            <h2>${title}</h2>

            ${items.map(item => `

                <div class="bar-row">

                    <div class="bar-label">

                        <span>${esc(item.label)}</span>

                        <strong>${item.count}</strong>

                    </div>

                    <div class="bar-track">

                        <div class="bar-fill"
                            style="width:${Math.min(
                                100,
                                item.count / Math.max(1, max) * 100
                            )}%">
                        </div>

                    </div>

                </div>

            `).join('')}

        </section>
    `;
}

async function renderStats() {

    $('content').innerHTML =
        '<div class="empty">جاري تحميل الإحصائيات...</div>';

    try {
        const statistics = await api('stats');

        if (currentPage !== 'stats') return;

        $('content').innerHTML = `

            <div class="page-head">

                <div>

                    <h1>

                        ${role === 'admin'
                            ? 'لوحة التحكم'
                            : 'البحث والإحصائيات'}

                    </h1>

                    <p>
                        تحليل وصفي للبيانات الاصطناعية،
                        ولا يمثل نتائج صحية فعلية أو علاقة سببية.
                    </p>

                </div>

                ${role === 'admin' ? `

                    <button id="seedBtn" class="primary">
                        إضافة 50 سجلًا تجريبيًا
                    </button>

                ` : ''}

            </div>

            <div class="grid-stats">

                <div class="stat">

                    <strong>${statistics.total}</strong>

                    <span>إجمالي التقارير</span>

                </div>

                <div class="stat">

                    <strong>${statistics.symptomatic}</strong>

                    <span>تقارير تتضمن أعراضًا</span>

                </div>

                <div class="stat">

                    <strong>${statistics.severe}</strong>

                    <span>أعراض شديدة</span>

                </div>

            </div>

            <div class="charts">

                ${chart(
                    'توزيع التقارير حسب المنطقة',
                    statistics.areas,
                    statistics.total
                )}

                ${chart(
                    'مصادر التعرض للملوثات',
                    statistics.exposures,
                    statistics.total
                )}

                ${chart(
                    'الأعراض الصحية المسجلة',
                    statistics.symptoms,
                    statistics.total
                )}

                ${chart(
                    'شدة الأعراض',
                    statistics.severity,
                    statistics.total
                )}

                ${chart(
                    'توزيع الفئات العمرية',
                    statistics.age,
                    statistics.total
                )}

            </div>
        `;

        if ($('seedBtn')) {

            $('seedBtn').onclick = async () => {

                const button = $('seedBtn');

                button.disabled = true;
                button.textContent = 'جاري إنشاء السجلات...';

                try {
                    const result = await api(
                        'admin/seed',
                        'POST',
                        {}
                    );

                    toast(
                        'تمت إضافة ' +
                        result.inserted +
                        ' سجلًا جديدًا'
                    );

                    renderStats();

                } catch (error) {
                    toast(error.message, true);

                    button.disabled = false;

                    button.textContent =
                        'إضافة 50 سجلًا تجريبيًا';
                }
            };
        }

    } catch (error) {

        $('content').innerHTML =
            '<p class="empty">' +
            esc(error.message) +
            '</p>';
    }
}

// ===================================
// REPORT MANAGEMENT
// ===================================

async function renderRecords() {

    $('content').innerHTML =
        '<div class="empty">جاري تحميل التقارير...</div>';

    try {

        rowsCache = await api('reports');

        if (currentPage !== 'records') return;

        $('content').innerHTML = `

            <div class="page-head">

                <div>

                    <h1>

                        ${role === 'admin'
                            ? 'إدارة التقارير'
                            : 'التقارير البحثية'}

                    </h1>

                    <p>السجلات الاصطناعية غير التعريفية فقط.</p>

                </div>

            </div>

            <div class="filter">

                <select id="areaFilter">

                    <option value="">كل المناطق</option>

                    ${options.area.map(area => `
                        <option>${esc(area)}</option>
                    `).join('')}

                </select>

                <span id="rowCount"></span>

            </div>

            <div id="tableWrap"></div>
        `;

        $('areaFilter').onchange = drawRows;

        drawRows();

    } catch (error) {

        $('content').innerHTML =
            '<p class="empty">' +
            esc(error.message) +
            '</p>';
    }
}

function drawRows() {

    const area = $('areaFilter').value;

    const rows = rowsCache.filter(
        report => !area || report.area === area
    );

    $('rowCount').textContent = rows.length + ' تقرير';

    if (!rows.length) {

        $('tableWrap').innerHTML =
            '<div class="empty">لا توجد تقارير مطابقة.</div>';

        return;
    }

    $('tableWrap').innerHTML = `

        <div class="table-card">

            <table>

                <thead>

                    <tr>

                        <th>التاريخ</th>
                        <th>المنطقة</th>
                        <th>العمر / الجنس</th>
                        <th>مصادر التعرض</th>
                        <th>الأعراض</th>
                        <th>المدة / التكرار</th>
                        <th>الشدة</th>

                        ${role === 'admin'
                            ? '<th>إدارة</th>'
                            : ''}

                    </tr>

                </thead>

                <tbody>

                    ${rows.map(report => `

                        <tr>

                            <td>${esc(report.createdAt.slice(0, 10))}</td>

                            <td>${esc(report.area)}</td>

                            <td>
                                ${esc(report.age)} /
                                ${esc(report.gender)}
                            </td>

                            <td>
                                ${esc(report.exposures.join('، '))}
                            </td>

                            <td>
                                ${esc(report.symptoms.join('، '))}
                            </td>

                            <td>
                                ${esc(report.duration)} /
                                ${esc(report.frequency)}
                            </td>

                            <td>${esc(report.severity)}</td>

                            ${role === 'admin' ? `

                                <td>

                                    <button
                                        class="secondary edit"
                                        data-id="${esc(report.id)}"
                                    >
                                        تعديل
                                    </button>

                                    <button
                                        class="danger delete"
                                        data-id="${esc(report.id)}"
                                    >
                                        حذف
                                    </button>

                                </td>

                            ` : ''}

                        </tr>

                    `).join('')}

                </tbody>

            </table>

        </div>
    `;

    // Admin editing permissions

    document.querySelectorAll('.edit').forEach(button => {

        button.onclick = () => {

            const report = rowsCache.find(
                item => item.id === button.dataset.id
            );

            renderForm(report);
        };
    });

    // Admin deletion permissions

    document.querySelectorAll('.delete').forEach(button => {

        button.onclick = async () => {

            if (!confirm('هل تريد حذف هذا السجل التجريبي؟')) {
                return;
            }

            try {

                await api(
                    'reports/' + button.dataset.id,
                    'DELETE'
                );

                toast('تم حذف التقرير');

                renderRecords();

            } catch (error) {
                toast(error.message, true);
            }
        };
    });
}

// ===================================
// LOGIN AND LOGOUT
// ===================================

$('passwordToggle').onclick = () => {

    const password = $('password');

    password.type =
        password.type === 'password'
            ? 'text'
            : 'password';

    $('passwordToggle').textContent =
        password.type === 'password'
            ? 'إظهار'
            : 'إخفاء';
};

$('loginForm').onsubmit = async event => {

    event.preventDefault();

    const button = event.target.querySelector('[type=submit]');

    button.disabled = true;

    $('loginError').textContent = '';

    try {

        const result = await api('login', 'POST', {

            email: $('email').value,

            password: $('password').value

        });

        $('password').value = '';

        shell(result.role);

    } catch (error) {

        $('loginError').textContent = error.message;

    } finally {
        button.disabled = false;
    }
};

$('logoutBtn').onclick = async () => {

    if (
        getDraft()?.queued &&
        !confirm('يوجد تقرير محفوظ لم يُرسل بعد. هل تريد تسجيل الخروج ومسحه؟')
    ) {
        return;
    }

    try {

        await api('logout', 'POST', {});

        clearDraft();

        shell(null);

    } catch (error) {
        toast(error.message, true);
    }
};

// ===================================
// INITIALIZE APPLICATION
// ===================================

(async () => {

    try {

        const config = await api('config');

        options = config.options;

        if (config.demo) {

            $('demoNotice').hidden = false;

            $('demoNotice').textContent =
                'اختبار محلي: staff@demo.test أو ' +
                'researcher@demo.test أو admin@demo.test ' +
                '· كلمة المرور Demo123!';
        }

        if (!config.configured) {

            $('loginError').textContent =
                'يجب إعداد Firebase قبل تسجيل الدخول.';

            $('loginForm')
                .querySelector('[type=submit]')
                .disabled = true;

            return;
        }

        const user = await api('me');

        shell(user.role);

    } catch {

        $('loginError').textContent =
            'تعذر الاتصال بالخادم. حاول مجددًا.';
    }

})();
