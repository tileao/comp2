/* Plano de voo (FPL) — lógica sem DOM: monta os itens 7 a 19 a partir da rota calculada.
 *
 * Formato ICAO (Doc 4444, Ap. 2 e 3; no Brasil, MCA 100-11). O texto é para conferir e digitar
 * no FPL BR ou no SIGMA: este módulo não envia nada.
 */
(function (root) {
  'use strict';

  const pad = (v, n) => String(v).padStart(n, '0');

  // Só letras, números e espaço: hífen e parênteses separam campos na mensagem ATS.
  function clean(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const compact = (s) => clean(s).replace(/ /g, '');

  // 2501S04240W: graus e minutos inteiros (11 caracteres).
  function coord(p) {
    const f = (v, n, pos, neg) => {
      const m = Math.round(Math.abs(v) * 60);
      return pad(Math.floor(m / 60), n) + pad(m % 60, 2) + (v < 0 ? neg : pos);
    };
    return f(p.lat, 2, 'N', 'S') + f(p.lon, 3, 'E', 'W');
  }

  // Ponto dentro da rota: só ponto publicado sai pelo nome; UM, base sobrevoada e coordenada saem em lat/long.
  const isNamed = (p) => (p.k === 'santos' || p.k === 'campos') && /^[A-Z0-9]{2,5}$/.test(p.id);
  const pointName = (p) => (isNamed(p) ? p.id : coord(p));

  // Item 15c. Entre dois pontos: aerovia ou DCT (dispensado entre duas coordenadas).
  function routeField(pts) {
    const out = [];
    const end = pts.length - 1;
    for (let i = 1; i <= end; i++) {
      const via = pts[i].via;
      if (via) {
        while (i < end && pts[i + 1].via === via) i++;
        out.push(via, pointName(pts[i]));
        continue;
      }
      if (i === end) { out.push('DCT'); break; }
      const bothCoord = i > 1 && !isNamed(pts[i - 1]) && !isNamed(pts[i]);
      if (!bothCoord) out.push('DCT');
      out.push(pointName(pts[i]));
    }
    return out.join(' ');
  }

  // Itens 13 e 16: indicador de quatro letras ou ZZZZ com o local no item 18.
  function place(p, umMode) {
    if (p.k === 'base' && /^[A-Z]{4}$/.test(p.id)) return { code: p.id, note: null };
    if (p.k === 'um' && umMode === 'code') return { code: p.id, note: null };
    const name = p.k === 'um' ? clean(p.nome || p.id).replace(/^P (\d+)$/, 'P$1') : '';
    return { code: 'ZZZZ', note: `${name ? name + ' ' : ''}${coord(p)}` };
  }

  function hhmm(hours) {
    const m = Math.ceil(hours * 60 - 1e-6);
    return pad(Math.floor(m / 60), 2) + pad(m % 60, 2);
  }
  // Autonomia arredonda para baixo.
  function hhmmFloor(hours) {
    const m = Math.floor(hours * 60 + 1e-6);
    return pad(Math.floor(m / 60), 2) + pad(m % 60, 2);
  }
  function utc(ms) {
    const d = new Date(ms);
    return {
      hhmm: pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2),
      dof: pad(d.getUTCFullYear() % 100, 2) + pad(d.getUTCMonth() + 1, 2) + pad(d.getUTCDate(), 2),
    };
  }
  function levelField(lv) {
    if (lv.code) return lv.code; // digitado como no item 15 (F035, A015, VFR)
    return lv.alt != null ? 'A' + pad(Math.round(lv.alt / 100), 3) : lv.label.replace('FL', 'F');
  }

  /* o: { ac: dados da aeronave, pts, lv, tas, eobt (ms ou null), eetH, altn, endH, pob }
   * Devolve os itens, o que falta e a mensagem; com falta, a mensagem é null. */
  function build(o) {
    const ac = o.ac;
    const missing = [];
    const need = (cond, msg) => { if (!cond) missing.push(msg); };

    const ident = compact(ac.ident);
    need(/^[A-Z0-9]{2,7}$/.test(ident), 'identificação da aeronave (item 7, até 7 letras e números)');
    need(/^[IV]$/.test(ac.rules || ''), 'regras de voo, IFR ou VFR (item 8)');
    need(/^[SNGMX]$/.test(ac.type || ''), 'tipo de voo (item 8)');
    const equip = String(ac.equip || '').toUpperCase().replace(/\s/g, '');
    const equipOk = /^[A-Z0-9]+\/[A-Z0-9]+$/.test(equip);
    need(equipOk, 'equipamento/vigilância (item 10, com a barra)');
    const pbn = compact(ac.pbn);
    if (equipOk && equip.split('/')[0].includes('R')) need(pbn, 'PBN/ (o item 10 tem R)');
    need(o.eobt != null, 'hora de decolagem (item 13)');
    need(o.lv.code !== '', 'nível de voo (item 15)');
    need(o.pob > 0, 'pessoas a bordo (item 19)');
    // Autonomia menor que o EET: o voo não chega ao destino com esse combustível.
    need(o.endH > o.eetH, 'combustível: a autonomia (item 19) é menor que o tempo até o destino (item 16)');

    const dep = place(o.pts[0], ac.umMode);
    const dest = place(o.pts[o.pts.length - 1], ac.umMode);
    const altn = o.altn ? place(o.altn, ac.umMode) : null;
    const t = o.eobt != null ? utc(o.eobt) : null;
    const reg = compact(ac.reg);

    // Item 18 na ordem do Doc 4444
    const i18 = [];
    if (pbn) i18.push('PBN/' + pbn);
    if (dep.note) i18.push('DEP/' + dep.note);
    if (dest.note) i18.push('DEST/' + dest.note);
    if (t) i18.push('DOF/' + t.dof);
    if (reg && reg !== ident) i18.push('REG/' + reg);
    if (clean(ac.opr)) i18.push('OPR/' + clean(ac.opr));
    if (altn && altn.note) i18.push('ALTN/' + altn.note);
    if (clean(ac.rmk)) i18.push('RMK/' + clean(ac.rmk));

    const extra19 = String(ac.item19 || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9/ ]/g, ' ').replace(/\s+/g, ' ').trim();
    const v = {
      7: ident,
      8: (ac.rules || '') + (ac.type || ''),
      9: 'A139/L',
      10: equip,
      13: dep.code + (t ? t.hhmm : ''),
      15: `N${pad(Math.round(o.tas), 4)}${o.lv.code === '' ? '' : levelField(o.lv)} ${routeField(o.pts)}`,
      16: `${dest.code}${hhmm(o.eetH)}${altn ? ' ' + altn.code : ''}`,
      18: i18.join(' ') || '0',
      19: `E/${o.endH > 0 ? hhmmFloor(o.endH) : ''} P/${o.pob > 0 ? pad(o.pob, 3) : ''}${extra19 ? ' ' + extra19 : ''}`,
    };
    const items = [
      [7, 'Identificação', v[7]], [8, 'Regras e tipo', v[8]], [9, 'Aeronave e esteira', v[9]],
      [10, 'Equipamento', v[10]], [13, 'Partida e EOBT', v[13]], [15, 'Velocidade, nível e rota', v[15]],
      [16, 'Destino, EET e alternativa', v[16]], [18, 'Outros dados', v[18]], [19, 'Informações suplementares', v[19]],
    ];
    const text = missing.length ? null
      : `(FPL-${v[7]}-${v[8]}\n-${v[9]}-${v[10]}\n-${v[13]}\n-${v[15]}\n-${v[16]}\n-${v[18]})`;
    return { items, missing, text, supplementary: v[19] };
  }

  const api = { build, routeField, place, coord, clean, hhmm, hhmmFloor, levelField };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AW139Fpl = api;
})(typeof window !== 'undefined' ? window : globalThis);
