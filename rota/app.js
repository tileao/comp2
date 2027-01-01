/* Voo (teste) — AW139 Companion. Página oculta: sem link na Home.
 * Rota digitada como no FMS → pernas → vento e temperatura previstos por nível (Open-Meteo)
 * → consumo pelas cartas Cruise AEO do RFM (motor do fluxo Combustível) → melhor nível na ida e na volta
 * → combustível mínimo (táxi, contingência, alternativa, reserva) → plano de voo de cada trecho.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const F = window.AW139Fuel;
  const R = window.AW139Route;
  const P = window.AW139Fpl;
  const H = window.AW139H004;
  const X = window.AW139H004Pdf;
  const E = F.create(window.AW139_CRUISE);
  const nav = R.createNav(window.AW139_NAV);
  const KG_TO_LB = F.KG_TO_LB;
  const STORE = 'aw139_rota_v1';
  const FUEL_STORE = 'aw139_fuel_v1';
  const AC_STORE = 'aw139_fpl_v1'; // dados da aeronave e da tripulação: não saem do aparelho
  const WIND_STORE = 'aw139_rota_wind_v1';
  const WIND_FRESH_MS = 30 * 60e3; // mesma consulta em até 30 min: usa a resposta guardada
  const DECK_LB_MIN = 9; // OM-B I01 R00, 0.21 (p.43): consumo no solo (MPOG) em FLIGHT
  // RFM Seção 9, Tabela 9-1 — mesmos ids do fluxo Combustível
  const EQ_CF = { eq1: 0.3, eq2: 0.3, eq3: 0.3, eq4: 0.3, eq5: 0.2, eq6: 0.4, eq7: 0.4, eq8: 0.5 };
  const H_NUM = ['hKt', 'hLbh', 'hSolo', 'hVar', 'hAcion', 'hCirc', 'hPerm', 'hCorte', 'hAlt', 'hRes', 'hTank', 'hMais', 'hPbo', 'hPayOut', 'hPayBack', 'hWdir', 'hWspd'];
  const H_TXT = ['hLvOut', 'hLvBack'];
  const FIELDS = [...H_NUM, ...H_TXT, 'rtOut', 'rtBack', 'depDate', 'dep', 'deck', 'fuel', 'weight', 'weightBack', 'reserve', 'qnh',
    'taxi', 'addMin', 'contPct', 'altOut', 'altBack', 'pobOut', 'pobBack'];
  const SELECTS = ['unit', 'reserveMode', 'speed', 'levels'];
  const NUMERIC = [...H_NUM, 'dep', 'deck', 'fuel', 'weight', 'weightBack', 'reserve', 'qnh', 'taxi', 'addMin', 'contPct', 'pobOut', 'pobBack'];
  const AC_FIELDS = ['ident', 'reg', 'rules', 'ftype', 'equip', 'pbn', 'umMode', 'opr', 'rmk', 'item19'];
  const TABS = { niveis: 'Comparação por nível', pernas: 'Pernas no melhor nível', comb: 'Combustível mínimo', fpl: 'Plano de voo', h004: 'Planejamento H-004' };
  const state = { sheet: null, last: null, tab: 'niveis', busy: false };

  // ---------- entrada ----------
  function num(id) {
    const s = String($(id).value || '').replace(',', '.').trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  function unit() { return $('unit').value === 'kg' ? 'kg' : 'lb'; }
  function toKg(v) { return v == null ? null : (unit() === 'lb' ? v / KG_TO_LB : v); }
  function sanitize(el) {
    const max = Number(el.getAttribute('maxlength')) || 6;
    el.value = String(el.value || '').replace(/[^0-9]/g, '').slice(0, max);
  }

  // ---------- formatação ----------
  const r0 = (v) => Math.round(v);
  const pad = (v, n) => String(v).padStart(n, '0');
  function conv(kg) { return unit() === 'lb' ? kg * KG_TO_LB : kg; }
  function qty(kg, withOther) {
    if (kg == null) return '—';
    const main = `${r0(conv(kg))} ${unit()}`;
    if (!withOther) return main;
    return main + (unit() === 'lb' ? ` (${r0(kg)} kg)` : ` (${r0(kg * KG_TO_LB)} lb)`);
  }
  function rate(kgph) { return `${r0(conv(kgph))}&nbsp;${unit()}/h`; }
  function hm(h) {
    if (!(h > 0)) return '0h00';
    const m = Math.round(h * 60);
    return `${Math.floor(m / 60)}h${pad(m % 60, 2)}`;
  }
  function fmtZ(ms) {
    const d = new Date(ms);
    return `${pad(d.getUTCDate(), 2)}/${pad(d.getUTCMonth() + 1, 2)} ${pad(d.getUTCHours(), 2)}${pad(d.getUTCMinutes(), 2)}Z`;
  }
  function hhmmZ(ms) { const d = new Date(ms); return `${pad(d.getUTCHours(), 2)}${pad(d.getUTCMinutes(), 2)}Z`; }
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
  function hwTxt(hw) {
    if (Math.abs(hw) < 0.5) return 'sem componente de proa';
    return `${hw > 0 ? 'proa' : 'cauda'} ${r0(Math.abs(hw))} kt`;
  }
  function windStr(w) {
    if (!w || w.spd < 0.5) return 'calmo';
    const d = r0(w.dir) % 360;
    return `${pad(d === 0 ? 360 : d, 3)}/${r0(w.spd)}`;
  }
  const sumDist = (legs) => legs.reduce((a, l) => a + l.dist, 0);

  // ---------- configuração do fluxo Combustível ----------
  function fuelStore() {
    try { return JSON.parse(localStorage.getItem(FUEL_STORE) || 'null'); } catch (_) { return null; }
  }
  function fuelConfig() {
    const d = fuelStore();
    const ibf = !!(d && d.ibf === '1');
    const cf = d && Array.isArray(d.eq) ? d.eq.reduce((s, id) => s + (EQ_CF[id] || 0), 0) : 0;
    return { ibf, cf };
  }
  function cfgTxt(c) {
    const parts = [];
    if (c.ibf) parts.push('IBF (+3,5 %)');
    if (c.cf) parts.push(`equipamento externo CF ${c.cf.toFixed(1).replace('.', ',')}`);
    return parts.length ? parts.join(', ') : 'entrada de ar padrão, sem equipamento externo';
  }

  // ---------- horário ----------
  // HHMM em UTC; vazio = agora. Sem data, hora que já passou há mais de 3 h vira amanhã.
  function depTime() {
    const day = $('depDate').value;
    const s = String($('dep').value || '').replace(/\D/g, '');
    const now = Date.now();
    if (!s) return day ? null : { t: Math.floor(now / 60e3) * 60e3, auto: true };
    if (s.length !== 4) return null;
    const hh = +s.slice(0, 2), mm = +s.slice(2);
    if (hh > 23 || mm > 59) return null;
    if (day) {
      const [y, m, dd] = day.split('-').map(Number);
      const td = Date.UTC(y, m - 1, dd, hh, mm);
      return td < now - 3 * 3600e3 ? null : { t: td, auto: false };
    }
    const d = new Date(now);
    let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm);
    if (t < now - 3 * 3600e3) t += 864e5;
    return { t, auto: false };
  }
  function updateDepInfo() {
    const d = depTime();
    const deck = num('deck');
    if (!d) { $('depInfo').innerHTML = '<span class="ri-err">Decolagem em HHMM (UTC), por exemplo 0930, numa data que não passou.</span>'; return; }
    let txt = `Decolagem ${d.auto ? 'agora, ' : ''}${fmtZ(d.t)}.`;
    if (deck || num('taxi')) txt += ` Táxi e tempo na UM com rotor girando: ${DECK_LB_MIN} lb/min em FLIGHT (OM-B 0.21).`;
    $('depInfo').textContent = txt;
  }

  // ---------- rota ----------
  function parseBoth() {
    const tOut = $('rtOut').value.trim(), tBack = $('rtBack').value.trim();
    const ida = tOut ? R.parseRoute(nav, tOut) : null;
    let volta = null, reversed = false;
    if (tBack) volta = R.parseRoute(nav, tBack);
    else if (ida && !ida.errors.length) { volta = R.reverseRoute(ida); reversed = true; }
    return { ida, volta, reversed };
  }
  function routeSummary(r, legs) {
    const a = r.pts[0].id, b = r.pts[r.pts.length - 1].id;
    return `${a} → ${b} · ${r0(sumDist(legs))} NM${r.airways.length ? ' · ' + r.airways.join(', ') : ''}`;
  }
  function reverseWarn(p) {
    return p.reversed && p.ida && p.ida.airways.length
      ? 'Aerovia da Bacia de Santos é de mão única: a volta pelo inverso da ida é só aproximação. Digite a volta.' : '';
  }
  function camposWarn(p) {
    const has = [p.ida, p.volta].some((r) => r && R.touchesCampos(r.pts));
    return has ? 'Bacia de Campos: a malha de quadrículas da AIC-N 23/26 (26/11/2026) não está completa nesta base. Confira rota e nível na publicação.' : '';
  }
  function updateRouteInfo() {
    const p = parseBoth();
    const lines = [];
    const line = (name, r) => {
      if (!r) return;
      if (r.errors.length) lines.push(`<span class="ri-err">${name}: ${esc(r.errors[0])}</span>`);
      else lines.push(`${name}: ${esc(routeSummary(r, R.buildLegs(r.pts)))}`);
    };
    line('Ida', p.ida);
    line(p.reversed ? 'Volta (inverso)' : 'Volta', p.volta);
    for (const w of [reverseWarn(p), camposWarn(p)]) if (w) lines.push(`<span class="ri-warn">${w}</span>`);
    $('routeInfo').innerHTML = lines.join('<br>');
    renderH004();
  }

  // ---------- vento ----------
  async function getWind(url) {
    let cache = null;
    try { cache = JSON.parse(localStorage.getItem(WIND_STORE) || 'null'); } catch (_) {}
    const same = cache && cache.url === url;
    if (same && Date.now() - cache.at < WIND_FRESH_MS) return { json: cache.json, at: cache.at, cached: true };
    let res, json;
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 15000);
      res = await fetch(url, { signal: ctl.signal });
      clearTimeout(to);
      json = await res.json().catch(() => null);
    } catch (e) {
      if (same) return { json: cache.json, at: cache.at, cached: true, offline: true };
      throw new Error(e && e.name === 'AbortError' ? 'O serviço de vento não respondeu em 15 s.' : 'Sem conexão com o serviço de vento.');
    }
    if (!res.ok) {
      if (same) return { json: cache.json, at: cache.at, cached: true, offline: true };
      throw new Error(res.status === 429 ? 'O serviço de vento recusou por excesso de consultas (429). Tente de novo em alguns minutos.'
        : `Serviço de vento: ${json && json.reason ? json.reason : 'erro ' + res.status}.`);
    }
    const at = Date.now();
    try { localStorage.setItem(WIND_STORE, JSON.stringify({ url, at, json })); } catch (_) {}
    return { json, at, cached: false };
  }

  // ---------- cálculo ----------
  function readInputs() {
    return {
      deckMin: num('deck') || 0,
      gwKg: toKg(num('weight')),
      gwBackKg: toKg(num('weightBack')),
      fuelKg: toKg(num('fuel')),
      reserveMode: $('reserveMode').value,
      reserveKg: toKg(num('reserve')),
      speed: $('speed').value,
      levels: $('levels').value,
      qnh: num('qnh'),
      taxiMin: num('taxi') || 0,
      addH: (num('addMin') || 0) / 60,
      contPct: num('contPct'),
    };
  }

  async function run() {
    if (state.busy) return;
    updateRouteInfo();
    updateDepInfo();
    const inp = readInputs();
    const p = parseBoth();
    const errs = [];
    if (!p.ida) errs.push('Digite a rota de ida.');
    else if (p.ida.errors.length) errs.push(...p.ida.errors.map((e) => 'Ida: ' + e));
    if (p.volta && p.volta.errors.length) errs.push(...p.volta.errors.map((e) => 'Volta: ' + e));
    const dep = depTime();
    if (!dep) errs.push('Decolagem em HHMM (UTC), numa data que não passou.');
    if (inp.gwKg == null) errs.push('Falta o peso na ida (em Peso e combustível).');
    if (inp.fuelKg == null) errs.push('Falta o combustível (em Peso e combustível).');
    if (inp.reserveMode === 'manual' && inp.reserveKg == null) errs.push('Falta a reserva.');
    const alt = {};
    for (const [k, id, name] of [['out', 'altOut', 'ida'], ['back', 'altBack', 'volta']]) {
      const tok = $(id).value.trim();
      alt[k] = tok ? nav.lookup(tok) : null;
      if (tok && !alt[k]) errs.push(`Alternativa da ${name}: ${tok.toUpperCase()} não está na base. Use a coordenada, como 2255S04204W.`);
    }
    if (errs.length) {
      if (inp.gwKg == null || inp.fuelKg == null) $('acBox').open = true;
      showError(errs);
      return;
    }
    const legsI = R.buildLegs(p.ida.pts), legsV = R.buildLegs(p.volta.pts);
    if (!legsI.length || !legsV.length) { showError(['Rota sem distância entre os pontos.']); return; }

    // pontos de vento: amostras das duas rotas, agrupadas a cada 0,1°
    const pts = [], key = {};
    const idxOf = (legs) => legs.map((l) => l.samples.map((s) => {
      const k = `${s.lat.toFixed(1)},${s.lon.toFixed(1)}`;
      if (!(k in key)) { key[k] = pts.length; pts.push({ lat: +s.lat.toFixed(1), lon: +s.lon.toFixed(1) }); }
      return key[k];
    }));
    const idxI = idxOf(legsI), idxV = idxOf(legsV);
    // alternativa: direto do destino de cada trecho
    const lastOf = (r) => r.pts[r.pts.length - 1];
    const legsAI = alt.out ? R.buildLegs([lastOf(p.ida), alt.out]) : [];
    const legsAV = alt.back ? R.buildLegs([lastOf(p.volta), alt.back]) : [];
    const idxAI = idxOf(legsAI), idxAV = idxOf(legsAV);
    const nmI = sumDist(legsI), nmV = sumDist(legsV);
    const spanH = (nmI + nmV) / 70 + inp.deckMin / 60 + 1; // folga para vento de proa forte
    const url = R.windUrl(pts, dep.t, dep.t + spanH * 3600e3);
    save();

    setBusy(true);
    let wind, fields;
    try {
      wind = await getWind(url);
      fields = R.parseWind(wind.json, pts.length);
    } catch (e) {
      setBusy(false);
      showError([e.message || String(e)]);
      return;
    }
    setBusy(false);

    const cfg = fuelConfig();
    const santos = p.ida.santos || p.volta.santos;
    const mode = inp.levels === 'auto' ? (santos ? 'circea' : 'livre') : inp.levels;
    const lvI = R.levelsFor(mode, 'ida', nav, inp.qnh), lvV = R.levelsFor(mode, 'volta', nav, inp.qnh);
    const base = { cf: cfg.cf, ibf: cfg.ibf, speed: inp.speed };
    const pI = R.planDirection(E, legsI, fields, idxI, lvI, { ...base, gwKg: inp.gwKg, t0: dep.t });
    const tV = dep.t + ((pI.best ? pI.best.time : nmI / 140) + inp.addH) * 3600e3 + inp.deckMin * 60e3;
    const gwV = inp.gwBackKg != null ? inp.gwBackKg : inp.gwKg;
    const pV = R.planDirection(E, legsV, fields, idxV, lvV, { ...base, gwKg: gwV, t0: tV });

    // reserva: 30 min a 150 KTAS no nível da volta (mesma regra do fluxo Combustível)
    let reserveKg = 0, reserveTxt = 'sem reserva';
    if (inp.reserveMode === 'r30') {
      const ref = pV.best || pI.best;
      const last = ref && ref.legs[ref.legs.length - 1];
      const r = last ? E.solve({ pa: ref.lv.pa, oat: last.oat, gwKg: gwV, hw: 0, xw: 0, cf: cfg.cf, ibf: cfg.ibf, tas: 150 }) : null;
      const q = r && !r.err ? [r.fix, r.rec, r.rng].find((x) => x && !x.out) : null;
      if (q) { reserveKg = q.ff * 0.5; reserveTxt = `30 min a ${r0(q.tas)} KTAS no ${ref.lv.label}`; } else reserveTxt = 'reserva não calculada';
    } else if (inp.reserveMode === 'manual') {
      reserveKg = inp.reserveKg;
      reserveTxt = 'valor informado';
    }
    const deckKg = (inp.deckMin * DECK_LB_MIN) / KG_TO_LB;
    const taxiKg = (inp.taxiMin * DECK_LB_MIN) / KG_TO_LB;
    // alternativa no mesmo nível do trecho, com o vento da chegada
    const altPlan = (legs, idx, plan, gwKg, t) => (legs.length && plan.best
      ? R.planDirection(E, legs, fields, idx, [plan.best.lv], { ...base, gwKg, t0: t }).best : null);
    const aI = altPlan(legsAI, idxAI, pI, gwV, tV);
    const aV = altPlan(legsAV, idxAV, pV, gwV, tV + ((pV.best ? pV.best.time : 0) + inp.addH) * 3600e3);
    let fp = null;
    if (pI.best && pV.best) {
      const add = (row) => (inp.addH * row.fuel) / row.time;
      fp = R.fuelPlan({
        taxiKg, deckKg, reserveKg, contPct: inp.contPct, onBoardKg: inp.fuelKg,
        idaKg: pI.best.fuel + add(pI.best), voltaKg: pV.best.fuel + add(pV.best),
        altKg: aV ? aV.fuel : null, altIdaKg: aI ? aI.fuel : null,
      });
    }
    // alternativa pedida, mas sem solução nas cartas: não pode sumir da conta
    const altErr = [[legsAI, aI, 'ida'], [legsAV, aV, 'volta']].filter(([l, a]) => l.length && !a).map((x) => x[2]);
    state.last = { inp, p, alt, aI, aV, altErr, legsI, legsV, dep, tV, gwV, wind, cfg, mode, pI, pV, reserveKg, reserveTxt, deckKg, taxiKg, fp, nPts: pts.length };
    render();
  }

  // ---------- resultado ----------
  function meanWind(row) {
    let u = 0, v = 0, d = 0;
    for (const l of row.legs) {
      const a = (l.wind.dir * Math.PI) / 180;
      u += -l.wind.spd * Math.sin(a) * l.leg.dist;
      v += -l.wind.spd * Math.cos(a) * l.leg.dist;
      d += l.leg.dist;
    }
    return R.windToDirSpd(u / d, v / d);
  }
  function oatAvg(row) { return row.legs.reduce((a, l) => a + l.oat * l.leg.dist, 0) / row.dist; }
  function speedTxt(row, mode) {
    const ias = row.legs.map((l) => l.p.ias).filter((x) => x != null).map(r0);
    const tag = row.legs.find((l) => l.p.tag) ? row.legs.find((l) => l.p.tag).p.tag : null;
    let txt;
    if (!ias.length) txt = mode === 'tas150' ? '150 KTAS' : `${r0(row.legs[0].p.tas)} KTAS`;
    else {
      const lo = Math.min(...ias), hi = Math.max(...ias);
      txt = lo === hi ? `${lo} KIAS` : `${lo}–${hi} KIAS`;
      if (mode === 'tas150') txt = `150 KTAS (${txt})`;
    }
    return txt + (tag ? ` <span class="flag">Limitado pela ${tag}</span>` : '');
  }

  function card(k, title, r, plan, mode) {
    const last = r.pts[r.pts.length - 1].id;
    $('lbl' + k).textContent = `${title} · ${r.pts[0].id} → ${last}`;
    const row = plan.best;
    const box = $('box' + k);
    if (!row) {
      box.classList.add('muted');
      $('val' + k).textContent = '—';
      $('main' + k).textContent = 'Sem solução nas cartas';
      const err = plan.rows.find((x) => x.err);
      $('sub' + k).textContent = err ? err.err : '';
      return;
    }
    box.classList.remove('muted');
    $('val' + k).textContent = row.lv.label;
    $('main' + k).textContent = `${qty(row.fuel)} · ${hm(row.time)}`;
    const gs = row.dist / row.time;
    const near = plan.near.length ? `<span class="near">Até +1 %: ${plan.near.join(', ')}</span>` : '';
    $('sub' + k).innerHTML = `GS&nbsp;${r0(gs)} · ${hwTxt(row.hwAvg)} (média)<br>${speedTxt(row, mode)} · ${rate(row.fuel / row.time)}${near}`;
  }

  function render() {
    const s = state.last;
    if (!s) return;
    const { p, pI, pV } = s;
    $('resultCard').classList.remove('pending');
    card('Ida', 'Ida', p.ida, pI, s.inp.speed);
    card('Volta', p.reversed ? 'Volta (inverso)' : 'Volta', p.volta, pV, s.inp.speed);

    const chip = $('statusChip');
    const band = $('totBand');
    const warnHtml = [reverseWarn(p), camposWarn(p), missingFuelTxt(s)].filter(Boolean).map((w) => `<span class="warn-line">${w}</span>`).join('') +
      (s.wind.offline ? `<span class="warn-line">Sem conexão: vento guardado de ${fmtZ(s.wind.at)}.</span>` : '');
    if (!pI.best || !pV.best) {
      chip.textContent = 'Verifique';
      chip.className = 'status-chip bad';
      band.className = 'result-band bad';
      band.innerHTML = `<span class="err-line">Sem solução nas cartas em ${!pI.best ? 'nenhum nível da ida' : 'nenhum nível da volta'}.</span>${warnHtml}`;
    } else {
      const f = s.fp;
      const good = f.left >= 0 && !s.altErr.length;
      chip.textContent = f.left < 0 ? 'Abaixo do mínimo' : good ? 'Calculado' : 'Verifique';
      chip.className = 'status-chip ' + (good ? 'ok' : 'bad');
      band.className = 'result-band' + (good ? '' : ' bad');
      band.innerHTML = `<strong>Mínimo para o voo:</strong> ${qty(f.need, true)} · ${hm(pI.best.time + pV.best.time + 2 * s.inp.addH)} de voo.<br>` +
        (f.left >= 0 ? `Sobra <b>${qty(f.left)}</b>` : `Faltam <b>${qty(-f.left)}</b>`) +
        ` com ${qty(s.inp.fuelKg)} a bordo. Reserva: ${qty(s.reserveKg)}, ${s.reserveTxt}.` + warnHtml;
    }

    const src = s.wind.cached ? `guardado de ${fmtZ(s.wind.at)}` : `obtido às ${hhmmZ(s.wind.at)}`;
    const lvTxt = s.mode === 'circea' ? 'níveis da CIRCEA 100-109 (2.4.3)' : `altitudes com QNH ${s.inp.qnh != null ? r0(s.inp.qnh) : 1013} hPa`;
    const wTxt = s.inp.gwBackKg != null ? `${qty(s.inp.gwKg)} na ida e ${qty(s.gwV)} na volta` : `${qty(s.inp.gwKg)} nas duas pernas`;
    $('resFoot').innerHTML =
      `Volta calculada a partir de ${hhmmZ(s.tV)}. Vento e temperatura: previsão de modelo (Open-Meteo), ${src}, ${s.nPts} pontos da rota. <b>Não é produto oficial</b>: confira o vento em altitude na REDEMET.<br>` +
      `Consumo: RFM Seção 9, cartas Cruise AEO, com o vento e a OAT de cada perna; ${wTxt}; ${cfgTxt(s.cfg)}; ${lvTxt}. ` +
      'O detalhe do mínimo está na aba Combustível.';
    renderLevels();
    renderLegs();
    renderFuel();
    renderFpl();
  }

  function missingFuelTxt(s) {
    const no = [];
    if (!s.inp.taxiMin) no.push('táxi');
    if (!s.inp.addH) no.push('subida e descida');
    if (s.inp.contPct == null) no.push('contingência');
    if (!s.alt.back) no.push('alternativa da volta');
    const err = s.altErr.length ? `Alternativa da ${s.altErr.join(' e da ')} sem solução nas cartas: não está no mínimo. ` : '';
    return err + (no.length ? `Fora do mínimo, por não estar preenchido: ${no.join(', ')} (OM-A 11.1.7).` : '');
  }

  // ---------- combustível mínimo ----------
  function renderFuel() {
    const s = state.last, f = s.fp;
    if (!f) { $('fuelOut').innerHTML = '<p class="err-line">Sem solução nas cartas: não dá para somar o mínimo.</p>'; return; }
    const { inp, pI, pV } = s;
    const addTxt = inp.addH ? ` + ${r0(inp.addH * 60)} min` : '';
    const no = '<span class="na">não informado</span>';
    const row = (name, det, kg, cls) => `<tr${cls ? ` class="${cls}"` : ''}><td>${name}</td><td class="det">${det}</td><td>${kg == null ? '—' : r0(conv(kg))}</td></tr>`;
    const altTxt = (a, pt) => (a ? `${esc(pt.id)}, ${r0(a.dist)} NM no ${a.lv.label}` : 'sem solução nas cartas');
    let h = `<div class="table-wrap"><table class="fuel-table min-table"><thead><tr><th>Parcela</th><th class="det">Base</th><th>${unit()}</th></tr></thead><tbody>`;
    h += row('Táxi', inp.taxiMin ? `${r0(inp.taxiMin)} min a ${DECK_LB_MIN} lb/min` : no, inp.taxiMin ? s.taxiKg : null);
    h += row('Ida', `${hm(pI.best.time)}${addTxt} no ${pI.best.lv.label}`, pI.best.fuel * (1 + inp.addH / pI.best.time));
    if (inp.deckMin) h += row('Na UM', `${r0(inp.deckMin)} min a ${DECK_LB_MIN} lb/min`, s.deckKg);
    h += row('Volta', `${hm(pV.best.time)}${addTxt} no ${pV.best.lv.label}`, pV.best.fuel * (1 + inp.addH / pV.best.time));
    h += row('Contingência', inp.contPct != null ? `${r0(inp.contPct)} % da ida e da volta` : no, inp.contPct != null ? f.cont : null);
    h += row('Alternativa da volta', s.alt.back ? altTxt(s.aV, s.alt.back) : no, s.aV ? s.aV.fuel : null);
    h += row('Reserva final', s.reserveTxt, s.reserveKg);
    h += row('Mínimo ida e volta', '', f.min, 'sum');
    if (f.minIda != null) h += row('Mínimo até a alternativa da ida', altTxt(s.aI, s.alt.out), f.minIda, f.minIda > f.min ? 'sum' : '');
    h += row('A bordo', '', inp.fuelKg);
    h += row(f.left >= 0 ? 'Sobra' : 'Falta', '', Math.abs(f.left), f.left >= 0 ? 'sum extra' : 'sum short');
    h += '</tbody></table></div>';
    $('fuelOut').innerHTML = h + '<p class="source-line">Voo sem reabastecer na UM. Táxi e tempo na UM: rotor girando em FLIGHT (OM-B 0.21). Minutos por perna com o consumo médio do cruzeiro. Alternativa: direto do destino, no nível do trecho e com o vento previsto. A regra de combustível que vale é a do seu OM-A.</p>';
  }

  // ---------- plano de voo ----------
  function acData() {
    const d = {};
    for (const id of AC_FIELDS) d[id] = $(id).value;
    return { ...d, type: d.ftype };
  }
  function buildFpls() {
    const s = state.last;
    if (!s || !s.pI.best || !s.pV.best) return [];
    const ac = acData();
    const mk = (title, r, row, altn, eobt, fuelKg, pob) => ({
      title,
      ...P.build({
        ac, pts: r.pts, lv: row.lv, tas: row.legs.reduce((a, l) => a + l.p.tas * l.hrs, 0) / row.time,
        eobt, eetH: row.time + s.inp.addH, altn, endH: fuelKg / (row.fuel / row.time), pob,
      }),
    });
    const ida = s.pI.best, volta = s.pV.best;
    const f1 = s.inp.fuelKg - s.taxiKg;
    const f2 = f1 - ida.fuel * (1 + s.inp.addH / ida.time) - s.deckKg;
    return [
      mk('Ida', s.p.ida, ida, s.alt.out, s.dep.auto ? null : s.dep.t - s.inp.taxiMin * 60e3, f1, num('pobOut')),
      mk(s.p.reversed ? 'Volta (inverso)' : 'Volta', s.p.volta, volta, s.alt.back, s.dep.auto ? null : s.tV, f2, num('pobBack')),
    ];
  }
  function renderFpl() {
    const s = state.last;
    if (!s) return;
    const fpls = buildFpls();
    if (!fpls.length) { $('fplOut').innerHTML = '<p class="err-line">Sem solução nas cartas: não dá para montar o plano de voo.</p>'; return; }
    const low = s.fp && s.fp.left < 0 ? `Combustível abaixo do mínimo: faltam ${qty(-s.fp.left)}. Veja a aba Combustível.` : '';
    const warns = [low, reverseWarn(s.p), camposWarn(s.p)].filter(Boolean).map((w) => `<p class="fpl-warn">${w}</p>`).join('');
    $('fplOut').innerHTML = warns + fplHtml(fpls, 'vento') +
      '<p class="source-line">O app não envia o plano: confira cada item e envie pelo FPL BR ou pelo SIGMA. EOBT = decolagem menos o táxi. EET e autonomia vêm da previsão de vento e do consumo de cruzeiro. Velocidade é a TAS média do trecho. Pontos e aerovias: Carta Especial da Bacia de Santos de 28 NOV 24; confira a edição em vigor no AISWEB.</p>';
  }
  function fplHtml(fpls, src) {
    return fpls.map((f, i) => `<div class="dir-wrap ${i ? 'volta' : 'ida'}"><div class="dir-head ${i ? 'volta' : 'ida'}">${esc(f.title)}</div>` +
      (f.missing.length ? `<p class="fpl-warn">Falta: ${f.missing.map(esc).join('; ')}.</p>` : '') +
      '<dl class="fpl-list">' + f.items.map(([n, name, v]) => `<div><dt><b>${n}</b> ${esc(name)}</dt><dd>${esc(v) || '—'}</dd></div>`).join('') + '</dl>' +
      `<button class="ghost-btn fpl-copy" type="button" data-src="${src}" data-i="${i}"${f.text ? '' : ' disabled'}>${f.text ? 'Copiar plano' : 'Complete os dados para copiar'}</button></div>`).join('');
  }
  async function copyFpl(btn) {
    const f = (btn.dataset.src === 'h004' ? state.h004 || [] : buildFpls())[+btn.dataset.i];
    if (!f || !f.text) return;
    const txt = `${f.text}\nITEM 19: ${f.supplementary}`;
    let done = false;
    try { await navigator.clipboard.writeText(txt); done = true; } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      try { done = document.execCommand('copy'); } catch (_e) {}
      ta.remove();
    }
    btn.textContent = done ? 'Copiado' : 'Não deu para copiar';
    setTimeout(() => { btn.textContent = 'Copiar plano'; }, 2000);
  }

  // ---------- folha H-004 em PDF ----------
  // A folha vale enquanto a rota for a dela; mudou a rota, o cálculo volta aos campos.
  const sheetOn = () => !!state.sheet && $('rtOut').value.trim() === state.sheet.rt[0] && $('rtBack').value.trim() === state.sheet.rt[1];
  function sheetAddPts(s) {
    const warns = [];
    const land = new Set(s.sectors.flatMap((q) => [q.names[0], q.names[q.names.length - 1]]));
    for (const [n, p] of Object.entries(s.pts)) {
      const r = nav.add({ ...p, land: land.has(n) });
      if (r.moved > 0.5) warns.push(`${n}: a coordenada da folha está a ${r.moved.toFixed(1).replace('.', ',')} NM da base do app. Vale a da folha.`);
    }
    return warns;
  }
  const sheetPts = (s) => s.sectors.map((q) => q.names.map((n) => ({ ...nav.lookup(s.pts[n].id) })));
  async function loadSheet(file) {
    const info = $('sheetInfo');
    $('sheetBtn').textContent = 'Lendo…';
    try {
      const s = await X.read(await file.arrayBuffer());
      applySheet(s);
    } catch (e) {
      info.innerHTML = `<span class="ri-err">${esc(e.message || e)} Nada foi alterado.</span>`;
    }
    $('sheetBtn').textContent = state.sheet ? 'Carregar outro PDF' : 'Carregar PDF';
  }
  function applySheet(s) {
    const set = (id, v) => { $(id).value = v == null ? '' : String(v); };
    const warns = s.warns.concat(sheetAddPts(s));
    const dirs = sheetPts(s).map((q) => R.buildLegs(q));
    if (dirs.some((d, i) => d.length !== s.sectors[i].names.length - 1)) throw new Error('A folha tem perna sem distância.');
    const varW = X.variation(s, dirs.flat());
    if (varW != null) s.opt.varW = varW;
    s.diff = X.check(s, H.compute(dirs, { ...s.opt, pay: s.sectors.map((q) => q.pay) }));
    const ids = s.sectors.map((q) => q.names.map((n) => s.pts[n].id));
    // mais de dois trechos: a aba de vento recebe o resto do voo como volta; a H-004 usa todos os trechos
    s.rt = [ids[0].join(' '), ids.length > 1 ? [ids[1][0], ...ids.slice(1).flatMap((q) => q.slice(1))].join(' ') : ''];
    // voo novo: nada do anterior fica
    for (const id of FIELDS) set(id, '');
    set('rtOut', s.rt[0]);
    set('rtBack', s.rt[1]);
    const d = new Date(s.etd);
    set('depDate', d.toISOString().slice(0, 10));
    set('dep', pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2));
    const o = s.opt;
    for (const [id, k] of [['hKt', 'kt'], ['hLbh', 'lbh'], ['hSolo', 'lbhSolo'], ['hVar', 'varW'], ['hAcion', 'acion'], ['hCirc', 'circ'], ['hPerm', 'perm'],
      ['hCorte', 'corte'], ['hAlt', 'altern'], ['hRes', 'reserva'], ['hTank', 'tank'], ['hPbo', 'pbo']]) set(id, o[k]);
    const last = s.sectors.length > 1 ? s.sectors[1] : null;
    set('hPayOut', s.sectors[0].pay);
    set('hPayBack', last ? last.pay : '');
    if (s.crew.length) {
      set('pobOut', s.crew.length + s.sectors[0].pax);
      set('pobBack', last ? s.crew.length + last.pax : '');
    }
    const old = $('ident').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.prefixo) {
      if (old && old !== s.prefixo && $('equip').value.trim()) warns.push(`Equipamento e PBN são os que estavam para ${old}: confira para ${s.prefixo}.`);
      set('ident', s.prefixo);
      set('reg', '');
    }
    if (s.bristow && !$('opr').value.trim()) set('opr', 'BRISTOW');
    const pic = s.crew.find((c) => c.role === '1P');
    if (pic) set('item19', `${$('item19').value.replace(/(^|\s)C\/.*$/i, '').trim()} C/${pic.nome} ${pic.anac}`.trim());
    s.warns = warns;
    state.sheet = s;
    state.last = null;
    resetResult('Aguardando', 'warn');
    save();
    saveAc();
    syncUi();
    updateRouteInfo();
    showTab('h004');
  }
  function renderSheetInfo() {
    const s = state.sheet;
    $('sheetBtn').textContent = s ? 'Carregar outro PDF' : 'Carregar PDF';
    if (!s) { $('sheetInfo').textContent = 'Preenche os campos com a folha do voo. O arquivo não sai do aparelho.'; return; }
    const l = new Date(s.etd - 3 * 3600e3);
    const lines = [`Voo ${esc(s.voo || '—')} · ${esc(s.prefixo)} · ${pad(l.getUTCDate(), 2)}/${pad(l.getUTCMonth() + 1, 2)} às ${pad(l.getUTCHours(), 2)}:${pad(l.getUTCMinutes(), 2)} local`];
    if (!sheetOn()) lines.push('<span class="ri-warn">A rota foi alterada: o cálculo não usa mais os trechos da folha.</span>');
    else if (s.diff.length) lines.push(`<span class="ri-err">O cálculo do app não bate com a folha em ${s.diff.length} ${s.diff.length > 1 ? 'itens' : 'item'}. Veja a aba H-004.</span>`);
    else lines.push('<span class="ri-ok">Lida: o cálculo do app bate com a folha.</span>');
    if (s.etd < Date.now() - 3 * 3600e3) lines.push('<span class="ri-err">O ETD desta folha já passou: o plano de voo fica bloqueado.</span>');
    $('sheetInfo').innerHTML = lines.join('<br>');
  }

  // ---------- H-004 ----------
  const hms = (m) => { const t = Math.round(m * 60); return `${Math.floor(t / 3600)}:${pad(Math.floor(t / 60) % 60, 2)}:${pad(t % 60, 2)}`; };
  const hmF = (m) => `${Math.floor(m / 60)}:${pad(Math.floor(m % 60 + 1e-6), 2)}`;
  function renderH004() {
    state.h004 = [];
    const out = $('hOut');
    const p = parseBoth();
    renderSheetInfo();
    const sh = sheetOn() ? state.sheet : null;
    if (!sh && (!p.ida || p.ida.errors.length || !p.volta || p.volta.errors.length)) { out.innerHTML = '<p class="source-line">Carregue a folha H-004 ou digite a rota de ida e volta.</p>'; return; }
    const secPts = sh ? sheetPts(sh) : [p.ida.pts, p.volta.pts];
    const dirs = secPts.map((q) => R.buildLegs(q));
    const many = dirs.length > 2;
    const secName = (i) => (many ? `trecho ${i + 1}` : i ? 'volta' : 'ida');
    const opt = {};
    if (sh) for (const k of ['max', 'tankMax']) if (sh.opt[k] != null) opt[k] = sh.opt[k];
    for (const [id, k] of [['hKt', 'kt'], ['hLbh', 'lbh'], ['hSolo', 'lbhSolo'], ['hVar', 'varW'], ['hAcion', 'acion'], ['hCirc', 'circ'],
      ['hPerm', 'perm'], ['hCorte', 'corte'], ['hAlt', 'altern'], ['hRes', 'reserva'], ['hTank', 'tank'], ['hMais', 'mais'], ['hPbo', 'pbo'], ['hWdir', 'wdir'], ['hWspd', 'wspd']]) {
      const v = num(id);
      if (v != null) opt[k] = v;
    }
    // os campos valem para os dois primeiros trechos; os demais vêm da folha
    opt.pay = dirs.map((_, i) => (i < 2 ? num(i ? 'hPayBack' : 'hPayOut') || 0 : sh.sectors[i].pay));
    let c;
    try {
      if (dirs.some((d) => !d.length)) throw new Error('Rota sem distância entre os pontos.');
      if (opt.wspd && opt.wdir == null) throw new Error('Falta a direção do vento.');
      if (opt.kt === 0 || opt.lbh === 0) throw new Error('Velocidade e consumo precisam ser maiores que zero.');
      c = H.compute(dirs, opt);
    } catch (e) { out.innerHTML = `<p class="err-line">${esc(e.message)}</p>`; return; }
    const lb = (v) => r0(v).toLocaleString('pt-BR');
    const warns = sh ? sh.diff.map((d) => `Não bate com a folha. ${d}.`).concat(sh.warns) : [];
    // até 5 lb: arredondamento da folha
    if (c.extra < -5) warns.push(`Abastecimento abaixo do mínimo: faltam ${lb(-c.extra)} lb.`);
    else if (c.extra < 20) warns.push('Abastecido no mínimo exato: sem margem para vento, desvio ou espera.');
    if (c.tank > c.o.tankMax) warns.push(`Abastecimento acima do máximo da folha, ${lb(c.o.tankMax)} lb.`);
    if (!opt.wspd) warns.push('Sem vento: tempos e consumo supõem GS igual à velocidade.');
    if (!c.o.altern) warns.push('Sem combustível de alternativa.');
    c.dirs.forEach((d, i) => { if (d.disp != null && d.disp < 0) warns.push(`Peso de decolagem (${secName(i)}) acima de ${lb(c.o.max)} lb.`); });
    const cw = camposWarn(p);
    if (cw) warns.push(cw);
    let h = warns.map((w) => `<p class="fpl-warn">${esc(w)}</p>`).join('');
    h += '<div class="table-wrap"><table class="fuel-table h-table"><thead><tr><th>Perna</th><th>Proa M</th><th>NM</th><th>GS</th><th>Tempo</th><th>Correç.</th><th>T. acum.</th><th>Cons. lb</th><th>Resta lb</th></tr></thead><tbody>';
    const nm = (q) => esc(q.k === 'um' && q.nome ? q.nome : q.id);
    for (const r of c.rows) {
      h += `<tr${r.land ? ' class="land"' : ''}><td>${nm(r.from)}–${nm(r.to)}</td><td>${pad(r0(r.proa) % 360 || 360, 3)}</td><td>${r.dist.toFixed(1).replace('.', ',')}</td><td>${r0(r.gs)}</td>` +
        `<td>${hms(r.fly)}</td><td>${hms(r.corr)}</td><td>${hms(r.tAcum)}</td><td>${lb(r.lb)}</td><td>${lb(r.rem)}</td></tr>`;
    }
    h += '</tbody></table></div><dl class="fpl-list h-sum">';
    const it = (a, b) => { h += `<div><dt>${a}</dt><dd>${b}</dd></div>`; };
    it('Combustível mínimo', `${lb(c.minFuel)} lb`);
    if (c.mais) it('Planejado + a mais', `${lb(c.planned)} + ${lb(c.mais)} lb`);
    it('Abastecido', `${lb(c.tank)} lb${c.extra >= 0.5 ? ` · ${lb(c.extra)} lb acima do mínimo` : ''}`);
    it('Tempo total', hmF(c.tVoo));
    it('Autonomia', hmF(c.autonomia));
    c.dirs.forEach((d, i) => { if (d.pdec != null) it(`Decolagem / pouso, ${secName(i)}`, `${lb(d.pdec)} / ${lb(d.ppouso)} lb · disponível ${lb(d.disp)} lb`); });
    h += '</dl>';
    const dep = depTime();
    const ac = acData();
    const mk = (i, title, r, alt, lv, pob) => ({ title, ...P.build({
      ac, pts: r.pts, tas: c.o.kt, lv: { code: /^([FA]\d{3}|VFR)$/.test(lv) ? lv : '' },
      eobt: dep && !dep.auto ? dep.t + Math.round(c.dirs[i].saida) * 60e3 : null,
      eetH: c.dirs[i].eet / 60, altn: alt, endH: c.dirs[i].autonomia / 60, pob,
    }) });
    const altPt = (id) => { const t = $(id).value.trim(); return t ? nav.lookup(t) : null; };
    const lvl = (id) => $(id).value.trim().toUpperCase();
    state.h004 = secPts.map((pts, i) => mk(i, many ? `Plano de voo do trecho ${i + 1}: ${pts[0].id} a ${pts[pts.length - 1].id}` : `Plano de voo da ${secName(i)}`, { pts },
      altPt(i ? 'altBack' : 'altOut'), lvl(i ? 'hLvBack' : 'hLvOut'), i < 2 ? num(i ? 'pobBack' : 'pobOut') : sh.crew.length ? sh.crew.length + sh.sectors[i].pax : null));
    if (many) h += '<p class="fpl-warn">Mais de dois trechos: o nível e a alternativa da volta valem do trecho 2 em diante. Confira em cada plano.</p>';
    if (c.extra < -5) for (const f of state.h004) { f.text = null; f.missing.push('combustível mínimo'); }
    state.h004.forEach((f, i) => { const id = i ? 'altBack' : 'altOut'; if ($(id).value.trim() && !altPt(id)) { f.text = null; f.missing.push('alternativa que esteja na base'); } });
    h += fplHtml(state.h004, 'h004');
    out.innerHTML = h + '<p class="source-line">O app não envia o plano: confira cada item e envie pelo FPL BR ou pelo SIGMA. EOBT = ETD. EET: decolagem até a vertical do destino, sem a circulação. Autonomia: na ida desde o acionamento; na volta desde o pouso na UM. O padrão da folha é da empresa: a folha oficial continua valendo.</p>';
  }

  function lvTable(title, cls, r, legs, plan) {
    let h = `<div class="dir-wrap ${cls}"><div class="dir-head ${cls}">${title}<small>${esc(routeSummary(r, legs))}</small></div>`;
    h += `<div class="table-wrap"><table class="fuel-table"><thead><tr><th>Nível</th><th>Vento</th><th>Proa kt</th><th>OAT</th><th>GS</th><th>Tempo</th><th>${unit()}</th></tr></thead><tbody>`;
    for (const row of plan.rows) {
      if (!row.ok) { h += `<tr><td>${esc(row.lv.label)}</td><td class="na" colspan="6">${esc(row.err)}</td></tr>`; continue; }
      const best = row === plan.best;
      const tag = best ? '<span class="tag">MELHOR</span>' : plan.near.includes(row.lv.label) ? '<span class="near-tag">+1 %</span>' : '';
      h += `<tr${best ? ' class="best"' : ''}><td>${esc(row.lv.label)}${tag}</td><td>${windStr(meanWind(row))}</td><td>${r0(row.hwAvg)}</td>` +
        `<td>${r0(oatAvg(row))}°</td><td>${r0(row.dist / row.time)}</td><td>${hm(row.time)}</td><td${best ? ' class="best-r"' : ''}>${r0(conv(row.fuel))}</td></tr>`;
    }
    return h + '</tbody></table></div></div>';
  }

  function renderLevels() {
    const s = state.last;
    if (!s) return;
    $('lvOut').innerHTML = lvTable('Ida', 'ida', s.p.ida, s.legsI, s.pI) +
      lvTable(s.p.reversed ? 'Volta (inverso)' : 'Volta', 'volta', s.p.volta, s.legsV, s.pV) +
      '<p class="source-line">Vento: média da rota no nível (vetorial, ponderada pela distância). Proa negativa = cauda. Tempo e combustível em cruzeiro, sem subida e descida. +1 %: até 1 % a mais que o melhor.</p>';
  }

  function legTable(title, cls, plan) {
    const row = plan.best;
    if (!row) return `<div class="dir-wrap ${cls}"><div class="dir-head ${cls}">${title}</div><p class="err-line">Sem solução nas cartas.</p></div>`;
    let h = `<div class="dir-wrap ${cls}"><div class="dir-head ${cls}">${title} · ${esc(row.lv.label)}</div>`;
    h += `<div class="table-wrap"><table class="fuel-table"><thead><tr><th>Perna</th><th>NM</th><th>Rumo V</th><th>Vento</th><th>Proa</th><th>GS</th><th>Min</th><th>${unit()}</th></tr></thead><tbody>`;
    for (const l of row.legs) {
      h += `<tr><td>${esc(l.leg.from.id)}–${esc(l.leg.to.id)}</td><td>${l.leg.dist.toFixed(1).replace('.', ',')}</td><td>${pad(r0(l.leg.crs) % 360 || 360, 3)}°</td>` +
        `<td>${windStr(l.wind)}</td><td>${r0(l.hw)}</td><td>${r0(l.p.gs)}</td><td>${r0(l.hrs * 60)}</td><td>${r0(conv(l.fuel))}</td></tr>`;
    }
    h += `<tr class="sum"><td>Total</td><td>${r0(row.dist)}</td><td></td><td></td><td>${r0(row.hwAvg)}</td><td>${r0(row.dist / row.time)}</td><td>${r0(row.time * 60)}</td><td>${r0(conv(row.fuel))}</td></tr>`;
    return h + '</tbody></table></div></div>';
  }

  function renderLegs() {
    const s = state.last;
    if (!s) return;
    $('legOut').innerHTML = legTable('Ida', 'ida', s.pI) + legTable(s.p.reversed ? 'Volta (inverso)' : 'Volta', 'volta', s.pV) +
      '<p class="source-line">No melhor nível. Rumo verdadeiro no meio da perna; vento previsto no nível, médio nos pontos da perna. Proa negativa = cauda.</p>';
  }

  function resetResult(chipTxt, chipCls) {
    $('resultCard').classList.add('pending');
    $('statusChip').textContent = chipTxt;
    $('statusChip').className = 'status-chip ' + chipCls;
    for (const k of ['Ida', 'Volta']) {
      $('box' + k).classList.remove('muted');
      $('lbl' + k).textContent = k;
      $('val' + k).textContent = '—';
      $('main' + k).textContent = '';
      $('sub' + k).innerHTML = '';
    }
    $('totBand').className = 'result-band';
    $('totBand').textContent = '—';
    $('resFoot').innerHTML = '';
    $('lvOut').innerHTML = '<p class="source-line">Digite a rota e toque em Buscar vento e calcular.</p>';
    $('legOut').innerHTML = '<p class="source-line">As pernas aparecem depois do cálculo.</p>';
    $('fuelOut').innerHTML = '<p class="source-line">O combustível mínimo aparece depois do cálculo.</p>';
    $('fplOut').innerHTML = '<p class="source-line">O plano de voo aparece depois do cálculo.</p>';
  }

  function showError(errs) {
    state.last = null;
    resetResult('Verifique', 'bad');
    $('resultCard').classList.remove('pending');
    $('totBand').className = 'result-band bad';
    $('totBand').innerHTML = errs.map((e) => `<span class="err-line">${esc(e)}</span>`).join('<br>');
  }

  function setBusy(b) {
    state.busy = b;
    const btn = $('runBtn');
    btn.disabled = b;
    btn.textContent = b ? 'Buscando vento…' : 'Buscar vento e calcular';
    if (b) { $('statusChip').textContent = 'Buscando vento'; $('statusChip').className = 'status-chip warn'; }
  }

  // ---------- estado salvo ----------
  function save() {
    const d = {};
    for (const id of FIELDS) d[id] = $(id).value;
    for (const id of SELECTS) d[id] = $(id).value;
    d.sheet = state.sheet;
    try { localStorage.setItem(STORE, JSON.stringify(d)); } catch (_) {}
  }
  function saveAc() {
    try { localStorage.setItem(AC_STORE, JSON.stringify(acData())); } catch (_) {}
  }
  function restoreAc() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(AC_STORE) || 'null'); } catch (_) {}
    if (d) for (const id of AC_FIELDS) if (d[id] != null) $(id).value = d[id];
  }
  function restore() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (_) {}
    if (!d) {
      // primeira vez: peso, combustível e reserva do fluxo Combustível
      const f = fuelStore();
      if (f) d = { unit: f.unit, weight: f.weight, fuel: f.fuel, reserveMode: f.reserveMode, reserve: f.reserve, qnh: f.qnh };
    }
    if (!d) return;
    for (const id of SELECTS) if (d[id] != null && [...$(id).options].some((o) => o.value === d[id])) $(id).value = d[id];
    for (const id of FIELDS) if (d[id] != null) $(id).value = d[id];
    if (d.sheet) try { sheetAddPts(d.sheet); state.sheet = d.sheet; } catch (_) { state.sheet = null; }
    // data de um voo que já passou não volta; com folha carregada ela fica, para o plano não sair com a data de hoje
    if (!state.sheet && $('depDate').value && $('depDate').value < new Date().toISOString().slice(0, 10)) $('depDate').value = '';
  }
  function clearAll() {
    try { localStorage.removeItem(STORE); } catch (_) {}
    for (const id of FIELDS) $(id).value = '';
    $('reserveMode').value = 'r30';
    $('speed').value = 'rng';
    $('levels').value = 'auto';
    state.sheet = null;
    state.last = null;
    resetResult('Aguardando', 'warn');
    syncUi();
    updateRouteInfo();
  }

  // ---------- interface ----------
  function syncUi() {
    renderH004();
    const lvs = H_TXT.map((id) => $(id).value.trim().toUpperCase()).filter(Boolean).join(' / ');
    $('hBadge').textContent = ` · ${num('hKt') || H.DEF.kt} kt · ${num('hLbh') || H.DEF.lbh} lb/h${lvs ? ' · ' + lvs : ''}`;
    const u = unit();
    $('weightLabel').textContent = `Peso na ida (${u})`;
    $('weightBackLabel').textContent = `Peso na volta (${u})`;
    $('fuelLabel').textContent = `Combustível (${u})`;
    $('reserveLabel').textContent = `Reserva (${u})`;
    $('weight').placeholder = u === 'lb' ? '13500' : '6100';
    $('fuel').placeholder = u === 'lb' ? '2400' : '1090';
    $('reserve').placeholder = u === 'lb' ? '493' : '224';
    $('reserveField').hidden = $('reserveMode').value !== 'manual';
    $('qnhField').hidden = $('levels').value === 'circea';
    const w = num('weight'), f = num('fuel');
    $('acBadge').textContent = w == null && f == null ? ' · preencher' : ` · ${w != null ? w : '—'} · ${f != null ? f : '—'} ${u}`;
    const lv = { auto: 'automático', circea: 'CIRCEA', livre: '1000–8000 ft' }[$('levels').value];
    $('optBadge').textContent = ` · ${$('speed').value === 'tas150' ? '150 KTAS' : 'best range'} · ${lv}`;
    const cp = num('contPct');
    const mins = [cp != null ? `${cp} %` : null, $('altBack').value.trim() ? $('altBack').value.trim().toUpperCase().slice(0, 12) : null].filter(Boolean);
    $('minBadge').textContent = ` · ${mins.length ? mins.join(' · ') : 'preencher'}`;
    $('fplBadge').textContent = ` · ${$('ident').value.trim().toUpperCase() || 'preencher'}`;
    $('cfgInfo').textContent = `Configuração do fluxo Combustível: ${cfgTxt(fuelConfig())}.`;
    updateDepInfo();
  }

  function convertUnits(from, to) {
    if (from === to) return;
    const f = from === 'lb' ? 1 / KG_TO_LB : KG_TO_LB;
    for (const id of ['weight', 'weightBack', 'fuel', 'reserve']) {
      const v = num(id);
      if (v != null) $(id).value = String(r0(v * f));
    }
  }

  function showTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.viewer-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    for (const t of Object.keys(TABS)) $('tab-' + t).hidden = t !== tab;
    $('vizTitle').textContent = TABS[tab];
  }

  function init() {
    restore();
    restoreAc();
    let lastUnit = unit();
    $('unit').addEventListener('change', () => { convertUnits(lastUnit, unit()); lastUnit = unit(); syncUi(); if (state.last) render(); });
    for (const id of ['reserveMode', 'speed', 'levels']) $(id).addEventListener('change', syncUi);
    for (const id of NUMERIC) $(id).addEventListener('input', () => { sanitize($(id)); syncUi(); });
    $('depDate').addEventListener('change', syncUi);
    for (const id of ['altBack', 'altOut', ...H_TXT]) $(id).addEventListener('input', () => { syncUi(); save(); });
    for (const id of H_NUM) $(id).addEventListener('change', save);
    $('hOut').addEventListener('click', (ev) => { const b = ev.target.closest('.fpl-copy'); if (b) copyFpl(b); });
    // dados do FPL não mudam o cálculo: só refazem o texto
    for (const id of [...AC_FIELDS, 'pobOut', 'pobBack']) $(id).addEventListener('input', () => { saveAc(); save(); syncUi(); renderFpl(); });
    $('fplOut').addEventListener('click', (ev) => { const b = ev.target.closest('.fpl-copy'); if (b) copyFpl(b); });
    let rt = null;
    for (const id of ['rtOut', 'rtBack']) $(id).addEventListener('input', () => { clearTimeout(rt); rt = setTimeout(updateRouteInfo, 200); });
    $('sheetFile').addEventListener('change', (ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) loadSheet(f); });
    // deixa o leitor de PDF guardado para uso sem rede
    if (navigator.serviceWorker && navigator.serviceWorker.controller) setTimeout(() => ['pdf.min.mjs', 'pdf.worker.min.mjs'].forEach((f) => fetch('../vendor/pdfjs/' + f).catch(() => {})), 3000);
    const order = ['rtOut', 'rtBack', 'dep', 'taxi', 'deck'];
    order.forEach((id, i) => {
      $(id).addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        if (i < order.length - 1) $(order[i + 1]).focus(); else { $(id).blur(); run(); }
      });
    });
    $('runBtn').addEventListener('click', run);
    $('resetBtn').addEventListener('click', clearAll);
    document.querySelectorAll('.viewer-tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    syncUi();
    updateRouteInfo();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
