// Testes do plano de rota (lab): node tools/rota/test_rota.js
'use strict';
const path = require('path');
global.window = {};
require(path.join(__dirname, '../../combustivel/cruise-data.js'));
require(path.join(__dirname, '../../rota/nav-data.js'));
require(path.join(__dirname, '../../rota/nav-campos.js'));
const F = require(path.join(__dirname, '../../combustivel/engine.js'));
const R = require(path.join(__dirname, '../../rota/route.js'));
const P = require(path.join(__dirname, '../../rota/fpl.js'));
const H = require(path.join(__dirname, '../../rota/h004.js'));
const E = F.create(window.AW139_CRUISE);
const nav = R.createNav(window.AW139_NAV);

let fails = 0, passes = 0;
function ok(name, cond, extra) { if (cond) passes++; else { fails++; console.log('FALHA', name, extra === undefined ? '' : extra); } }
function near(name, got, want, tol) { ok(name, got != null && Math.abs(got - want) <= tol, `obtido ${got}, esperado ${want} ± ${tol}`); }

// 1. Base
ok('9PMO = P-68', nav.lookup('9PMO') && nav.lookup('P-68') && nav.lookup('p68').id === '9PMO');
ok('SBJR é base', nav.lookup('SBJR').k === 'base');
ok('DIBIL é ponto de Santos', nav.lookup('DIBIL').k === 'santos');
const c = R.parseLatLon('2501S04240W');
near('coordenada lat', c.lat, -(25 + 1 / 60), 1e-9);
near('coordenada lon', c.lon, -(42 + 40 / 60), 1e-9);
ok('coordenada inválida', R.parseLatLon('2561S04240W') === null);

// 2. Rota com aerovia
let r = R.parseRoute(nav, 'SBJR DIBIL KZ204 BS072 9PMO');
ok('rota sem erro', r.errors.length === 0, r.errors);
ok('aerovia expandida', r.pts.map((p) => p.id).join(' ') === 'SBJR DIBIL BS219 CS029 BS234 OBLOL BS066 BS067 BS068 BS069 BS071 BS072 9PMO', r.pts.map((p) => p.id).join(' '));
ok('Bacia de Santos detectada', r.santos);
r = R.parseRoute(nav, '9PMO BS072 KZ204 DIBIL SBJR');
ok('mão única recusada', r.errors.some((e) => /mão única/.test(e)), r.errors);
r = R.parseRoute(nav, 'BS064 KZ231 EGUDI SBJR');
ok('volta pela KZ231', r.errors.length === 0 && r.pts[r.pts.length - 2].id === 'EGUDI', r.errors);
r = R.parseRoute(nav, 'SBJR XPTO 9PMO');
ok('ponto desconhecido', r.errors.some((e) => /XPTO/.test(e)));

// 3. Geometria: SBJR → SBME
const jr = nav.lookup('SBJR'), me = nav.lookup('SBME');
near('distância SBJR-SBME', R.gcDist(jr, me), 96.7, 1.5);
near('rumo SBJR-SBME', R.gcCourse(jr, me), 66.5, 1.5);
near('FL045 em hPa', R.paToHpa(4500), 859, 1);
near('FL085 em hPa', R.paToHpa(8500), 738.6, 1);

// 4. Vento: campo sintético. Nível baixo: vento de 180°/40 kt; alto (850 hPa para cima): calmo.
function field(lowDir, lowSpd, highDir, highSpd, t0) {
  const times = [t0 - 3600e3, t0, t0 + 3600e3, t0 + 2 * 3600e3, t0 + 3 * 3600e3, t0 + 4 * 3600e3];
  const lv = {};
  for (const p of R.LEVELS) {
    const high = p <= 850;
    const d = (high ? highDir : lowDir) * Math.PI / 180, s = high ? highSpd : lowSpd;
    lv[p] = times.map(() => ({ u: -s * Math.sin(d), v: -s * Math.cos(d), t: 20 - (1000 - p) / 12 }));
  }
  return { times, lv };
}
const t0 = Date.UTC(2026, 10, 24, 12);
const f1 = field(180, 40, 0, 0, t0);
const w = R.windAt(f1, t0 + 1800e3, 925);
const ds = R.windToDirSpd(w.u, w.v);
near('vento a 925 hPa: velocidade', ds.spd, 40, 0.01);
near('vento a 925 hPa: direção', ds.dir, 180, 0.01);
const w2 = R.windAt(f1, t0, R.paToHpa(8500));
near('vento a FL085 (calmo)', Math.hypot(w2.u, w2.v), 0, 0.01);

// 5. Plano: rumo sul com vento de proa embaixo → ida melhor em nível alto; volta (rumo norte) melhor embaixo
const A = { id: 'A', lat: -23.0, lon: -42.0 }, B = { id: 'B', lat: -24.5, lon: -42.0 };
const legsIda = R.buildLegs([A, B]);
const legsVolta = R.buildLegs([B, A]);
near('perna A-B 90 NM', legsIda[0].dist, 90, 0.5);
near('rumo A-B 180°', legsIda[0].crs, 180, 0.5);
const fieldsFor = (legs) => {
  const fields = [], idx = [];
  for (const l of legs) { const row = []; for (const sm of l.samples) { row.push(fields.length); fields.push(f1); } idx.push(row); }
  return { fields, idx };
};
const opt = { t0, gwKg: 6200, speed: 'rng' };
const fi = fieldsFor(legsIda), fv = fieldsFor(legsVolta);
const ida = R.planDirection(E, legsIda, fi.fields, fi.idx, R.levelsFor('circea', 'ida', nav), opt);
const volta = R.planDirection(E, legsVolta, fv.fields, fv.idx, R.levelsFor('circea', 'volta', nav), opt);
ok('ida: todos os níveis calculados', ida.rows.every((x) => x.ok), ida.rows.map((x) => x.err));
ok('ida: melhor nível alto (vento de proa embaixo)', ida.best && ['FL045', 'FL065', 'FL085'].includes(ida.best.lv.label), ida.best && ida.best.lv.label);
ok('volta: melhor FL035 (vento de cauda embaixo)', volta.best && volta.best.lv.label === 'FL035', volta.best && volta.best.lv.label);
const r25 = ida.rows.find((x) => x.lv.label === 'FL025');
near('ida FL025: componente de proa 40 kt', r25.hwAvg, 40, 0.5);
ok('ida FL025 consome mais que o melhor', r25.fuel > ida.best.fuel);

// 6. URL e resposta do Open-Meteo
const url = R.windUrl([{ lat: -23.1, lon: -42.2 }, { lat: -24, lon: -42.5 }], t0, t0 + 3 * 3600e3);
ok('URL com os dois pontos', /latitude=-23\.100,-24\.000&longitude=-42\.200,-42\.500/.test(url), url);
ok('URL com nível 925 hPa e nós', /wind_speed_925hPa/.test(url) && /wind_speed_unit=kn/.test(url) && /start_hour=2026-11-24T12:00/.test(url), url);
const mock = [0, 1].map((k) => ({
  latitude: -23 - k, longitude: -42,
  hourly: Object.assign({ time: ['2026-11-24T12:00', '2026-11-24T13:00'] },
    ...R.LEVELS.map((p) => ({ [`wind_speed_${p}hPa`]: [20, 30], [`wind_direction_${p}hPa`]: [90, 90], [`temperature_${p}hPa`]: [15, 15] }))),
}));
const parsed = R.parseWind(mock, 2);
const pw = R.windAt(parsed[0], t0 + 1800e3, 900);
const pd = R.windToDirSpd(pw.u, pw.v);
near('resposta: 25 kt no meio da hora', pd.spd, 25, 0.01);
near('resposta: de 090°', pd.dir, 90, 0.01);
let threw = false;
try { R.parseWind(mock, 3); } catch (e) { threw = true; }
ok('resposta com número errado de pontos', threw);

// 7. FPL
function eq(name, got, want) { ok(name, got === want, `obtido ${got}, esperado ${want}`); }
const rf = (t) => P.routeField(R.parseRoute(nav, t).pts);
eq('coordenada UM', P.coord(nav.lookup('9PMO')), '2501S04240W'); // 25°01,38'S 042°40,07'W
eq('coordenada: 59,6 min vira grau inteiro', P.coord({ lat: -(24 + 59.6 / 60), lon: -(41 + 59.7 / 60) }), '2500S04200W');
eq('rota com aerovia: só entrada e saída', rf('SBJR DIBIL KZ204 BS072 9PMO'), 'DCT DIBIL KZ204 BS072 DCT');
eq('rota direta', rf('SBJR 9PMO'), 'DCT');
eq('coordenadas seguidas sem DCT', rf('SBJR 2330S04300W 2400S04250W 9PMO'), 'DCT 2330S04300W 2400S04250W DCT');
eq('coordenada com décimos', rf('SBJR 2501.6S04240.1W 9PMO'), 'DCT 2502S04240W DCT');
eq('UM e base no meio da rota viram coordenada', rf('SBJR 9PJN SBCB 9PMO'), 'DCT 2508S04257W 2255S04204W DCT');
const idaPts = R.parseRoute(nav, 'SBJR DIBIL KZ204 BS072 9PMO').pts;
const ac = { ident: 'pr-abc', reg: 'PRABC', rules: 'I', type: 'N', equip: 'sdfg/s', pbn: '', umMode: 'zzzz', opr: 'Táxi Aéreo (teste)', rmk: '', item19: 's/m c/Fulano-1' };
const base7 = { ac, pts: idaPts, lv: { label: 'FL045', pa: 4500, alt: null }, tas: 147.6, eobt: Date.UTC(2026, 11, 31, 23, 50), eetH: 61.2 / 60, altn: nav.lookup('SBCB'), endH: 3.5, pob: 12 };
let fp = P.build(base7);
eq('nada faltando', fp.missing.join(), '');
eq('mensagem da ida', fp.text, '(FPL-PRABC-IN\n-A139/L-SDFG/S\n-SBJR2350\n-N0148F045 DCT DIBIL KZ204 BS072 DCT\n-ZZZZ0102 SBCB\n-DEST/P68 2501S04240W DOF/261231 OPR/TAXI AEREO TESTE)');
eq('item 19', fp.supplementary, 'E/0330 P/012 S/M C/FULANO 1');
fp = P.build({ ...base7, ac: { ...ac, umMode: 'code' }, pts: idaPts.slice().reverse().map((q) => ({ ...q, via: undefined })), lv: { label: '3000 ft', pa: 3000, alt: 3000 }, altn: null });
ok('UM pelo código e altitude em A030', /\n-9PMO2350\n-N0148A030 DCT .*\n-SBJR0102\n-DOF/.test(fp.text), fp.text);
fp = P.build({ ...base7, ac: { ident: '' }, eobt: null, pob: null, endH: -1 });
ok('dados faltando: não sai mensagem', fp.text === null && fp.missing.length === 7, fp.missing);
fp = P.build({ ...base7, endH: 0.9 });
ok('autonomia menor que o EET: não sai mensagem', fp.text === null && /autonomia/.test(fp.missing.join()), fp.missing);
fp = P.build({ ...base7, ac: { ...ac, equip: 'SDFGR/S' } });
ok('R no item 10 pede PBN/', fp.text === null && /PBN/.test(fp.missing.join()), fp.missing);

// 8. Combustível mínimo (kg)
let m = R.fuelPlan({ taxiKg: 20, idaKg: 400, deckKg: 40, voltaKg: 380, contPct: 10, altKg: 90, altIdaKg: null, reserveKg: 200, onBoardKg: 1200 });
near('mínimo ida e volta', m.need, 20 + 400 + 40 + 380 + 78 + 90 + 200, 1e-9);
near('falta', m.left, -8, 1e-9);
m = R.fuelPlan({ taxiKg: 20, idaKg: 400, deckKg: 0, voltaKg: 380, contPct: null, altKg: null, altIdaKg: 600, reserveKg: 200, onBoardKg: 1300 });
near('alternativa da ida manda no mínimo', m.need, 20 + 400 + 600 + 200, 1e-9);
ok('Campos avisa', R.touchesCampos([nav.lookup('9PAY')]) && !R.touchesCampos(idaPts));

// 9. Padrão H-004: confere com uma folha real (sem vento, 140 kt, 920 lb/h)
const hIda = R.parseRoute(nav, 'SBFS WE071 WE054 9PRT').pts, hVolta = R.parseRoute(nav, 'FORT WE047 WE069 SBFS').pts;
const hDirs = [R.buildLegs(hIda), R.buildLegs(hVolta)];
const h4 = H.compute(hDirs, { tank: 1785, pbo: 10368 });
[[94, 10.0, 976, 201, 1584], [127, 57.6, 2457, 378, 1206], [51, 7.6, 2891, 111, 1095], [38, 2.5, 3435, 107, 988], [288, 61.7, 5020, 405, 583], [328, 10.1, 5578, 123, 460]]
  .forEach(([proa, dist, acum, lb, rem], i) => {
    const q = h4.rows[i];
    near(`H-004 perna ${i + 1}: proa`, q.proa, proa, 1);
    near(`H-004 perna ${i + 1}: NM`, q.dist, dist, 0.15);
    near(`H-004 perna ${i + 1}: tempo acumulado (s)`, q.tAcum * 60, acum, 8);
    near(`H-004 perna ${i + 1}: consumo`, q.lb, lb, 1);
    near(`H-004 perna ${i + 1}: resta`, q.rem, rem, 3);
  });
near('H-004 mínimo', h4.minFuel, 1785, 3);
near('H-004 autonomia 2:02', h4.autonomia, 122.9, 0.3);
near('H-004 peso de decolagem', h4.dirs[0].pdec, 12154, 1.5);
near('H-004 peso de pouso na UM', h4.dirs[0].ppouso, 11463, 2);
near('H-004 peso de pouso na base', h4.dirs[1].ppouso, 10828, 3);
near('H-004 carga disponível', h4.dirs[0].disp, 2837, 1.5);
const h4m = H.compute(hDirs, { tank: 1785, pbo: 10368, mais: 300 });
near('H-004 a mais: abastecido', h4m.tank, 2085, 1e-9);
near('H-004 a mais: autonomia', h4m.autonomia - h4.autonomia, (300 / 920) * 60, 1e-9);
near('H-004 a mais: peso e resto', h4m.dirs[0].pdec - h4.dirs[0].pdec + h4m.rows[5].rem - h4.rows[5].rem, 600, 1e-9);
near('H-004 a mais sobre o mínimo', H.compute(hDirs, { mais: 200 }).extra, 200, 1e-9);
near('H-004 vento de proa puro', H.groundSpeed(140, 90, 90, 20), 120, 1e-9);
near('H-004 vento de través', H.groundSpeed(140, 90, 0, 20), Math.sqrt(140 * 140 - 400), 1e-9);
ok('H-004 vento aumenta o mínimo', H.compute(hDirs, { wdir: 90, wspd: 25 }).minFuel > h4.minFuel + 20);
fp = P.build({ ...base7, pts: hIda, lv: { code: 'VFR' }, tas: 140 });
ok('Campos: pontos WE pelo nome', /N0140VFR DCT WE071 DCT WE054 DCT/.test(fp.text), fp.text);
fp = P.build({ ...base7, pts: hIda, lv: { code: '' }, tas: 140 });
ok('sem nível não sai mensagem', fp.text === null && /nível/.test(fp.missing.join()), fp.missing);

// 10. Leitura da folha em PDF (textos de uma folha real, com voo, aeronave, cliente e tripulação trocados)
const X = require(path.join(__dirname, '../../rota/h004-pdf.js'));
const fix = () => JSON.parse(require('fs').readFileSync(path.join(__dirname, 'h004-fixture.json'), 'utf8'));
const sh = X.parse(fix());
eq('folha: trechos', sh.sectors.map((q) => q.names.join(' ')).join(' | '), 'SBFS WE071 WE054 FORT | FORT WE047 WE069 SBFS');
eq('folha: ETD em UTC', new Date(sh.etd).toISOString(), '2030-01-15T10:05:00.000Z');
eq('folha: parâmetros', JSON.stringify(sh.opt), JSON.stringify({ kt: 140, lbh: 920, tank: 1785, pbo: 10368, tankMax: 3685, altern: 0, reserva: 30, max: 14991, acion: 12, circ: 4, perm: 8, corte: 5, lbhSolo: 680 }));
eq('folha: tripulação', sh.crew.map((q) => [q.role, q.nome, q.anac].join()).join(';'), '1P,FULANO,111111;2P,BELTRANO SILVA,222222');
eq('folha: prefixo e UM', sh.prefixo + sh.pts.FORT.id + sh.pts.FORT.um + sh.pts.WE071.um, 'PRXYZ9PRTtruefalse');
ok('folha: avisa do OAT 0', /OAT 0/.test(sh.warns.join()) && sh.warns.length === 1, sh.warns);
const shDirs = X.sectorPts(sh).map((q) => R.buildLegs(q));
sh.opt.varW = X.variation(sh, shDirs.flat());
eq('folha: declinação', sh.opt.varW, 23);
eq('folha: cálculo bate', X.check(sh, H.compute(shDirs, sh.opt)).join(), '');
ok('folha: diferença aparece', X.check(sh, H.compute(shDirs, { ...sh.opt, perm: 12 })).length > 0);
// três trechos: pouso também no meio da volta
let fx = fix();
fx.push({ p: 1, s: '11,000 Lb', x: 340, y: 362.1, w: 35.6 });
eq('folha: três trechos', X.parse(fx).sectors.length, 3);
const bad = (name, items, re) => { let m = ''; try { X.parse(items); } catch (e) { m = e.message; } ok(name, re.test(m), m); };
bad('PDF sem texto', [], /não tem texto/);
bad('outro PDF', [{ p: 1, s: 'Recibo', x: 1, y: 1, w: 9 }], /não é uma folha/);
bad('ponto sem coordenada', fix().filter((i) => !(i.s.startsWith('S22°11') )), /WE054/);
const nv = R.createNav(window.AW139_NAV);
ok('ponto da folha entra na base', nv.add({ id: 'WE999', nome: 'WE999', lat: -22, lon: -40 }).pt.k === 'campos' && nv.lookup('WE999').lat === -22);
ok('coordenada diferente é medida', nv.add({ id: 'WE071', nome: 'WE071', lat: -22.5, lon: -40.9 }).moved > 25);

console.log(`\n${passes} ok, ${fails} falhas`);
process.exit(fails ? 1 : 0);
