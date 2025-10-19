// Простая утилита форматирования
const fmt = {
  money(x) {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 }).format(x ?? 0);
  },
  percent(x) {
    return (x ?? 0).toFixed(2).replace('.', ',');
  },
  dateISO(d) {
    return new Date(d).toISOString().slice(0, 10);
  }
};

// Хранилище данных ИПЦ
let ipcData = [];
let ipcMeta = { generated: null, source: 'rosstat.gov.ru' };

async function loadBuiltinIPC() {
  try {
    const res = await fetch('ipc.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('Не удалось загрузить встроенные данные ИПЦ');
    const json = await res.json();
    ipcData = json.data || [];
    ipcMeta.generated = json.generated || null;
    ipcMeta.source = json.source || ipcMeta.source;
    showIPCMeta();
  } catch (e) {
    alert(e.message);
  }
}

function showIPCMeta() {
  const el = document.getElementById('ipcMeta');
  if (!ipcData?.length) {
    el.textContent = 'ИПЦ не загружены.';
    return;
  }
  const from = ipcData[ipcData.length - 1]?.start ?? ipcData[0]?.start;
  const to = ipcData[0]?.end ?? ipcData[ipcData.length - 1]?.end;
  el.textContent = `Загружено периодов: ${ipcData.length}. Диапазон: ${from} — ${to}. Источник: ${ipcMeta.source}.`;
}

// Парсинг CSV Росстата: ожидается колонки: start,end,ipc,days
async function parseIPCFile(file) {
  const text = await file.text();
  if (file.name.endsWith('.json')) {
    const json = JSON.parse(text);
    return json.data || [];
  }
  // Простой CSV парсер
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(',').map(s => s.trim());
  const idx = {
    start: header.indexOf('start'),
    end: header.indexOf('end'),
    ipc: header.indexOf('ipc'),
    days: header.indexOf('days')
  };
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const row = {
      start: cols[idx.start],
      end: cols[idx.end],
      ipc: Number(cols[idx.ipc]),
      days: Number(cols[idx.days])
    };
    if (row.start && row.end && isFinite(row.ipc)) rows.push(row);
  }
  return rows;
}

function clampDateToRange(d, min, max) {
  return new Date(Math.max(min.getTime(), Math.min(max.getTime(), d.getTime())));
}

function daysBetweenInclusive(start, end) {
  const ms = (new Date(fmt.dateISO(end)) - new Date(fmt.dateISO(start))) + 24*3600*1000;
  return Math.max(0, Math.round(ms / (24*3600*1000)));
}

// Расчёт индексации
// Метод per_day: коэффициент месяца = (ipc/100) * (daysUsed / daysInMonth)
// Метод per_month: если охвачен весь месяц, берём ipc целиком, иначе 0
function computeIndexation({ amount, dateFrom, dateTo, method }) {
  if (!ipcData?.length) throw new Error('Нет данных ИПЦ. Загрузите встроенные или файл.');
  if (dateFrom > dateTo) throw new Error('Дата начала позже даты окончания');

  // Считаем по имеющимся периодам (ipcData ожидается отсортированным по времени, без пропусков)
  // Допускаем, что массив может быть в обратном порядке. Отсортируем по start возрастанию.
  const rows = [...ipcData].sort((a, b) => new Date(a.start) - new Date(b.start));

  const result = [];
  let currentAmount = amount;

  const globalStart = new Date(rows[0].start);
  const globalEnd = new Date(rows[rows.length - 1].end);

  const clampedFrom = clampDateToRange(dateFrom, globalStart, globalEnd);
  const clampedTo = clampDateToRange(dateTo, globalStart, globalEnd);

  for (const r of rows) {
    const monthStart = new Date(r.start);
    const monthEnd = new Date(r.end);

    if (monthEnd < clampedFrom || monthStart > clampedTo) continue; // вне диапазона

    const overlapStart = new Date(Math.max(monthStart, clampedFrom));
    const overlapEnd = new Date(Math.min(monthEnd, clampedTo));

    const daysInMonth = r.days || daysBetweenInclusive(monthStart, monthEnd);
    const daysUsed = daysBetweenInclusive(overlapStart, overlapEnd);

    let coef = 0;
    if (method === 'per_day') {
      const monthCoef = r.ipc / 100; // например 101.23 => 1.0123 => рост 1.23% => ipc/100 - 1? Здесь ожидаем ИПЦ как 101.23
      const growth = (monthCoef - 1);
      coef = growth * (daysUsed / daysInMonth);
    } else {
      // per_month: если охвачен весь месяц
      if (daysUsed >= daysInMonth) {
        coef = (r.ipc / 100) - 1;
      } else {
        coef = 0;
      }
    }

    const delta = currentAmount * coef;
    currentAmount += delta;

    result.push({
      period: `${fmt.dateISO(monthStart)} — ${fmt.dateISO(monthEnd)}`,
      ipc: r.ipc,
      daysInMonth,
      daysUsed,
      coef,
      delta,
      amountAfter: currentAmount
    });
  }

  const totalDelta = result.reduce((s, x) => s + x.delta, 0);
  return { rows: result, totalDelta, finalAmount: currentAmount, from: clampedFrom, to: clampedTo };
}

function renderTable(rows) {
  const tbody = document.querySelector('#details tbody');
  tbody.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${r.period}</td>
      <td>${fmt.percent(r.ipc)}</td>
      <td>${r.daysInMonth}</td>
      <td>${r.daysUsed}</td>
      <td>${(r.coef * 100).toFixed(4).replace('.', ',')}%</td>
      <td>${fmt.money(r.delta)}</td>
      <td>${fmt.money(r.amountAfter)}</td>
    `;
    tbody.appendChild(tr);
  }
}

function renderSummary({ totalDelta, finalAmount, from, to }) {
  const el = document.getElementById('summary');
  el.innerHTML = `
    <div><strong>Период:</strong> ${fmt.dateISO(from)} — ${fmt.dateISO(to)}</div>
    <div><strong>Индексация:</strong> ${fmt.money(totalDelta)}</div>
    <div><strong>Итоговая сумма:</strong> ${fmt.money(finalAmount)}</div>
  `;
}

function exportRowsToCsv(rows) {
  const header = ['period','ipc_percent','days_in_month','days_used','coef_percent','delta_rub','amount_after_rub'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.period,
      r.ipc.toFixed(2),
      r.daysInMonth,
      r.daysUsed,
      (r.coef * 100).toFixed(4),
      r.delta.toFixed(2),
      r.amountAfter.toFixed(2)
    ].join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `indexation_${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function attachEvents() {
  document.getElementById('loadBuiltin').addEventListener('click', async () => {
    await loadBuiltinIPC();
  });

  document.getElementById('fileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      ipcData = await parseIPCFile(file);
      showIPCMeta();
    } catch (err) {
      alert('Ошибка чтения файла ИПЦ: ' + err.message);
    }
  });

  document.getElementById('form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const amount = Number(document.getElementById('amount').value);
      const dateFrom = new Date(document.getElementById('dateFrom').value);
      const dateTo = new Date(document.getElementById('dateTo').value);
      const method = document.getElementById('method').value;

      const { rows, totalDelta, finalAmount, from, to } = computeIndexation({ amount, dateFrom, dateTo, method });
      renderTable(rows);
      renderSummary({ totalDelta, finalAmount, from, to });
      document.getElementById('exportCsv').disabled = rows.length === 0;

    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('resetBtn').addEventListener('click', () => {
    document.querySelector('#details tbody').innerHTML = '';
    document.getElementById('summary').innerHTML = '';
    document.getElementById('exportCsv').disabled = true;
  });

  document.getElementById('exportCsv').addEventListener('click', () => {
    const tbody = document.querySelector('#details tbody');
    const rows = Array.from(tbody.querySelectorAll('tr')).map(tr => {
      const tds = tr.querySelectorAll('td');
      return {
        period: tds[0].textContent,
        ipc: Number(tds[1].textContent.replace(',', '.')),
        daysInMonth: Number(tds[2].textContent),
        daysUsed: Number(tds[3].textContent),
        coef: Number(tds[4].textContent.replace('%','').replace(',', '.')) / 100,
        delta: Number(tds[5].textContent.replace(/[^0-9.-]+/g, '')),
        amountAfter: Number(tds[6].textContent.replace(/[^0-9.-]+/g, '')),
      };
    });
    exportRowsToCsv(rows);
  });
}

// Предзагрузка встроенных ИПЦ при открытии (опционально)
window.addEventListener('DOMContentLoaded', async () => {
  attachEvents();
  try {
    await loadBuiltinIPC();
  } catch {}
});
