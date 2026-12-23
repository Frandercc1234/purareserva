import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { expect, test } from '@playwright/test';
import en from '../../messages/en.json';
import es from '../../messages/es.json';
import {
  CLAVE,
  DIA_MS,
  DUENO1,
  anon,
  crearSalida,
  db,
  irA,
  limpiar,
  unico,
} from './helpers';

// Límite diario de intentos de reserva (migración 0007). El servidor de pruebas corre con un
// tope alto (playwright.config.ts): cada prueba usa una IP propia y deja su contador ya
// cerca del tope, sin ningún atajo en el código de la app.
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== 'desktop',
    'No depende del tamaño de pantalla',
  );
});

const LIMITE_VISITANTE = 1000;
const LIMITE_GLOBAL = 100_000;
const CREAR = '/api/movil/reservas';

const hoyCR = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(
    new Date(),
  );
/** IP de documentación (2001:db8::/32), distinta en cada prueba. */
const ipNueva = () =>
  `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
const claveDe = (ip: string) =>
  createHash('sha256')
    .update(`${ip}${process.env.ASISTENTE_SALT}`)
    .digest('hex');

async function intentos(clave: string) {
  const { data } = await db
    .from('uso_reservas')
    .select('intentos')
    .eq('clave', clave)
    .eq('dia', hoyCR())
    .maybeSingle();
  return data?.intentos ?? null;
}
async function fijarIntentos(clave: string, n: number) {
  const { error } = await db
    .from('uso_reservas')
    .upsert({ clave, dia: hoyCR(), intentos: n });
  if (error) throw new Error(error.message);
}
const borrar = (...claves: string[]) =>
  db.from('uso_reservas').delete().in('clave', claves);

const datos = (salidaId: string, email: string) => ({
  salida_id: salidaId,
  nombre: 'Ana Mora',
  email,
  telefono: '+506 8888 7777',
  personas: 1,
  idioma: 'es',
});
async function reservasDe(email: string) {
  const { count } = await db
    .from('reservas')
    .select('*', { count: 'exact', head: true })
    .eq('email', email);
  return count;
}

test.describe('función registrar_intento_reserva', () => {
  const llamar = (clave: string, visitante: number, global: number, c = db) =>
    c.rpc('registrar_intento_reserva', {
      p_clave: clave,
      p_limite_visitante: visitante,
      p_limite_global: global,
    });

  test('pasan 10 intentos por visitante y el 11 no; el total también corta', async () => {
    const a = unico('a');
    const b = unico('b');
    try {
      for (let i = 0; i < 10; i++)
        expect((await llamar(a, 10, 1_000_000)).data).toBe(true);
      const total = (await intentos('__global__'))!;
      expect((await llamar(a, 10, 1_000_000)).data).toBe(false);
      // El rechazado no suma ni al visitante ni al total.
      expect(await intentos(a)).toBe(10);
      expect(await intentos('__global__')).toBe(total);

      // Queda un lugar en el total: lo toma b, y después nadie más.
      expect((await llamar(b, 10, total + 1)).data).toBe(true);
      expect((await llamar(b, 10, total + 1)).data).toBe(false);
      expect(await intentos(b)).toBe(1);
    } finally {
      await borrar(a, b);
    }
  });

  test('20 intentos a la vez con tope 10: pasan exactamente 10', async () => {
    const clave = unico('paralelo');
    try {
      const r = await Promise.all(
        Array.from({ length: 20 }, () => llamar(clave, 10, 1_000_000)),
      );
      expect(r.map((x) => x.error)).toEqual(Array(20).fill(null));
      expect(r.filter((x) => x.data === true)).toHaveLength(10);
      expect(await intentos(clave)).toBe(10);
    } finally {
      await borrar(clave);
    }
  });

  test('anon y un dueño con sesión no pueden ejecutarla ni tocar la tabla', async () => {
    const dueno = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } },
    );
    const sesion = await dueno.auth.signInWithPassword({
      email: DUENO1,
      password: CLAVE,
    });
    expect(sesion.error).toBeNull();
    const clave = unico('intruso');
    await fijarIntentos(clave, 5);
    try {
      for (const c of [anon, dueno]) {
        // 42501: permiso denegado.
        expect((await llamar(clave, 10, 1_000_000, c)).error?.code).toBe(
          '42501',
        );
        const tabla = c.from('uso_reservas');
        expect((await tabla.select('*')).error?.code).toBe('42501');
        expect((await tabla.insert({ clave: unico('x') })).error?.code).toBe(
          '42501',
        );
        expect(
          (await tabla.update({ intentos: 0 }).eq('clave', clave)).error?.code,
        ).toBe('42501');
        expect((await tabla.delete().eq('clave', clave)).error?.code).toBe(
          '42501',
        );
      }
      expect(await intentos(clave)).toBe(5);
    } finally {
      await borrar(clave);
    }
  });
});

test.describe('POST /api/movil/reservas', () => {
  test('cuenta los intentos válidos aunque no se cree la reserva, y no los inválidos', async ({
    request,
  }) => {
    const ip = ipNueva();
    const headers = { 'x-forwarded-for': ip };
    try {
      const malo = await request.post(CREAR, {
        headers,
        data: { ...datos(crypto.randomUUID(), 'no-es-un-correo') },
      });
      expect(malo.status()).toBe(400);
      expect(await intentos(claveDe(ip))).toBeNull();

      const valido = await request.post(CREAR, {
        headers,
        data: datos(crypto.randomUUID(), `${unico('limite')}@example.com`),
      });
      expect(valido.status()).toBe(404);
      expect(await intentos(claveDe(ip))).toBe(1);
    } finally {
      await borrar(claveDe(ip));
    }
  });

  test('al llegar al tope responde 429 LIMITE, no crea la reserva y otra IP sigue', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 5 });
    const email = `${unico('limite')}@example.com`;
    const ip = ipNueva();
    const otra = ipNueva();
    await fijarIntentos(claveDe(ip), LIMITE_VISITANTE - 1);
    try {
      const ultimo = await request.post(CREAR, {
        headers: { 'x-forwarded-for': ip },
        data: datos(crypto.randomUUID(), email),
      });
      expect(ultimo.status()).toBe(404);

      const pasado = await request.post(CREAR, {
        headers: { 'x-forwarded-for': ip },
        data: datos(salidaId, email),
      });
      expect(pasado.status()).toBe(429);
      expect(await pasado.json()).toEqual({ error: 'LIMITE' });
      expect(await reservasDe(email)).toBe(0);

      const ajeno = await request.post(CREAR, {
        headers: { 'x-forwarded-for': otra },
        data: datos(crypto.randomUUID(), email),
      });
      expect(ajeno.status()).toBe(404);
    } finally {
      await borrar(claveDe(ip), claveDe(otra));
      await limpiar({ salidaIds: [salidaId] });
    }
  });

  test('con el total del día agotado también responde 429 y no crea nada', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 5 });
    const email = `${unico('limite-total')}@example.com`;
    const ip = ipNueva();
    const antes = (await intentos('__global__')) ?? 0;
    await fijarIntentos('__global__', LIMITE_GLOBAL);
    try {
      const res = await request.post(CREAR, {
        headers: { 'x-forwarded-for': ip },
        data: datos(salidaId, email),
      });
      expect(res.status()).toBe(429);
      expect(await res.json()).toEqual({ error: 'LIMITE' });
      expect(await reservasDe(email)).toBe(0);
    } finally {
      await fijarIntentos('__global__', antes);
      await borrar(claveDe(ip));
      await limpiar({ salidaIds: [salidaId] });
    }
  });
});

for (const [idioma, textos] of [
  ['es', es.Reserva],
  ['en', en.Reserva],
] as const) {
  test(`el formulario web (${idioma}) muestra el límite y no crea la reserva`, async ({
    page,
  }) => {
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 5 });
    const email = `${unico('limite-web')}@example.com`;
    const ip = ipNueva();
    await fijarIntentos(claveDe(ip), LIMITE_VISITANTE);
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
    try {
      await irA(
        page,
        `/${idioma}/aventuras-rincon/canopy-rincon?salida=${salidaId}`,
      );
      await page.getByLabel(textos.nombre).fill('Ana Mora');
      await page.getByLabel(textos.email).fill(email);
      await page.getByLabel(textos.telefono).fill('+506 8888 7777');
      await page
        .getByRole('button', { name: textos.pagar.replace(' {monto}', '') })
        .click();
      await expect(
        page.getByRole('alert').filter({ hasText: textos.errores.LIMITE }),
      ).toBeVisible();
      expect(await reservasDe(email)).toBe(0);
      expect(await intentos(claveDe(ip))).toBe(LIMITE_VISITANTE);
    } finally {
      await borrar(claveDe(ip));
      await limpiar({ salidaIds: [salidaId] });
    }
  });
}
