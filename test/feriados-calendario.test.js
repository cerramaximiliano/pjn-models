const { test } = require('node:test');
const assert = require('node:assert/strict');
const { entradasDelAnio } = require('../src/utils/feriados-calendario');

for (const y of [2024, 2025, 2026, 2027, 2030]) {
	test(`entradasDelAnio(${y}) incluye el Día del Trabajador Judicial (16/11)`, () => {
		const d = entradasDelAnio(y).find((e) => e.fecha === `${y}-11-16`);
		assert.ok(d, 'falta el 16/11');
		assert.equal(d.tipo, 'asueto');
		assert.equal(d.fuente, 'Ley 26.674');
		assert.equal(d.verificado, true);
		assert.equal(d.ambito, 'nacional');
	});
}

test('el 16/11 convive con la Soberanía Nacional trasladada', () => {
	for (let y = 2024; y <= 2040; y++) {
		const nov = entradasDelAnio(y).filter((e) => e.fecha.startsWith(`${y}-11-`));
		assert.ok(nov.some((e) => e.tipo === 'feriado_trasladable'), `sin Soberanía en ${y}`);
		assert.ok(nov.some((e) => e.tipo === 'asueto'), `sin asueto en ${y}`);
	}
});
