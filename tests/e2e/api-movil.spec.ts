import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  DIA_MS,
  HORA_MS,
  cobroDePrueba,
  crearReserva,
  crearSalida,
  db,
  estadoDeReserva,
  limpiar,
  stripe,
  unico,
} from './helpers';

// Rutas /api/movil/reservas que usa la app móvil. Son pruebas de API: no dependen del
// tamaño de pantalla, así que corren solo en el proyecto desktop (y no duplican los
// cobros y reembolsos de prueba en Stripe).
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'Prueba de API: corre solo en desktop');
});

// Solo dos pruebas necesitan Stripe (crear la sesión de pago y reembolsar). Sin una
// clave de prueba se saltan; las de validación y de tokens corren siempre.
const HAY_STRIPE = Boolean(process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'));
const SIN_STRIPE = 'Necesita STRIPE_SECRET_KEY de prueba (sk_test_)';

const CREAR = '/api/movil/reservas';
const CONSULTAR = '/api/movil/reservas/consultar';
const CANCELAR = '/api/movil/reservas/cancelar';

/** Formato correcto (43 caracteres base64url) pero que no es de ninguna reserva. */
const TOKEN_INEXISTENTE = 'a'.repeat(43);

/** Campos que la app nunca debe recibir. */
const PROHIBIDOS = [
  'email',
  'telefono',
  'token_hash',
  'stripe_session_id',
  'stripe_payment_intent',
];

function datosValidos(salidaId: string, email: string) {
  return {
    salida_id: salidaId,
    nombre: 'Ana Mora',
    email,
    telefono: '+506 8888 7777',
    personas: 2,
    idioma: 'es',
  };
}

/** Manda un cuerpo que no es JSON válido. */
function postTextoRoto(request: APIRequestContext, url: string) {
  return request.post(url, {
    headers: { 'content-type': 'application/json' },
    data: '{"tokens": [no es json',
  });
}

async function reservasDelEmail(email: string) {
  const { data } = await db
    .from('reservas')
    .select('id, estado')
    .eq('email', email);
  return data ?? [];
}

/** Todas las claves de un objeto JSON, a cualquier profundidad. */
function clavesDe(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.flatMap(clavesDe);
  if (valor && typeof valor === 'object') {
    return Object.entries(valor).flatMap(([k, v]) => [k, ...clavesDe(v)]);
  }
  return [];
}

test.describe('POST /api/movil/reservas', () => {
  test('con datos válidos devuelve token y url de Stripe, y la reserva queda pendiente de pago', async ({
    request,
  }) => {
    test.skip(!HAY_STRIPE, SIN_STRIPE);
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 5 });
    const email = `${unico('movil-crear')}@example.com`;
    try {
      const res = await request.post(CREAR, { data: datosValidos(salidaId, email) });
      expect(res.status()).toBe(200);
      const cuerpo = await res.json();
      expect(cuerpo.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(cuerpo.url_pago).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      expect(Date.parse(cuerpo.expira_en)).toBeGreaterThan(Date.now());

      const reservas = await reservasDelEmail(email);
      expect(reservas).toHaveLength(1);
      expect(reservas[0].estado).toBe('pendiente_pago');
    } finally {
      const reservas = await reservasDelEmail(email);
      await limpiar({ reservaIds: reservas.map((r) => r.id), salidaIds: [salidaId] });
    }
  });

  test('con datos inválidos devuelve 400 con campos y no crea nada', async ({ request }) => {
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 5 });
    const email = `${unico('movil-invalido')}@example.com`;
    try {
      const res = await request.post(CREAR, {
        data: { ...datosValidos(salidaId, email), nombre: 'A', telefono: 'abc', personas: 0 },
      });
      expect(res.status()).toBe(400);
      const cuerpo = await res.json();
      expect(cuerpo.error).toBe('VALIDACION');
      expect(Object.keys(cuerpo.campos)).toEqual(
        expect.arrayContaining(['nombre', 'telefono', 'personas']),
      );
      expect(await reservasDelEmail(email)).toHaveLength(0);
    } finally {
      await limpiar({ salidaIds: [salidaId] });
    }
  });

  test('un cuerpo que no es JSON devuelve 400, no 500', async ({ request }) => {
    const res = await postTextoRoto(request, CREAR);
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toBe('VALIDACION');
  });

  test('pedir más personas que el cupo devuelve 409 SIN_CUPO', async ({ request }) => {
    const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 2 });
    const email = `${unico('movil-sincupo')}@example.com`;
    try {
      const res = await request.post(CREAR, {
        data: { ...datosValidos(salidaId, email), personas: 3 },
      });
      expect(res.status()).toBe(409);
      expect(await res.json()).toEqual({ error: 'SIN_CUPO' });
      expect(await reservasDelEmail(email)).toHaveLength(0);
    } finally {
      await limpiar({ salidaIds: [salidaId] });
    }
  });

  test('una salida que no existe devuelve 404 SALIDA_NO_EXISTE', async ({ request }) => {
    const res = await request.post(CREAR, {
      data: datosValidos(crypto.randomUUID(), `${unico('movil-noexiste')}@example.com`),
    });
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: 'SALIDA_NO_EXISTE' });
  });
});

test.describe('POST /api/movil/reservas/consultar', () => {
  test('con un token válido devuelve solo esa reserva y sin datos privados', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    const r = await crearReserva({ salidaId, nombre: 'Consulta Uno', personas: 2 });
    try {
      const res = await request.post(CONSULTAR, { data: { tokens: [r.token] } });
      expect(res.status()).toBe(200);
      const { reservas } = await res.json();
      expect(reservas).toHaveLength(1);
      expect(reservas[0]).toMatchObject({
        token: r.token,
        estado: 'confirmada',
        nombre: 'Consulta Uno',
        personas: 2,
        tour: { slug: 'canopy-rincon' },
        negocio: { slug: 'aventuras-rincon' },
        puede_cancelar: true,
        reembolso_si_cancela: true,
      });
      const claves = clavesDe(reservas);
      for (const prohibido of PROHIBIDOS) expect(claves).not.toContain(prohibido);
    } finally {
      await limpiar({ reservaIds: [r.id], salidaIds: [salidaId] });
    }
  });

  test('un token con formato correcto que no existe devuelve una lista vacía', async ({
    request,
  }) => {
    const res = await request.post(CONSULTAR, { data: { tokens: [TOKEN_INEXISTENTE] } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ reservas: [] });
  });

  test('tokens mal formados, lista vacía, más de 20 o cuerpo que no es JSON devuelven 400', async ({
    request,
  }) => {
    const malos = [
      { tokens: ['corto'] },
      { tokens: ['a'.repeat(42) + '!'] },
      { tokens: [] },
      { tokens: Array.from({ length: 21 }, () => TOKEN_INEXISTENTE) },
      { token: TOKEN_INEXISTENTE },
      [TOKEN_INEXISTENTE],
    ];
    for (const data of malos) {
      const res = await request.post(CONSULTAR, { data });
      expect(res.status(), JSON.stringify(data).slice(0, 60)).toBe(400);
      expect(await res.json()).toEqual({ error: 'VALIDACION' });
    }
    const roto = await postTextoRoto(request, CONSULTAR);
    expect(roto.status()).toBe(400);
    expect(await roto.json()).toEqual({ error: 'VALIDACION' });
  });

  test('con el token de A no se ve la reserva B', async ({ request }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    const a = await crearReserva({ salidaId, nombre: 'Reserva A' });
    const b = await crearReserva({ salidaId, nombre: 'Reserva B' });
    try {
      const res = await request.post(CONSULTAR, {
        data: { tokens: [a.token, TOKEN_INEXISTENTE] },
      });
      expect(res.status()).toBe(200);
      const { reservas } = await res.json();
      expect(reservas.map((x: { nombre: string }) => x.nombre)).toEqual(['Reserva A']);
      expect(JSON.stringify(reservas)).not.toContain(b.token);
    } finally {
      await limpiar({ reservaIds: [a.id, b.id], salidaIds: [salidaId] });
    }
  });
});

test.describe('POST /api/movil/reservas/cancelar', () => {
  test('un token que no existe devuelve 404 y no cambia ninguna reserva', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    const testigo = await crearReserva({ salidaId });
    try {
      const res = await request.post(CANCELAR, { data: { token: TOKEN_INEXISTENTE } });
      expect(res.status()).toBe(404);
      expect(await res.json()).toEqual({ error: 'RESERVA_NO_EXISTE' });
      expect((await estadoDeReserva(testigo.id))?.estado).toBe('confirmada');
    } finally {
      await limpiar({ reservaIds: [testigo.id], salidaIds: [salidaId] });
    }
  });

  test('entrada inválida o cuerpo que no es JSON devuelven 400 sin tocar la base', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    const testigo = await crearReserva({ salidaId });
    try {
      // Un token que no cumple el formato no llega a buscarse, aunque se parezca al real.
      const malos = [
        { token: testigo.token.slice(0, 42) },
        { token: `${testigo.token} ` },
        { token: '' },
        { tokens: [testigo.token] },
        {},
      ];
      for (const data of malos) {
        const res = await request.post(CANCELAR, { data });
        expect(res.status(), JSON.stringify(data).slice(0, 60)).toBe(400);
        expect(await res.json()).toEqual({ error: 'VALIDACION' });
      }
      const roto = await postTextoRoto(request, CANCELAR);
      expect(roto.status()).toBe(400);
      expect(await roto.json()).toEqual({ error: 'VALIDACION' });
      expect((await estadoDeReserva(testigo.id))?.estado).toBe('confirmada');
    } finally {
      await limpiar({ reservaIds: [testigo.id], salidaIds: [salidaId] });
    }
  });

  test('con dos reservas confirmadas, cancelar con el token de A deja B confirmada', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    // Fuera de plazo no hay reembolso: la prueba no depende de Stripe.
    const salidaCercana = await crearSalida({ enMs: 10 * HORA_MS });
    const a = await crearReserva({
      salidaId: salidaCercana,
      email: `delivered+${unico('movil-a')}@resend.dev`,
    });
    const b = await crearReserva({ salidaId });
    try {
      const res = await request.post(CANCELAR, { data: { token: a.token } });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ estado: 'cancelada', reembolso: false });
      expect((await estadoDeReserva(a.id))?.estado).toBe('cancelada');
      expect((await estadoDeReserva(b.id))?.estado).toBe('confirmada');
    } finally {
      await limpiar({ reservaIds: [a.id, b.id], salidaIds: [salidaId, salidaCercana] });
    }
  });

  test('un token casi igual al de otra reserva responde igual que uno inexistente', async ({
    request,
  }) => {
    const salidaId = await crearSalida({ enMs: 3 * DIA_MS });
    const b = await crearReserva({ salidaId, nombre: 'Reserva B' });
    // Mismo formato, un carácter distinto: no es el token de B.
    const ultimo = b.token.at(-1) === 'A' ? 'B' : 'A';
    const casi = b.token.slice(0, 42) + ultimo;
    try {
      for (const url of [CONSULTAR, CANCELAR]) {
        const cuerpo = (token: string) =>
          url === CONSULTAR ? { tokens: [token] } : { token };
        const ajeno = await request.post(url, { data: cuerpo(casi) });
        const inexistente = await request.post(url, { data: cuerpo(TOKEN_INEXISTENTE) });
        expect(ajeno.status(), url).toBe(inexistente.status());
        expect(await ajeno.text(), url).toBe(await inexistente.text());
      }
      expect((await estadoDeReserva(b.id))?.estado).toBe('confirmada');
    } finally {
      await limpiar({ reservaIds: [b.id], salidaIds: [salidaId] });
    }
  });

  // El negocio 1 del seed permite cancelar con reembolso hasta 24 horas antes.
  test('antes del límite reembolsa el depósito en Stripe', async ({ request }) => {
    test.skip(!HAY_STRIPE, SIN_STRIPE);
    const salidaLejana = await crearSalida({ enMs: 3 * DIA_MS });
    const pi = await cobroDePrueba(3900);
    const r = await crearReserva({
      salidaId: salidaLejana,
      email: `delivered+${unico('movil-reembolso')}@resend.dev`,
      paymentIntent: pi,
    });
    try {
      const res = await request.post(CANCELAR, { data: { token: r.token } });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ estado: 'reembolsada', reembolso: true });
      expect((await estadoDeReserva(r.id))?.estado).toBe('reembolsada');
      const reembolsos = await stripe.refunds.list({ payment_intent: pi });
      expect(reembolsos.data).toHaveLength(1);
      expect(reembolsos.data[0]).toMatchObject({ amount: 3900, status: 'succeeded' });
    } finally {
      await limpiar({ reservaIds: [r.id], salidaIds: [salidaLejana] });
    }
  });

  test('después del límite cancela sin reembolso', async ({ request }) => {
    const salidaCercana = await crearSalida({ enMs: 10 * HORA_MS });
    const r = await crearReserva({
      salidaId: salidaCercana,
      email: `delivered+${unico('movil-sinreembolso')}@resend.dev`,
    });
    try {
      const res = await request.post(CANCELAR, { data: { token: r.token } });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ estado: 'cancelada', reembolso: false });
      expect((await estadoDeReserva(r.id))?.estado).toBe('cancelada');
    } finally {
      await limpiar({ reservaIds: [r.id], salidaIds: [salidaCercana] });
    }
  });

  test('cancelar dos veces la misma reserva: la segunda devuelve 409 NO_CANCELABLE', async ({
    request,
  }) => {
    const salidaCercana = await crearSalida({ enMs: 10 * HORA_MS });
    const r = await crearReserva({
      salidaId: salidaCercana,
      email: `delivered+${unico('movil-doble')}@resend.dev`,
    });
    try {
      const primera = await request.post(CANCELAR, { data: { token: r.token } });
      expect(primera.status()).toBe(200);
      const segunda = await request.post(CANCELAR, { data: { token: r.token } });
      expect(segunda.status()).toBe(409);
      expect(await segunda.json()).toEqual({ error: 'NO_CANCELABLE' });
      expect((await estadoDeReserva(r.id))?.estado).toBe('cancelada');
    } finally {
      await limpiar({ reservaIds: [r.id], salidaIds: [salidaCercana] });
    }
  });
});
