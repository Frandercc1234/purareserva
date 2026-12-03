import { expect, test, type APIResponse } from '@playwright/test';

// CORS de /api/movil/* y /api/asistente para la versión web de la app móvil. El servidor
// de pruebas corre con MOVIL_ORIGENES=http://localhost:8081 (playwright.config.ts).
// Son pruebas de API: corren solo en el proyecto desktop.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'Prueba de API: corre solo en desktop');
});

const PERMITIDO = 'http://localhost:8081';
const NO_PERMITIDO = 'https://otro-sitio.example';

/** Ninguna cabecera Access-Control-* en la respuesta. */
function sinCabecerasCors(res: APIResponse) {
  const cors = Object.keys(res.headers()).filter((h) =>
    h.startsWith('access-control-'),
  );
  expect(cors).toEqual([]);
}

const MOVIL = [
  {
    ruta: '/api/movil/reservas',
    // Entrada inválida: responde 400 sin tocar la base ni Stripe.
    cuerpo: { nombre: 'A' },
    status: 400,
  },
  {
    ruta: '/api/movil/reservas/consultar',
    cuerpo: { tokens: ['a'.repeat(43)] },
    status: 200,
  },
  {
    ruta: '/api/movil/reservas/cancelar',
    cuerpo: { token: 'a'.repeat(43) },
    status: 404,
  },
];

const ASISTENTE = {
  ruta: '/api/asistente',
  cuerpo: {
    locale: 'es',
    messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hola' }] }],
  },
  status: 200,
};

test.describe('comparación exacta de orígenes', () => {
  // Orígenes que se parecen al permitido pero no lo son: no deben recibir CORS.
  const PARECIDOS = [
    'http://localhost:8081.evil.com',
    'http://localhost:80810',
    'http://localhost:8081/',
    'http://LOCALHOST:8081',
    'https://localhost:8081',
    'null',
  ];
  const ruta = '/api/movil/reservas/consultar';

  test('un origen parecido al permitido no pasa el preflight ni recibe CORS en el POST', async ({
    request,
  }) => {
    for (const origin of PARECIDOS) {
      const preflight = await request.fetch(ruta, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      });
      expect(preflight.status(), origin).toBe(403);
      sinCabecerasCors(preflight);

      const post = await request.post(ruta, {
        data: { tokens: ['a'.repeat(43)] },
        headers: { origin },
      });
      expect(post.status(), origin).toBe(200);
      sinCabecerasCors(post);
    }
  });

  test('un preflight sin Origin devuelve 403 sin cabeceras CORS', async ({ request }) => {
    const res = await request.fetch(ruta, {
      method: 'OPTIONS',
      headers: { 'access-control-request-method': 'POST' },
    });
    expect(res.status()).toBe(403);
    sinCabecerasCors(res);
  });
});

for (const { ruta, cuerpo, status } of [...MOVIL, ASISTENTE]) {
  test.describe(ruta, () => {
    test('el preflight con un origen permitido devuelve 204 y lo permite', async ({
      request,
    }) => {
      const res = await request.fetch(ruta, {
        method: 'OPTIONS',
        headers: {
          origin: PERMITIDO,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      expect(res.status()).toBe(204);
      expect(res.headers()['access-control-allow-origin']).toBe(PERMITIDO);
      expect(res.headers()['access-control-allow-methods']).toBe('POST, OPTIONS');
      expect(res.headers()['access-control-allow-headers']).toBe('content-type');
      expect(res.headers()['access-control-max-age']).toBe('600');
    });

    test('el preflight con un origen no permitido devuelve 403 sin cabeceras CORS', async ({
      request,
    }) => {
      const res = await request.fetch(ruta, {
        method: 'OPTIONS',
        headers: {
          origin: NO_PERMITIDO,
          'access-control-request-method': 'POST',
        },
      });
      expect(res.status()).toBe(403);
      sinCabecerasCors(res);
    });

    test('un POST sin Origin (app nativa) funciona y no trae cabeceras CORS', async ({
      request,
    }) => {
      const res = await request.post(ruta, { data: cuerpo });
      expect(res.status()).toBe(status);
      sinCabecerasCors(res);
    });

    test('un POST desde el origen permitido trae Access-Control-Allow-Origin; desde otro, no', async ({
      request,
    }) => {
      const permitido = await request.post(ruta, {
        data: cuerpo,
        headers: { origin: PERMITIDO },
      });
      expect(permitido.status()).toBe(status);
      expect(permitido.headers()['access-control-allow-origin']).toBe(PERMITIDO);
      expect(permitido.headers()['vary']).toContain('Origin');

      const otro = await request.post(ruta, {
        data: cuerpo,
        headers: { origin: NO_PERMITIDO },
      });
      expect(otro.status()).toBe(status);
      sinCabecerasCors(otro);
    });
  });
}
