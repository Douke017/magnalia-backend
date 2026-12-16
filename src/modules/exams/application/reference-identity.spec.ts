import { readReferenceEntries } from './reference-identity.js';

it('preserves stored exercise IDs and derives the same legacy IDs by version and position', () => {
  const version = '00000000-0000-4000-8000-000000000001';
  const persisted = '00000000-0000-4000-8000-000000000002';
  const steps = [{ numero: 1, latex: 'x=1' }];
  const reference = readReferenceEntries(version, JSON.stringify([
    { ejercicio: '3', pasos: [] },
    { ejercicio: '3 (a)', pasos: steps, ejercicioId: persisted },
    { ejercicio: '3.b', pasos: steps, criterioResultado: { resultadoEsperado: 'x=2', puntajeMaximo: 0.006 } },
  ]));

  expect(reference.map(({ claveEjercicio, clavePadre }) => [claveEjercicio, clavePadre]))
    .toEqual([['3', null], ['3a', '3'], ['3b', '3']]);
  expect(reference[1]).toMatchObject({ ejercicioId: persisted, pasos: steps, criterioResultado: null });
  expect(reference[2]).toMatchObject({
    ejercicioId: '322a2802-a280-829e-8b71-5409a04651bc',
    criterioResultado: { resultadoEsperado: 'x=2', puntajeMaximo: 0.006 },
  });
});
