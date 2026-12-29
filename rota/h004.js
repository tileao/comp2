/* Planejamento no padrão H-004: velocidade e consumo fixos, correções por etapa. Lógica sem DOM.
 *
 * Correções da folha: acionamento à decolagem, circulação na UM (consumo de voo), permanência na UM
 * e pouso ao corte (consumo no solo). Pesos em lb, tempos em minutos.
 * Vento opcional (verdadeiro, constante na rota); a folha original não considera vento.
 */
(function (root) {
  'use strict';
  const D2R = Math.PI / 180;
  const DEF = { kt: 140, lbh: 920, lbhSolo: 680, acion: 12, circ: 4, perm: 8, corte: 5, altern: 0, reserva: 30, varW: 23, max: 14991, tankMax: 3685 };

  function groundSpeed(kt, crs, wdir, wspd) {
    if (!wspd) return kt;
    const a = (wdir - crs) * D2R;
    const xw = wspd * Math.sin(a);
    if (Math.abs(xw) >= kt) return 0;
    return Math.sqrt(kt * kt - xw * xw) - wspd * Math.cos(a);
  }

  /* dirs: [pernas da ida, pernas da volta], de Route.buildLegs. Cada direção termina em pouso. */
  function compute(dirs, opt) {
    const o = { ...DEF, ...opt };
    const rows = [];
    let dist = 0, min = 0, burn = 0;
    const nd = dirs.length;
    dirs.forEach((legs, d) => legs.forEach((l, i) => {
      const gs = groundSpeed(o.kt, l.crs, o.wdir || 0, o.wspd || 0);
      if (!(gs > 20)) throw new Error('Vento forte demais para a velocidade informada.');
      const fly = (l.dist / gs) * 60;
      const lastLeg = i === legs.length - 1;
      let corr = 0, corrLb = 0;
      const put = (m, rate) => { corr += m; corrLb += (m * rate) / 60; };
      if (i === 0) put(d === 0 ? o.acion : o.perm, o.lbhSolo);
      if (lastLeg) { if (d < nd - 1) put(o.circ, o.lbh); else put(o.corte, o.lbhSolo); }
      const lb = (fly * o.lbh) / 60 + corrLb;
      dist += l.dist; min += fly + corr; burn += lb;
      rows.push({ d, from: l.from, to: l.to, land: lastLeg, proa: (l.crs + o.varW + 360) % 360, dist: l.dist, acum: dist, gs, fly, corr, tot: fly + corr, tAcum: min, lb, burn });
    }));
    const minFuel = burn + ((o.altern + o.reserva) * o.lbh) / 60;
    const planned = o.tank != null ? o.tank : minFuel;
    const mais = o.mais || 0; // a mais do planejado, pedido pela tripulação
    const tank = planned + mais;
    const extra = tank - minFuel;
    const autonomia = min + o.altern + o.reserva + (extra / o.lbh) * 60;
    for (const r of rows) r.rem = tank - r.burn;
    const legsOut = dirs.map((_, d) => {
      const rs = rows.filter((r) => r.d === d);
      const before = d === 0 ? 0 : rows.filter((r) => r.d < d).pop().tAcum;
      const fuel = d === 0 ? tank : rows.filter((r) => r.d < d).pop().rem;
      const solo = d === 0 ? o.acion : o.perm;
      const pay = (o.pay && o.pay[d]) || 0;
      const zf = o.pbo != null ? o.pbo + pay : null;
      return {
        eet: rs.reduce((a, r) => a + r.fly, 0), // decolagem até a vertical do destino, sem circulação
        autonomia: autonomia - before, // do acionamento ou do pouso anterior
        autDec: ((fuel - (solo * o.lbhSolo) / 60) / o.lbh) * 60, // da decolagem, em cruzeiro
        saida: before + (d === 0 ? 0 : o.perm), // minutos após o ETD em que deixa a posição
        fuel,
        // Como na folha: o combustível do acionamento não é descontado do peso de decolagem.
        pdec: zf != null ? zf + fuel : null,
        ppouso: zf != null ? zf + rs[rs.length - 1].rem : null,
        disp: zf != null ? o.max - (zf + fuel) : null,
      };
    });
    return { o, rows, tVoo: min, minFuel, planned, mais, tank, extra, autonomia, dirs: legsOut };
  }

  const api = { DEF, compute, groundSpeed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AW139H004 = api;
})(typeof window !== 'undefined' ? window : globalThis);
