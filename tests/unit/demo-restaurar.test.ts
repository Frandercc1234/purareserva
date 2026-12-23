import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { ANONIMO, NEGOCIOS_DEMO, TOURS_DEMO } from '@/lib/demo/datos';
import { fueraDeHorario, restaurarDemo } from '@/lib/demo/restaurar';
import type { Database } from '@/types/database';

describe('fueraDeHorario', () => {
  it('reconoce las horas del seed en hora de Costa Rica (UTC-6)', () => {
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T14:00:00+00:00')).toBe(
      false,
    );
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T16:30:00Z')).toBe(false);
    // 16:30 en Costa Rica, del lado de las 22:30 UTC.
    expect(fueraDeHorario('catamaran-atardecer', '2026-12-31T22:30:00Z')).toBe(
      false,
    );
  });

  it('otra hora, el horario de otro tour o unos segundos de más quedan fuera', () => {
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T23:15:00Z')).toBe(true);
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T15:00:00Z')).toBe(true);
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T14:00:01Z')).toBe(true);
    // 08:00 UTC no son las 08:00 de Costa Rica.
    expect(fueraDeHorario('canopy-rincon', '2026-12-26T08:00:00Z')).toBe(true);
    // De noche en Costa Rica ya es otro día en UTC.
    expect(fueraDeHorario('canopy-rincon', '2026-12-27T03:00:00Z')).toBe(true);
  });
});

// Carreras y orden: se simulan las respuestas de la API y se miran los pedidos que salen.
describe('orden y reservas que entran a mitad de la tarea', () => {
  type Pedido = { metodo: string; tabla: string; url: URL; cuerpo: unknown };
  const [CANOPY] = TOURS_DEMO;
  const ahora = new Date('2026-12-23T12:00:00Z');

  /** Corre la tarea con la demo al día, salvo lo que devuelva `responder`. */
  async function correr(responder: (p: Pedido) => unknown[] | undefined) {
    const pedidos: Pedido[] = [];
    const db = createClient<Database>('http://base.test', 'clave', {
      auth: { persistSession: false },
      global: {
        fetch: async (entrada, init) => {
          const url = new URL(String(entrada));
          const p: Pedido = {
            metodo: init?.method ?? 'GET',
            tabla: url.pathname.split('/').at(-1)!,
            url,
            cuerpo: init?.body ? JSON.parse(String(init.body)) : undefined,
          };
          pedidos.push(p);
          const base = { negocios: NEGOCIOS_DEMO, tours: [] as unknown[] };
          const filas =
            responder(p) ??
            (p.metodo === 'GET' ? base[p.tabla as keyof typeof base] : []) ??
            [];
          return new Response(
            p.metodo === 'HEAD' ? null : JSON.stringify(filas),
            {
              headers: {
                'content-type': 'application/json',
                'content-range': '*/0',
              },
            },
          );
        },
      },
    });
    const resultado = await restaurarDemo({ simular: false, ahora, db });
    expect(resultado.errores).toEqual([]);
    return { resultado, pedidos };
  }
  const salida = (inicia_en: string, cupo: number) => ({
    id: 'salida-1',
    negocio_id: CANOPY.negocio_id,
    estado: 'programada',
    inicia_en,
    cupo,
    reservas: [],
  });
  const esDeCanopy = (p: Pedido) =>
    p.metodo === 'GET' &&
    p.tabla === 'salidas' &&
    p.url.searchParams.get('tour_id') === `eq.${CANOPY.id}`;

  it('anonimiza antes de leer tours y salidas, y lo informa al final', async () => {
    const { resultado, pedidos } = await correr((p) =>
      p.metodo === 'GET' && p.tabla === 'reservas'
        ? [{ id: 'r1', estado: 'confirmada' }]
        : undefined,
    );
    const anonimizar = pedidos.findIndex(
      (p) => p.metodo === 'PATCH' && p.tabla === 'reservas',
    );
    expect(pedidos[anonimizar].cuerpo).toEqual(ANONIMO);
    expect(anonimizar).toBeLessThan(
      pedidos.findIndex((p) => ['tours', 'salidas'].includes(p.tabla)),
    );
    expect(resultado.cambios.at(-1)).toMatchObject({
      accion: 'anonimizar',
      filas: 1,
    });
  });

  it.each([
    { ocupados: 50, cupos: [12, 200] },
    { ocupados: null, cupos: [12] },
  ])(
    'al restaurar el cupo no baja de lo ocupado ($ocupados)',
    async ({ ocupados, cupos }) => {
      const { pedidos } = await correr((p) => {
        if (esDeCanopy(p))
          return p.url.searchParams.get('inicia_en')!.startsWith('in.')
            ? [salida('2026-12-26T14:00:00Z', 200)]
            : [];
        if (p.tabla === 'salidas_ocupacion')
          return ocupados ? [{ id: 'salida-1', ocupados }] : [];
      });
      const cambios = pedidos.filter(
        (p) => p.metodo === 'PATCH' && p.tabla === 'salidas',
      );
      expect(cambios.map((p) => (p.cuerpo as { cupo: number }).cupo)).toEqual(
        cupos,
      );
      for (const p of cambios)
        expect(p.url.searchParams.get('negocio_id')).toBe(
          `eq.${CANOPY.negocio_id}`,
        );
    },
  );

  it('vuelve a programar la salida que recibió una reserva mientras se cancelaba', async () => {
    const { pedidos } = await correr((p) => {
      if (!p.url.searchParams.get('select')?.includes('reservas!inner'))
        return esDeCanopy(p) &&
          p.url.searchParams.get('inicia_en')!.startsWith('gt.')
          ? [salida('2026-12-26T23:15:00Z', 5)]
          : undefined;
      return [{ id: 'salida-1' }];
    });
    const cambios = pedidos.filter(
      (p) => p.metodo === 'PATCH' && p.tabla === 'salidas',
    );
    expect(cambios.map((p) => p.cuerpo)).toEqual([
      { estado: 'cancelada' },
      { estado: 'programada' },
    ]);
  });
});

describe('datos anonimizados', () => {
  it('cumplen los checks de la tabla reservas (0001)', () => {
    const sql = readFileSync('supabase/migrations/0001_init.sql', 'utf8');
    const reservas = sql.slice(sql.indexOf('create table reservas'));
    const patron = (campo: string) =>
      new RegExp(
        reservas.match(new RegExp(`check \\(${campo} ~\\*? '([^']+)'\\)`))![1],
        'i',
      );
    expect(ANONIMO.email).toMatch(patron('email'));
    expect(ANONIMO.telefono).toMatch(patron('telefono'));
    expect(ANONIMO.nombre.length).toBeGreaterThanOrEqual(2);
    // Dominio reservado (RFC 2606): nunca recibe correo.
    expect(ANONIMO.email).toMatch(/\.invalid$/);
  });
});
