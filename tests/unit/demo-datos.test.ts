import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DIAS_DEMO,
  HORARIOS_DEMO,
  NEGOCIOS_DEMO,
  TOURS_DEMO,
} from '@/lib/demo/datos';

// La restauración diaria usa una copia de los datos del seed. Esta prueba arma las filas
// SQL desde la copia y las busca en seed.sql: si uno de los dos cambia, falla.
const compacto = (s: string) => s.replace(/\s+/g, '');
const seed = compacto(readFileSync('supabase/seed.sql', 'utf8'));
const fila = (valores: (string | number)[]) =>
  compacto(
    `(${valores.map((v) => (typeof v === 'number' ? v : `'${v}'`)).join(',')})`,
  );

describe('datos de la demo iguales a supabase/seed.sql', () => {
  it.each(NEGOCIOS_DEMO)('negocio $slug', (n) => {
    expect(seed).toContain(
      fila([
        n.id,
        n.owner_id,
        n.slug,
        n.nombre,
        n.descripcion_es,
        n.descripcion_en,
        n.email_contacto,
        n.whatsapp,
        n.deposito_pct,
        n.horas_cancelacion,
      ]),
    );
    expect(n.activo).toBe(true);
    expect(n.portada_url).toBeNull();
  });

  it.each(TOURS_DEMO)('tour $slug', (t) => {
    expect(seed).toContain(
      fila([
        t.id,
        t.negocio_id,
        t.slug,
        t.nombre_es,
        t.nombre_en,
        t.descripcion_es,
        t.descripcion_en,
        t.precio_cents,
        t.duracion_min,
        t.cupo_default,
        t.punto_encuentro,
        t.punto_encuentro_en,
        t.imagen_url,
      ]),
    );
    expect(t.activo).toBe(true);
  });

  it('horarios y cantidad de días', () => {
    const horarios = Object.entries(HORARIOS_DEMO).flatMap(([slug, horas]) =>
      horas.map((h) => fila([slug, h])),
    );
    expect(seed).toContain(`(values${horarios.join(',')})`);
    expect(seed).toContain(`generate_series(1,${DIAS_DEMO})`);
  });

  it('las credenciales protegidas (0008) son las de los dueños del seed', () => {
    const migracion = readFileSync(
      'supabase/migrations/0008_credenciales_demo.sql',
      'utf8',
    );
    const ids = migracion.match(/'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'/g);
    expect(ids).toEqual(NEGOCIOS_DEMO.map((n) => `'${n.owner_id}'`));
  });
});
