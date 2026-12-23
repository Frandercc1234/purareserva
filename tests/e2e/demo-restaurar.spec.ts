import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  ANONIMO,
  DIAS_DEMO,
  HORARIOS_DEMO,
  NEGOCIOS_DEMO,
  TOURS_DEMO,
} from '../../src/lib/demo/datos';
import type { ResultadoDemo } from '../../src/lib/demo/restaurar';
import { aFechaCR } from '../../src/lib/salidas';
import {
  DIA_MS,
  HORA_MS,
  NEGOCIO1,
  TOUR_CANOPY,
  crearReserva,
  crearSalida,
  db,
  limpiar,
  unico,
} from './helpers';

// Tarea diaria que restaura la demo. Deja la demo en mal estado adrede y la restaura.
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== 'desktop',
    'Prueba de API: corre solo en desktop',
  );
});

const RUTA = '/api/demo/restaurar';
const TOUR_TERMALES = 'bbbbbbbb-0000-0000-0000-000000000002';
const TOUR_SNORKEL = 'bbbbbbbb-0000-0000-0000-000000000004';
const NEGOCIO2 = 'aaaaaaaa-0000-0000-0000-000000000002';
const IDS_TOURS = TOURS_DEMO.map((t) => t.id);

async function correr(request: APIRequestContext, consulta = '') {
  const res = await request.get(`${RUTA}${consulta}`, {
    headers: { authorization: 'Bearer cron-solo-para-pruebas' },
  });
  const cuerpo = (await res.json()) as ResultadoDemo;
  expect(cuerpo.errores).toEqual([]);
  expect(res.status()).toBe(200);
  return cuerpo;
}

/** Contenido de las tablas que la tarea podría tocar, para comparar antes y después. */
async function foto() {
  const [negocios, tours, salidas, reservas, asistente, uso] =
    await Promise.all([
      db.from('negocios').select('*').order('id'),
      db.from('tours').select('*').order('id'),
      db.from('salidas').select('*').order('id'),
      db.from('reservas').select('*').order('id'),
      db.from('uso_asistente').select('*').order('dia').order('clave'),
      db.from('uso_reservas').select('*').order('dia').order('clave'),
    ]);
  const partes = { negocios, tours, salidas, reservas, asistente, uso };
  for (const p of Object.values(partes)) expect(p.error).toBeNull();
  return Object.fromEntries(
    Object.entries(partes).map(([k, v]) => [k, v.data]),
  );
}

/** Fecha (AAAA-MM-DD) en Costa Rica dentro de `dias` días. */
const fechaCR = (dias: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(
    new Date(Date.now() + dias * DIA_MS),
  );

/** Salida del horario del seed, dentro de `dias` días (hora de Costa Rica). */
async function salidaDelSeed(tourId: string, dias: number, hora: string) {
  const { data, error } = await db
    .from('salidas')
    .select('id, inicia_en, cupo, estado')
    .eq('tour_id', tourId)
    .eq('inicia_en', aFechaCR(fechaCR(dias), hora).toISOString())
    .single();
  if (error) throw new Error(error.message);
  return data;
}

test('sin secreto o con uno malo responde 401', async ({ request }) => {
  for (const headers of [{}, { authorization: 'Bearer otro' }] as Record<
    string,
    string
  >[]) {
    const res = await request.get(RUTA, { headers });
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: 'NO_AUTORIZADO' });
  }
});

test('simula sin escribir, restaura la demo, y la segunda vez no cambia nada', async ({
  request,
}) => {
  // Punto de partida: la demo al día.
  await correr(request);

  // Un negocio ajeno, con un tour inactivo y una salida cancelada: no se debe tocar.
  const { data: usuario } = await db.auth.admin.createUser({
    email: `${unico('ajeno')}@example.com`,
    password: 'Ajeno1234!',
    email_confirm: true,
  });
  const ajeno = crypto.randomUUID();
  const tourAjeno = crypto.randomUUID();
  const tourExtra = crypto.randomUUID();
  const reservaIds: string[] = [];
  const salidaIds: string[] = [];
  try {
    await db.from('negocios').insert({
      id: ajeno,
      owner_id: usuario.user!.id,
      slug: unico('ajeno'),
      nombre: 'Negocio ajeno',
      email_contacto: 'ajeno@example.com',
    });
    const tourBase = {
      nombre_es: 'Tour extra',
      nombre_en: 'Extra tour',
      precio_cents: 1000,
      duracion_min: 60,
      cupo_default: 5,
    };
    await db.from('tours').insert({
      ...tourBase,
      id: tourAjeno,
      negocio_id: ajeno,
      slug: 'canopy-rincon',
      activo: true,
    });
    await db.from('salidas').insert({
      tour_id: tourAjeno,
      negocio_id: ajeno,
      inicia_en: new Date(Date.now() + 2 * DIA_MS).toISOString(),
      cupo: 3,
      estado: 'cancelada',
    });

    // Mal estado: textos, precio, slugs cruzados, un slug tomado por un tour agregado,
    // salidas borradas, canceladas y con otro cupo, y salidas a otra hora.
    const conReserva = await salidaDelSeed(TOUR_CANOPY, 3, '08:00');
    reservaIds.push((await crearReserva({ salidaId: conReserva.id })).id);
    await db
      .from('salidas')
      .update({ estado: 'cancelada', cupo: 7 })
      .eq('id', conReserva.id);
    const cancelada = await salidaDelSeed(TOUR_CANOPY, 4, '10:30');
    await db
      .from('salidas')
      .update({ estado: 'cancelada' })
      .eq('id', cancelada.id);
    const otroCupo = await salidaDelSeed(TOUR_SNORKEL, 5, '08:00');
    await db.from('salidas').update({ cupo: 1 }).eq('id', otroCupo.id);
    const borrada = await salidaDelSeed(TOUR_TERMALES, 6, '09:00');
    await db.from('salidas').delete().eq('id', borrada.id);
    // A otra hora: una sin reservas (se cancela) y otra con reserva (solo se informa).
    const extraLibre = await crearSalida({ enMs: 3 * DIA_MS });
    const extraReservada = await crearSalida({ enMs: 20 * DIA_MS });
    salidaIds.push(extraLibre, extraReservada);
    reservaIds.push(
      (
        await crearReserva({
          salidaId: extraReservada,
          estado: 'pendiente_pago',
        })
      ).id,
    );

    await db
      .from('negocios')
      .update({ slug: 'cambiado-temporal' })
      .eq('id', NEGOCIO1);
    await db
      .from('negocios')
      .update({ slug: 'aventuras-rincon', activo: false })
      .eq('id', NEGOCIO2);
    await db
      .from('negocios')
      .update({
        slug: 'mar-y-sol-tamarindo',
        nombre: 'Hackeado',
        portada_url: 'https://example.com/portada.jpg',
      })
      .eq('id', NEGOCIO1);
    await db
      .from('tours')
      .update({ slug: 'otro', precio_cents: 100, imagen_url: null })
      .eq('id', TOUR_CANOPY);
    await db.from('tours').insert({
      ...tourBase,
      id: tourExtra,
      negocio_id: NEGOCIO1,
      slug: 'canopy-rincon',
    });
    // Sus salidas también cuentan como fuera de horario.
    const deExtraLibre = await crearSalida({
      tourId: tourExtra,
      enMs: 4 * DIA_MS,
    });
    const deExtraReservada = await crearSalida({
      tourId: tourExtra,
      enMs: 5 * DIA_MS,
    });
    salidaIds.push(deExtraLibre, deExtraReservada);
    reservaIds.push((await crearReserva({ salidaId: deExtraReservada })).id);
    for (const tabla of ['uso_asistente', 'uso_reservas'])
      await db.from(tabla).insert({ clave: 'vieja', dia: '2020-01-01' });

    const antes = await foto();
    const simulacion = await correr(request, '?simular=1');
    expect(simulacion.simulacion).toBe(true);
    expect(await foto()).toEqual(antes);

    // La corrida real hace lo mismo que anunció la simulación.
    const real = await correr(request);
    expect(real.simulacion).toBe(false);
    expect(real.cambios).toEqual(simulacion.cambios);

    const despues = await foto();
    const { data: negocios } = await db
      .from('negocios')
      .select('*')
      .in('id', [NEGOCIO1, NEGOCIO2])
      .order('id');
    expect(negocios).toMatchObject(NEGOCIOS_DEMO);
    expect(negocios!.map((n) => n.owner_id)).toEqual([
      '11111111-1111-1111-1111-111111111111',
      '22222222-2222-2222-2222-222222222222',
    ]);
    const { data: tours } = await db
      .from('tours')
      .select('*')
      .in('id', IDS_TOURS)
      .order('id');
    expect(tours).toMatchObject(TOURS_DEMO);

    const { data: extra } = await db
      .from('tours')
      .select('activo, nombre_es')
      .eq('id', tourExtra)
      .single();
    expect(extra).toEqual({ activo: false, nombre_es: 'Tour extra' });

    // Salidas: todas las del seed, una sola vez cada una.
    for (const tour of TOURS_DEMO) {
      for (const hora of HORARIOS_DEMO[tour.slug]) {
        for (let d = 1; d <= DIAS_DEMO; d++) {
          const s = await salidaDelSeed(tour.id, d, hora);
          if (s.id === conReserva.id) continue;
          expect(s).toMatchObject({
            estado: 'programada',
            cupo: tour.cupo_default,
          });
        }
      }
    }
    // Restauradas en su misma fila; las que tienen reservas quedan como estaban.
    const porId = async (id: string) =>
      (await db.from('salidas').select('estado, cupo').eq('id', id).single())
        .data;
    expect(await porId(cancelada.id)).toEqual({
      estado: 'programada',
      cupo: 12,
    });
    expect(await porId(otroCupo.id)).toEqual({
      estado: 'programada',
      cupo: 10,
    });
    expect(await porId(conReserva.id)).toEqual({
      estado: 'cancelada',
      cupo: 7,
    });
    expect(await porId(extraLibre)).toEqual({ estado: 'cancelada', cupo: 5 });
    expect(await porId(extraReservada)).toEqual({
      estado: 'programada',
      cupo: 5,
    });
    expect(await porId(deExtraLibre)).toEqual({ estado: 'cancelada', cupo: 5 });
    expect(await porId(deExtraReservada)).toEqual({
      estado: 'programada',
      cupo: 5,
    });
    expect(real.propuestas.salidas_con_reservas_modificadas).toMatchObject([
      { id: conReserva.id, estado: 'cancelada', cupo: 7 },
    ]);
    expect(real.propuestas.salidas_extra_con_reservas).toEqual({
      total: 2,
      lista: [
        expect.objectContaining({ id: extraReservada }),
        expect.objectContaining({ id: deExtraReservada }),
      ],
    });
    expect(real.cambios).toContainEqual(
      expect.objectContaining({
        tabla: 'salidas',
        accion: 'cancelar',
        filas: 1,
        antes: [expect.objectContaining({ id: extraLibre })],
      }),
    );
    expect(real.cambios).toContainEqual(
      expect.objectContaining({
        accion: 'cancelar',
        tour_id: tourExtra,
        filas: 1,
        antes: [expect.objectContaining({ id: deExtraLibre })],
      }),
    );

    // No se borró ni cambió nada de lo que no correspondía.
    expect(despues.reservas).toEqual(antes.reservas);
    const delAjeno = (f: Record<string, unknown[] | null>) =>
      ['negocios', 'tours', 'salidas'].map((t) =>
        (f[t] as { id: string; negocio_id?: string }[]).filter(
          (x) => (x.negocio_id ?? x.id) === ajeno,
        ),
      );
    expect(delAjeno(despues)).toEqual(delAjeno(antes));
    expect(delAjeno(despues).map((x) => x.length)).toEqual([1, 1, 1]);
    expect(JSON.stringify([despues.asistente, despues.uso])).not.toContain(
      '2020-01-01',
    );

    // Repetir (incluso dos veces a la vez) no cambia nada.
    expect((await correr(request)).cambios).toEqual([]);
    await Promise.all([correr(request), correr(request)]);
    expect(await foto()).toEqual(despues);
  } finally {
    await limpiar({ reservaIds, salidaIds });
    await db.from('salidas').delete().eq('tour_id', tourAjeno);
    await db.from('tours').delete().in('id', [tourExtra, tourAjeno]);
    await db.auth.admin.deleteUser(usuario.user!.id);
    // Deja la demo como el seed aunque algo haya fallado antes.
    await correr(request);
  }
});

test('anonimiza las reservas 7 días después de la salida, una sola vez y solo las de la demo', async ({
  request,
}) => {
  await correr(request);
  const { data: usuario } = await db.auth.admin.createUser({
    email: `${unico('ajeno')}@example.com`,
    password: 'Ajeno1234!',
    email_confirm: true,
  });
  const ajeno = crypto.randomUUID();
  const tourAjeno = crypto.randomUUID();
  const reservaIds: string[] = [];
  const salidaIds: string[] = [];

  /** Reserva con datos personales en una salida que empezó hace `horas`. */
  async function reservaPasada(
    horas: number,
    estado: string,
    tour_id = TOUR_CANOPY,
    negocio_id = NEGOCIO1,
  ) {
    const { data: salida, error } = await db
      .from('salidas')
      .insert({
        tour_id,
        negocio_id,
        cupo: 5,
        inicia_en: new Date(
          Date.now() + 3 * DIA_MS + Math.floor(Math.random() * 1e7),
        ).toISOString(),
      })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    salidaIds.push(salida.id);
    const r = await crearReserva({
      salidaId: salida.id,
      nombre: 'Ana Privada',
    });
    reservaIds.push(r.id);
    const cambio = await db
      .from('reservas')
      .update({
        estado,
        stripe_session_id: `cs_test_${r.id}`,
        stripe_payment_intent: `pi_${r.id}`,
      })
      .eq('id', r.id);
    if (cambio.error) throw new Error(cambio.error.message);
    // crear_reserva no acepta salidas pasadas: se mueve después.
    const movida = await db
      .from('salidas')
      .update({
        inicia_en: new Date(
          Date.now() - horas * HORA_MS - Math.floor(Math.random() * 1000),
        ).toISOString(),
      })
      .eq('id', salida.id);
    if (movida.error) throw new Error(movida.error.message);
    return r.id;
  }

  try {
    await db.from('negocios').insert({
      id: ajeno,
      owner_id: usuario.user!.id,
      slug: unico('ajeno'),
      nombre: 'Negocio ajeno',
      email_contacto: 'ajeno@example.com',
    });
    await db.from('tours').insert({
      id: tourAjeno,
      negocio_id: ajeno,
      slug: 'tour-ajeno',
      nombre_es: 'Tour ajeno',
      nombre_en: 'Other tour',
      precio_cents: 1000,
      duracion_min: 60,
      cupo_default: 5,
    });

    const SIETE_DIAS = 7 * 24;
    const viejas: string[] = [];
    for (const [i, estado] of [
      'pendiente_pago',
      'confirmada',
      'cancelada',
      'reembolsada',
      'expirada',
    ].entries())
      viejas.push(await reservaPasada(SIETE_DIAS + 1 + i, estado));
    viejas.push(
      await reservaPasada(SIETE_DIAS + 1, 'confirmada', TOUR_SNORKEL, NEGOCIO2),
    );
    // No corresponden: todavía no pasaron 7 días, o son de otro negocio.
    await reservaPasada(SIETE_DIAS - 1, 'confirmada');
    await reservaPasada(60 * 24, 'confirmada', tourAjeno, ajeno);

    const antes = await foto();
    const simulacion = await correr(request, '?simular=1');
    expect(await foto()).toEqual(antes);
    const esperado = {
      tabla: 'reservas',
      accion: 'anonimizar',
      detalle: expect.any(String),
      filas: 6,
      por_estado: {
        pendiente_pago: 1,
        confirmada: 2,
        cancelada: 1,
        reembolsada: 1,
        expirada: 1,
      },
    };
    expect(simulacion.cambios).toEqual([esperado]);

    // Solo cantidades: ni datos personales ni ids de reservas.
    const real = await correr(request);
    expect(real.cambios).toEqual([esperado]);
    for (const texto of [simulacion, real].map((x) => JSON.stringify(x))) {
      expect(texto).not.toMatch(/Ana Privada|@|50688887777/);
      for (const id of reservaIds) expect(texto).not.toContain(id);
    }

    // Cambian los 3 datos personales de las que corresponden, y nada más en toda la base.
    const despues = await foto();
    expect(despues).toEqual({
      ...antes,
      reservas: antes.reservas!.map((r) =>
        viejas.includes(r.id) ? { ...r, ...ANONIMO } : r,
      ),
    });

    // Una vez anonimizadas no se repiten.
    expect((await correr(request, '?simular=1')).cambios).toEqual([]);
    expect((await correr(request)).cambios).toEqual([]);
    expect(await foto()).toEqual(despues);

    // Una a medias se completa.
    await db
      .from('reservas')
      .update({ nombre: 'Otra vez' })
      .eq('id', viejas[0]);
    expect((await correr(request)).cambios).toMatchObject([{ filas: 1 }]);
    expect(await foto()).toEqual(despues);
  } finally {
    await limpiar({ reservaIds, salidaIds });
    await db.from('tours').delete().eq('id', tourAjeno);
    await db.auth.admin.deleteUser(usuario.user!.id);
  }
});

test('un tour de otro negocio con un id de la demo no se toca', async ({
  request,
}) => {
  await correr(request);
  const { data: usuario } = await db.auth.admin.createUser({
    email: `${unico('ajeno')}@example.com`,
    password: 'Ajeno1234!',
    email_confirm: true,
  });
  const ajeno = crypto.randomUUID();
  const snorkel = TOURS_DEMO.find((t) => t.id === TOUR_SNORKEL)!;
  try {
    // El tour de la demo se borró y otro negocio creó uno con el mismo id.
    for (const { error } of [
      await db.from('salidas').delete().eq('tour_id', TOUR_SNORKEL),
      await db.from('tours').delete().eq('id', TOUR_SNORKEL),
      await db.from('negocios').insert({
        id: ajeno,
        owner_id: usuario.user!.id,
        slug: unico('ajeno'),
        nombre: 'Negocio ajeno',
        email_contacto: 'ajeno@example.com',
      }),
      await db.from('tours').insert({
        ...snorkel,
        negocio_id: ajeno,
        nombre_es: 'Tour ajeno',
        precio_cents: 1000,
      }),
      // Una en horario del seed con otro cupo y otra a cualquier hora.
      await db.from('salidas').insert(
        [aFechaCR(fechaCR(3), '08:00'), new Date(Date.now() + 2 * DIA_MS)].map(
          (f) => ({
            tour_id: TOUR_SNORKEL,
            negocio_id: ajeno,
            inicia_en: f.toISOString(),
            cupo: 3,
          }),
        ),
      ),
      // Lo demás se sigue restaurando.
      await db
        .from('tours')
        .update({ precio_cents: 100 })
        .eq('id', TOUR_CANOPY),
    ])
      expect(error).toBeNull();

    const antes = await foto();
    const res = await request.get(RUTA, {
      headers: { authorization: 'Bearer cron-solo-para-pruebas' },
    });
    expect(res.status()).toBe(500);
    const { errores, cambios } = (await res.json()) as ResultadoDemo;
    expect(errores).toEqual([
      `tour snorkel-bahia: el id ${TOUR_SNORKEL} es de otro negocio, no se toca`,
    ]);
    expect(cambios).toMatchObject([{ tabla: 'tours', id: TOUR_CANOPY }]);
    expect(await foto()).toEqual({
      ...antes,
      tours: antes.tours!.map((t) =>
        t.id === TOUR_CANOPY ? { ...t, precio_cents: 6500 } : t,
      ),
    });
  } finally {
    await db.from('salidas').delete().eq('negocio_id', ajeno);
    await db.from('tours').delete().eq('negocio_id', ajeno);
    await db.auth.admin.deleteUser(usuario.user!.id);
    // Vuelve a crear el tour de la demo y sus salidas.
    await correr(request);
  }
});

test('un negocio con id de la demo y otro dueño no se toca', async ({
  request,
}) => {
  await correr(request);
  const { data: usuario } = await db.auth.admin.createUser({
    email: `${unico('ajeno')}@example.com`,
    password: 'Ajeno1234!',
    email_confirm: true,
  });
  const { data: original } = await db
    .from('negocios')
    .select('owner_id, nombre')
    .eq('id', NEGOCIO2)
    .single();
  const salida = await crearSalida({ tourId: TOUR_SNORKEL, enMs: 3 * DIA_MS });
  let reservaId: string | undefined;
  try {
    await db.from('salidas').update({ negocio_id: NEGOCIO2 }).eq('id', salida);
    reservaId = (await crearReserva({ salidaId: salida })).id;
    await db
      .from('salidas')
      .update({ inicia_en: new Date(Date.now() - 30 * DIA_MS).toISOString() })
      .eq('id', salida);
    const cambio = await db
      .from('negocios')
      .update({ owner_id: usuario.user!.id, nombre: 'De otro dueño' })
      .eq('id', NEGOCIO2);
    expect(cambio.error).toBeNull();

    const antes = await foto();
    const res = await request.get(RUTA, {
      headers: { authorization: 'Bearer cron-solo-para-pruebas' },
    });
    expect(res.status()).toBe(500);
    const { errores, cambios } = (await res.json()) as ResultadoDemo;
    expect(errores).toEqual([
      `negocio mar-y-sol-tamarindo: el id ${NEGOCIO2} es de otro dueño, no se toca`,
    ]);
    expect(cambios).toEqual([]);
    expect(await foto()).toEqual(antes);
  } finally {
    // Primero el dueño: borrar el usuario se llevaría el negocio en cascada.
    const vuelta = await db
      .from('negocios')
      .update(original!)
      .eq('id', NEGOCIO2);
    await limpiar({
      reservaIds: reservaId ? [reservaId] : [],
      salidaIds: [salida],
    });
    if (!vuelta.error) await db.auth.admin.deleteUser(usuario.user!.id);
  }
});

test('dos entregas a la vez del cron no duplican salidas', async ({
  request,
}) => {
  await correr(request);
  // Un día completo del snorkel, sin reservas.
  const a = await salidaDelSeed(TOUR_SNORKEL, 12, '08:00');
  const b = await salidaDelSeed(TOUR_SNORKEL, 12, '10:30');
  await db.from('salidas').delete().in('id', [a.id, b.id]);
  await Promise.all([correr(request), correr(request)]);
  // salidaDelSeed usa single(): falla si hay cero o más de una.
  await salidaDelSeed(TOUR_SNORKEL, 12, '08:00');
  await salidaDelSeed(TOUR_SNORKEL, 12, '10:30');
});
