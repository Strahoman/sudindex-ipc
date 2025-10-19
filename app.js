(function(){
  "use strict";

  const dom = {
    form: document.getElementById("calcForm"),
    amount: document.getElementById("amount"),
    startDate: document.getElementById("startDate"),
    endDate: document.getElementById("endDate"),
    kCoef: document.getElementById("kCoef"),
    kTotal: document.getElementById("kTotal"),
    kDelta: document.getElementById("kDelta"),
    resultsBody: document.getElementById("resultsBody"),
    errorBox: document.getElementById("errorBox"),
    csvBtn: document.getElementById("csvBtn"),
    printBtn: document.getElementById("printBtn"),
    resetBtn: document.getElementById("resetBtn"),
    ipcGenerated: document.getElementById("ipcGenerated"),
    ipcLastPeriod: document.getElementById("ipcLastPeriod"),
  };

  const ruCurrency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
  const ruNumber2 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const ruNumber4 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4, minimumFractionDigits: 2 });

  const MONTHS_RU = [
    'Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'
  ];

  /**
   * State for IPC data
   * monthsByKey: { 'YYYY-MM': { year, monthIndex, daysInMonth, ipcPercent, monthCoeff } }
   */
  const ipcState = {
    generated: null,
    source: null,
    monthsByKey: new Map(),
    keysSorted: [],
  };

  function parseYmdToUTC(ymd){
    const [y,m,d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m-1, d));
  }
  function toKeyFromDateUTC(dt){
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}`;
  }
  function monthBoundsUTC(dt){
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const start = new Date(Date.UTC(y, m, 1));
    const end = new Date(Date.UTC(y, m+1, 0)); // last day prev to next month
    const days = Math.round((end - start) / 86400000) + 1;
    return { start, end, days };
  }
  function addMonthsUTC(dt, n){
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const d = new Date(Date.UTC(y, m + n, 1));
    return d;
  }
  function clampDateUTC(dt, minDt, maxDt){
    return new Date(Math.min(Math.max(dt.getTime(), minDt.getTime()), maxDt.getTime()));
  }
  function daysInclusiveUTC(a, b){
    const ms = (Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()) - Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()));
    return Math.abs(Math.round(ms / 86400000)) + 1;
  }
  function percentStr(p){
    return ruNumber2.format(p) + '%';
  }

  async function loadIPC(){
    const res = await fetch('./ipc.json', { cache: 'no-cache' });
    if(!res.ok) throw new Error('Не удалось загрузить ipc.json');
    const json = await res.json();
    ipcState.generated = json.generated || null;
    ipcState.source = json.source || null;
    ipcState.monthsByKey.clear();

    for(const row of (json.data||[])){
      const start = parseYmdToUTC(row.start);
      const key = `${start.getUTCFullYear()}-${String(start.getUTCMonth()+1).padStart(2,'0')}`;
      const days = Number(row.days);
      const ipcPercent = Number(row.ipc);
      if(!Number.isFinite(days) || !Number.isFinite(ipcPercent)) continue;
      const monthCoeff = ipcPercent / 100;
      ipcState.monthsByKey.set(key, {
        year: start.getUTCFullYear(),
        monthIndex: start.getUTCMonth(),
        daysInMonth: days,
        ipcPercent,
        monthCoeff,
      });
    }

    ipcState.keysSorted = Array.from(ipcState.monthsByKey.keys()).sort();

    if(dom.ipcGenerated){
      dom.ipcGenerated.textContent = ipcState.generated ? new Date(ipcState.generated).toLocaleString('ru-RU') : '—';
    }
    if(dom.ipcLastPeriod && ipcState.keysSorted.length){
      const lastKey = ipcState.keysSorted[ipcState.keysSorted.length - 1];
      const meta = ipcState.monthsByKey.get(lastKey);
      dom.ipcLastPeriod.textContent = `${MONTHS_RU[meta.monthIndex]} ${meta.year}`;
    }

    // Set sensible default dates
    const today = new Date();
    const todayUTC = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
    let defaultEnd;
    if(ipcState.keysSorted.length){
      const lastKey = ipcState.keysSorted[ipcState.keysSorted.length - 1];
      const [y, m] = lastKey.split('-').map(Number);
      const lastEnd = new Date(Date.UTC(y, m, 0));
      defaultEnd = new Date(Math.min(todayUTC.getTime(), lastEnd.getTime()));
    } else {
      defaultEnd = todayUTC;
    }
    const defaultStart = addMonthsUTC(defaultEnd, -12);
    dom.endDate.value = `${defaultEnd.getUTCFullYear()}-${String(defaultEnd.getUTCMonth()+1).padStart(2,'0')}-${String(defaultEnd.getUTCDate()).padStart(2,'0')}`;
    dom.startDate.value = `${defaultStart.getUTCFullYear()}-${String(defaultStart.getUTCMonth()+1).padStart(2,'0')}-${String(defaultStart.getUTCDate()).padStart(2,'0')}`;
  }

  function validateInputs(){
    clearError();
    const amount = Number(dom.amount.value);
    if(!Number.isFinite(amount) || amount <= 0){
      return fail('Укажите корректную сумму (> 0)');
    }
    if(!dom.startDate.value || !dom.endDate.value){
      return fail('Укажите даты начала и окончания периода');
    }
    const start = parseYmdToUTC(dom.startDate.value);
    const end = parseYmdToUTC(dom.endDate.value);
    if(end < start){
      return fail('Дата окончания раньше даты начала');
    }

    // Ensure IPC coverage
    const coverage = ensureCoverage(start, end);
    if(!coverage.ok){
      return fail(`Отсутствуют данные ИПЦ для: ${coverage.missing.join(', ')}`);
    }

    return { ok: true, amount, start, end };
  }

  function ensureCoverage(start, end){
    const missing = [];
    let cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    const endKey = `${end.getUTCFullYear()}-${String(end.getUTCMonth()+1).padStart(2,'0')}`;
    while(true){
      const key = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth()+1).padStart(2,'0')}`;
      if(!ipcState.monthsByKey.has(key)){
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        missing.push(`${MONTHS_RU[m]} ${y}`);
      }
      if(key === endKey) break;
      cur = addMonthsUTC(cur, 1);
    }
    return { ok: missing.length === 0, missing };
  }

  function calc(){
    const valid = validateInputs();
    if(!valid || !valid.ok) return;

    const amount = valid.amount;
    const start = valid.start;
    const end = valid.end;

    const partialMethod = (new FormData(dom.form).get('partialMethod')) || 'linear';

    // Build rows
    const rows = [];
    let cumulative = 1.0;

    let monthCursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    const lastMonthKey = `${end.getUTCFullYear()}-${String(end.getUTCMonth()+1).padStart(2,'0')}`;

    while(true){
      const key = `${monthCursor.getUTCFullYear()}-${String(monthCursor.getUTCMonth()+1).padStart(2,'0')}`;
      const monthMeta = ipcState.monthsByKey.get(key);
      if(!monthMeta){
        // Should not happen due to pre-check, but guard just in case
        monthCursor = addMonthsUTC(monthCursor, 1);
        if(key === lastMonthKey) break;
        continue;
      }

      const { start: mStart, end: mEnd, days: mDays } = monthBoundsUTC(monthCursor);
      const segStart = mStart < start ? start : mStart;
      const segEnd = mEnd > end ? end : mEnd;

      if(segEnd >= segStart){
        const overlapDays = daysInclusiveUTC(segEnd, segStart);
        const full = overlapDays === mDays;
        const fullCoeff = monthMeta.monthCoeff;
        const ratio = overlapDays / mDays;
        let appliedCoeff;
        if(full){
          appliedCoeff = fullCoeff;
        } else if(partialMethod === 'exp'){
          appliedCoeff = Math.pow(fullCoeff, ratio);
        } else {
          appliedCoeff = 1 + (fullCoeff - 1) * ratio; // linear
        }
        cumulative *= appliedCoeff;

        rows.push({
          label: `${MONTHS_RU[monthMeta.monthIndex]} ${monthMeta.year}`,
          overlapDays,
          mDays,
          ipcPercent: monthMeta.ipcPercent,
          appliedCoeff,
          cumulativeCoeff: cumulative,
          note: full ? '' : 'частично',
        });
      }

      if(key === lastMonthKey) break;
      monthCursor = addMonthsUTC(monthCursor, 1);
    }

    // Render
    renderTable(rows);

    const totalCoeff = cumulative;
    const total = amount * totalCoeff;
    const delta = total - amount;

    dom.kCoef.textContent = ruNumber4.format(totalCoeff);
    dom.kTotal.textContent = ruCurrency.format(total);
    dom.kDelta.textContent = ruCurrency.format(delta);
  }

  function renderTable(rows){
    dom.resultsBody.innerHTML = '';
    if(!rows.length){
      const tr = document.createElement('tr');
      tr.className = 'empty';
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'Нет данных для отображения';
      tr.appendChild(td);
      dom.resultsBody.appendChild(tr);
      return;
    }

    for(const r of rows){
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.label}</td>
        <td class="numeric">${r.overlapDays}</td>
        <td class="numeric">${r.mDays}</td>
        <td class="numeric">${ruNumber2.format(r.ipcPercent)}</td>
        <td class="numeric">${ruNumber4.format(r.appliedCoeff)}</td>
        <td class="numeric">${ruNumber4.format(r.cumulativeCoeff)}</td>
        <td>${r.note}</td>
      `;
      dom.resultsBody.appendChild(tr);
    }

    // Store rows for CSV export
    dom.resultsBody._rowsData = rows;
  }

  function clearError(){
    dom.errorBox.hidden = true;
    dom.errorBox.textContent = '';
  }
  function fail(msg){
    dom.errorBox.hidden = false;
    dom.errorBox.textContent = msg;
    return { ok: false };
  }

  function toCSV(){
    const rows = dom.resultsBody._rowsData || [];
    const header = ['Период','Дней учтено','Дней в мес.','ИПЦ, %','Коэфф.','Накопл. коэфф.','Примечание'];
    const csvRows = [header.map(s => '"'+s.replaceAll('"','""')+'"').join(',')];
    for(const r of rows){
      const row = [
        r.label,
        String(r.overlapDays),
        String(r.mDays),
        ruNumber2.format(r.ipcPercent),
        ruNumber4.format(r.appliedCoeff),
        ruNumber4.format(r.cumulativeCoeff),
        r.note || ''
      ];
      csvRows.push(row.map(s => '"'+String(s).replaceAll('"','""')+'"').join(','));
    }
    const blob = new Blob(["\uFEFF" + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'indexaciya_ipc.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(()=>{
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 0);
  }

  function onPrint(){
    window.print();
  }
  function onReset(){
    dom.form.reset();
    dom.kCoef.textContent = '—';
    dom.kTotal.textContent = '—';
    dom.kDelta.textContent = '—';
    dom.resultsBody.innerHTML = '<tr class="empty"><td colspan="7">Заполните форму и нажмите «Рассчитать»</td></tr>';
  }

  // Event listeners
  dom.form.addEventListener('submit', (e)=>{ e.preventDefault(); calc(); });
  dom.csvBtn.addEventListener('click', toCSV);
  dom.printBtn.addEventListener('click', onPrint);
  dom.resetBtn.addEventListener('click', onReset);

  // Bootstrap
  loadIPC().catch(err => fail(err.message || String(err)));
})();
