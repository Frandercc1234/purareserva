import { expect, test } from '@playwright/test';
import { CLAVE, DUENO1, DUENO2, db, unico } from './helpers';

// Trigger de credenciales de la demo (migración 0008), contra la API HTTP real de Supabase
// Auth: dueno1 y dueno2 no cambian sus credenciales; todo lo demás sigue igual.
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== 'desktop',
    'Prueba de API: corre solo en desktop',
  );
});

const AUTH = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`;
const IDS: Record<string, string> = {
  [DUENO1]: '11111111-1111-1111-1111-111111111111',
  [DUENO2]: '22222222-2222-2222-2222-222222222222',
};

async function auth(
  metodo: string,
  ruta: string,
  cuerpo?: unknown,
  sesion?: string,
) {
  const res = await fetch(`${AUTH}${ruta}`, {
    method: metodo,
    headers: {
      apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      'content-type': 'application/json',
      ...(sesion ? { authorization: `Bearer ${sesion}` } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await res.text();
  return { status: res.status, json: texto ? JSON.parse(texto) : null };
}
const entrar = (email: string, password: string) =>
  auth('POST', '/token?grant_type=password', { email, password });

/**
 * El trigger rechazó el cambio. Según la versión, Auth traduce ese error de la base a 403
 * con su mensaje o a un 500 genérico. Otro código (401, 422, 429) sería otro motivo.
 */
function esperarRechazo(status?: number, mensaje?: string, cambio?: unknown) {
  expect([403, 500], JSON.stringify(cambio)).toContain(status);
  if (status === 403) expect(mensaje).toContain('Cuenta de demostración');
}

for (const email of [DUENO1, DUENO2]) {
  test(`${email}: entra, renueva y cierra sesión, pero no cambia sus credenciales`, async () => {
    const login = await entrar(email, CLAVE);
    expect(login.status).toBe(200);
    const renovada = await auth('POST', '/token?grant_type=refresh_token', {
      refresh_token: login.json.refresh_token,
    });
    expect(renovada.status).toBe(200);
    const sesion = renovada.json.access_token;

    // Con su propia sesión.
    for (const cambio of [
      { password: 'OtraClave123!' },
      { email: `${unico('robado')}@example.com` },
    ]) {
      const r = await auth('PUT', '/user', cambio, sesion);
      esperarRechazo(r.status, r.json?.message, cambio);
    }
    // Sin SMS configurado, Auth ya rechaza el teléfono antes de llegar a la base.
    const tel = await auth('PUT', '/user', { phone: '50688880000' }, sesion);
    expect(tel.status).toBeGreaterThanOrEqual(400);

    // Con la service role (API de administración) tampoco.
    for (const cambio of [
      { password: 'OtraClave123!' },
      { email: `${unico('robado')}@example.com` },
      { phone: '50688880000' },
    ]) {
      const { error } = await db.auth.admin.updateUserById(IDS[email], cambio);
      esperarRechazo(error?.status, error?.message, cambio);
    }

    // Otra columna de la misma cuenta sí se puede cambiar.
    const meta = await auth('PUT', '/user', { data: { prueba: 1 } }, sesion);
    expect(meta.status).toBe(200);
    await auth('PUT', '/user', { data: { prueba: null } }, sesion);

    const salir = await auth('POST', '/logout?scope=local', undefined, sesion);
    expect([200, 204]).toContain(salir.status);

    // Lo esencial: todo quedó como estaba.
    const { data } = await db.auth.admin.getUserById(IDS[email]);
    expect(data.user?.email).toBe(email);
    expect(data.user?.phone || null).toBeNull();
    expect(data.user?.new_email || null).toBeNull();
    const conOtra = await entrar(email, 'OtraClave123!');
    expect(conOtra.status).toBeGreaterThanOrEqual(400);
    expect(conOtra.json?.access_token).toBeUndefined();
    expect((await entrar(email, CLAVE)).status).toBe(200);
  });
}

test('otra cuenta se registra, cambia su contraseña y su correo, y entra', async () => {
  const email = `${unico('cuenta')}@example.com`;
  const nuevo = `${unico('cuenta-nueva')}@example.com`;
  const alta = await auth('POST', '/signup', {
    email,
    password: 'Primera123!',
  });
  expect(alta.status).toBe(200);
  const id = alta.json.user.id;
  try {
    const sesion = alta.json.access_token;
    const clave = await auth(
      'PUT',
      '/user',
      { password: 'Segunda123!' },
      sesion,
    );
    expect(clave.status).toBe(200);
    expect((await entrar(email, 'Segunda123!')).status).toBe(200);
    const { error } = await db.auth.admin.updateUserById(id, { email: nuevo });
    expect(error).toBeNull();
    expect((await entrar(nuevo, 'Segunda123!')).status).toBe(200);
  } finally {
    await db.auth.admin.deleteUser(id);
  }
});
