/* Leitura da folha H-004 em PDF. Lógica sem DOM: recebe os textos com posição e devolve os dados do voo.
 * read(buffer) usa o pdf.js de ../vendor/pdfjs; o arquivo não sai do aparelho.
 */
(function (root) {
  'use strict';
  const mid = (i) => i.x + i.w / 2;
  const key = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const lbs = (s) => { const d = String(s == null ? '' : s).replace(/[^\d]/g, ''); return d ? +d : null; };
  const dec = (s) => { const m = /-?\d+(?:\.\d+)?/.exec(String(s == null ? '' : s).replace(/,/g, '')); return m ? +m[0] : null; };
  const mins = (s) => { // h:mm ou h:mm:ss
    const m = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(String(s || '').trim());
    return m ? +m[1] * 60 + +m[2] + (+m[3] || 0) / 60 : null;
  };
  const fail = (m) => { throw new Error(m); };

  function parse(items) {
    if (!items.length) fail('O PDF não tem texto (foto ou digitalização). Use o PDF gerado pelo sistema.');
    const p1 = (items.find((i) => key(i.s) === 'PROCEDENTE') || {}).p;
    if (!p1 || !items.some((i) => /H-?004/.test(i.s))) fail('Este PDF não é uma folha H-004.');
    const it = items.filter((i) => i.p === p1);
    const all = items.map((i) => i.s).join(' ').replace(/\s+/g, ' ');
    const warns = [];
    if (items.some((i) => i.p !== p1 && key(i.s) === 'PROCEDENTE')) warns.push('O PDF tem mais de um planejamento: só o primeiro foi lido.');

    // Cabeçalho: cada valor pertence ao título mais próximo, na linha de cima
    const h0 = it.find((i) => key(i.s) === 'CLIENTE') || fail('Cabeçalho da folha não encontrado.');
    const labels = it.filter((i) => Math.abs(i.y - h0.y) < 3);
    const head = {};
    it.filter((i) => i.y > h0.y + 5 && i.y < h0.y + 19).sort((a, b) => a.x - b.x).forEach((i) => {
      if (/^N.mero do Voo|^Procedente|^[12]P /.test(i.s)) return;
      const l = labels.reduce((a, b) => (Math.abs(mid(b) - mid(i)) < Math.abs(mid(a) - mid(i)) ? b : a));
      head[key(l.s)] = ((head[key(l.s)] || '') + ' ' + i.s).trim();
    });

    // Tabela das pernas: a coluna vem da linha "De"
    const rowOf = (name) => {
      const l = it.find((i) => key(i.s) === name && i.x < 70);
      return l ? it.filter((i) => i !== l && i.x > 70 && Math.abs(i.y - l.y) < 4) : [];
    };
    const de = rowOf('DE').sort((a, b) => a.x - b.x);
    if (!de.length) fail('As pernas do voo não foram encontradas na folha.');
    const col = (name) => {
      const out = de.map(() => null);
      for (const i of rowOf(name)) {
        let k = 0;
        de.forEach((d, j) => { if (Math.abs(mid(d) - mid(i)) < Math.abs(mid(de[k]) - mid(i))) k = j; });
        if (Math.abs(mid(de[k]) - mid(i)) < 30) out[k] = out[k] ? out[k] + ' ' + i.s : i.s;
      }
      return out;
    };
    const C = {};
    for (const n of ['PARA', 'PAX', 'PROA', 'DIST', 'TACUM', 'FUELMIN', 'PPAX', 'BAGCAB', 'BAGAGEIRO', 'FUELTANK', 'PPOUSO', 'POAT', 'OAT']) C[n] = col(n);
    const legs = de.map((d, i) => ({
      from: d.s.trim(), to: C.PARA[i] && C.PARA[i].trim(), proa: dec(C.PROA[i]), dist: dec(C.DIST[i]), tAcum: mins(C.TACUM[i]), rem: lbs(C.FUELMIN[i]),
      land: i === de.length - 1 || C.PPOUSO[i] != null,
    }));
    legs.forEach((l, i) => {
      if (!l.to) fail(`Perna ${i + 1}: falta o destino na folha.`);
      if (i && legs[i - 1].to !== l.from) fail(`Perna ${i + 1}: começa em ${l.from}, mas a anterior termina em ${legs[i - 1].to}.`);
    });

    // Coordenadas: uma linha por ponto; Local é o nome usado nas pernas
    const hI = it.find((i) => key(i.s) === 'ICAO'), hL = it.find((i) => key(i.s) === 'LOCAL');
    if (!hI || !hL) fail('A tabela de coordenadas não foi encontrada na folha.');
    const pts = {};
    for (const a of it.filter((i) => /^[NS]\d{2}°\d{2}'\d{2}/.test(i.s))) {
      const row = it.filter((i) => Math.abs(i.y - a.y) < 4).sort((x, y) => x.x - y.x);
      const g = /([NS])(\d{2})°(\d{2})'(\d{2}(?:\.\d+)?)"\s*([EW])(\d{3})°(\d{2})'(\d{2}(?:\.\d+)?)"/.exec(row.map((i) => i.s).join(' '));
      if (!g) continue;
      const near = (h) => { const q = row.find((i) => Math.abs(mid(i) - mid(h)) < 22); return q ? q.s.trim() : ''; };
      const icao = near(hI), local = near(hL);
      if (!icao && !local) continue;
      const v = (s, d, m, sec) => (+d + +m / 60 + +sec / 3600) * (s === 'S' || s === 'W' ? -1 : 1);
      pts[local || icao] = {
        id: (icao || local).toUpperCase().replace(/\s/g, ''), nome: local || icao,
        lat: v(g[1], g[2], g[3], g[4]), lon: v(g[5], g[6], g[7], g[8]),
        um: row.some((i) => mid(i) < hI.x - 5 && /^\d+(\.\d+)?[mt]$/.test(i.s.trim())), // tem MaxAcft ou Resist
      };
    }
    const names = [legs[0].from, ...legs.map((l) => l.to)];
    const noPt = [...new Set(names.filter((n) => !pts[n]))];
    if (noPt.length) fail(`Sem coordenada na folha: ${noPt.join(', ')}.`);

    // Cada trecho vai de uma decolagem a um pouso
    const sectors = [];
    let start = 0;
    legs.forEach((l, i) => {
      if (!l.land) return;
      sectors.push({
        names: [legs[start].from, ...legs.slice(start, i + 1).map((q) => q.to)],
        pax: lbs(C.PAX[start]) || 0,
        pay: (lbs(C.PPAX[start]) || 0) + (lbs(C.BAGCAB[start]) || 0) + (lbs(C.BAGAGEIRO[start]) || 0),
        fuel: lbs(C.FUELTANK[start]),
      });
      const prev = legs[start - 1], q = sectors[sectors.length - 1];
      if (prev && q.fuel != null && prev.rem != null && Math.abs(q.fuel - prev.rem) > 20) warns.push(`A folha muda o combustível em ${legs[start].from} (abastecimento?): o app não considera.`);
      start = i + 1;
    });

    const num = (re) => { const m = re.exec(all); return m ? +m[1] : null; };
    const dt = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(head.DATA || '') || fail('A data do voo não foi encontrada na folha.');
    const etd = /^(\d{1,2}):(\d{2})$/.exec(head.ETD || '') || fail('O ETD não foi encontrado na folha.');
    const crew = [];
    for (const i of it) {
      const m = /^([12]P)\s+(.+?)\s+ANAC:?\s*([\d.,]+)/.exec(i.s.trim());
      if (m) crew.push({ role: m[1], nome: m[2].trim(), anac: m[3].replace(/\D/g, '') });
    }
    crew.sort((a, b) => a.role.localeCompare(b.role));
    const s = {
      voo: num(/N.mero do Voo:\s*(\d+)/), cliente: head.CLIENTE || '', prefixo: key(head.PREFIXO || ''), tipo: head.TIPO || '', crew,
      bristow: /Bristow/i.test(all),
      // ETD da folha é hora local (Brasília, UTC−3)
      etd: Date.UTC(dt[3].length === 2 ? 2000 + +dt[3] : +dt[3], +dt[2] - 1, +dt[1], +etd[1] + 3, +etd[2]),
      opt: {
        kt: dec(head.VELOC), lbh: lbs(head.FUELH), tank: lbs(head.FUELTANK), pbo: lbs(head.PBO), tankMax: lbs(head.FUELMAX),
        altern: mins(head.TALTERN), reserva: mins(head.RESER), max: lbs(C.POAT[0]),
        acion: num(/(\d+) minutos de ACIONAMENTO/i), circ: num(/(\d+) minutos de Circula/i), perm: num(/(\d+) minutos de Perman/i), corte: num(/(\d+) minutos de POUSO/i),
        lbhSolo: num(/ACIONAMENTO a DECOLAGEM \((\d+) ?Lb/i),
      },
      fuelMin: lbs(head.FUELMIN), autonomia: mins(head.AUTONOMIA), oat: dec(C.OAT[0]),
      legs, pts, sectors, warns,
    };
    const need = { kt: 'velocidade', lbh: 'consumo', tank: 'combustível', pbo: 'PBO', reserva: 'reserva', acion: 'minutos de acionamento', circ: 'circulação', perm: 'permanência', corte: 'pouso ao corte', lbhSolo: 'consumo no solo' };
    const miss = Object.keys(need).filter((k) => s.opt[k] == null).map((k) => need[k]);
    for (const k of Object.keys(s.opt)) if (s.opt[k] == null) delete s.opt[k];
    if (miss.length) warns.push(`Não li na folha: ${miss.join(', ')}. Vale o valor padrão do app.`);
    if (!crew.length) warns.push('Não li a tripulação na folha: preencha as pessoas a bordo e o comandante.');
    if (!/AW ?139/i.test(s.tipo)) warns.push(`A folha é de ${s.tipo || 'outro tipo'}: o app só trata o AW139.`);
    if (s.oat === 0) warns.push('OAT 0 na folha: o peso máximo não foi calculado com a temperatura do dia.');
    return s;
  }

  // Trechos como listas de pontos no formato de route.js
  const sectorPts = (s, k) => s.sectors.map((q) => q.names.map((n) => ({ id: s.pts[n].id, nome: s.pts[n].nome, lat: s.pts[n].lat, lon: s.pts[n].lon, k: k ? k(s.pts[n]) : 'campos' })));

  // Declinação (° W) que leva do rumo verdadeiro à proa da folha: média das pernas acima de 2 NM
  function variation(s, legs) {
    const d = legs.map((l, i) => ({ l, p: s.legs[i].proa })).filter((q) => q.p != null && q.l.dist > 2).map((q) => ((q.p - q.l.crs + 540) % 360) - 180);
    return d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : null;
  }

  // Compara o cálculo do app com os números impressos. Lista vazia = confere.
  function check(s, c) {
    const out = [];
    const cmp = (name, a, b, tol, f) => { if (b != null && Math.abs(a - b) > tol) out.push(`${name}: app ${f(a)}, folha ${f(b)}`); };
    const i0 = (v) => String(Math.round(v)), m = (v) => `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, '0')}`;
    s.legs.forEach((l, i) => {
      const r = c.rows[i], n = `${l.from}–${l.to}`;
      cmp(`${n}, NM`, r.dist, l.dist, 0.3, (v) => v.toFixed(1));
      if (l.proa != null && Math.abs(((r.proa - l.proa + 540) % 360) - 180) > 3) out.push(`${n}, proa: app ${i0(r.proa)}, folha ${i0(l.proa)}`);
      cmp(`${n}, tempo acumulado`, r.tAcum, l.tAcum, 0.5, m);
      cmp(`${n}, combustível restante`, r.rem, l.rem, 10, i0);
    });
    cmp('Combustível mínimo', c.minFuel, s.fuelMin, 10, i0);
    cmp('Autonomia', c.autonomia, s.autonomia, 1.5, m);
    return out;
  }

  let lib = null;
  function load() {
    if (!lib) {
      lib = import('../vendor/pdfjs/pdf.min.mjs').then((m) => {
        m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', document.baseURI).href;
        return m;
      });
      lib.catch(() => { lib = null; });
    }
    return lib;
  }
  async function read(buffer) {
    let m;
    try { m = await load(); } catch (_) { throw new Error('O leitor de PDF não carregou. Abra esta página uma vez com internet.'); }
    let doc;
    try { doc = await m.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise; } catch (e) {
      throw new Error(e && e.name === 'PasswordException' ? 'O PDF tem senha.' : 'O arquivo não abriu como PDF.');
    }
    try {
      const items = [];
      for (let n = 1; n <= Math.min(doc.numPages, 10); n++) {
        const page = await doc.getPage(n);
        const vp = page.getViewport({ scale: 1 });
        for (const i of (await page.getTextContent()).items) {
          if (!i.str || !i.str.trim()) continue;
          const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]);
          items.push({ p: n, s: i.str, x, y, w: i.width });
        }
      }
      return parse(items);
    } finally { doc.destroy(); }
  }

  const api = { parse, sectorPts, variation, check, read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AW139H004Pdf = api;
})(typeof window !== 'undefined' ? window : globalThis);
