/* Bacia de Campos: só os pontos já usados num planejamento H-004 (dez/2026), com as coordenadas da folha.
 * Não é a malha completa da AIC-N 23/26. Conferir na publicação em vigor. */
(function (nav) {
  'use strict';
  const dms = (d, m, s) => -(d + m / 60 + s / 3600);
  const add = (id, la, lo, extra) => { nav.pts[id] = { lat: dms(...la), lon: dms(...lo), fonte: 'Planejamento H-004 (dez/2026)', ...extra }; };
  add('WE047', [22, 2, 43], [39, 48, 56], { k: 'campos' });
  add('WE054', [22, 11, 49], [39, 53, 28], { k: 'campos' });
  add('WE069', [22, 7, 32], [40, 55, 16], { k: 'campos' });
  add('WE071', [21, 58, 31], [40, 53, 59], { k: 'campos' });
  add('9PRT', [22, 5, 8], [39, 49, 39], { k: 'um', nome: 'FORT', bacia: 'Campos' });
})(window.AW139_NAV);
