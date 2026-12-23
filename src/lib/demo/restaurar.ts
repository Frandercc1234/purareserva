import 'server-only';
import {
  ANONIMO,
  DIAS_DEMO,
  HORARIOS_DEMO,
  NEGOCIOS_DEMO,
  TOURS_DEMO,
} from '@/lib/demo/datos';
import { diaCR } from '@/lib/fechas';
import { aFechaCR, generarFechas } from '@/lib/salidas';
import { createAdminClient } from '@/lib/supabase/admin';

// Restauración diaria de la demo. Trabaja por comparación: lee el estado actual, arma la
// lista de cambios que faltan y la aplica. Por eso se puede repetir (Vercel puede entregar
// el cron dos veces) y la simulación muestra lo mismo que haría la corrida real.
//
// Solo escribe en los 2 negocios de la demo (sus tours, salidas y los datos personales de
// reservas viejas) y en los contadores de uso. No alcanza con el id: una cuenta demo puede
// borrar un tour y otra persona crear uno con ese id en su negocio. Por eso cada negocio
// tiene que ser de su dueño del seed, y cada tour y salida, de su negocio. Nunca borra
// tours, salidas ni reservas.

const DIA_MS = 86_400_000;
const DIAS_USO = 30;
/** Los datos personales de una reserva se conservan hasta 7 días después de la salida. */
const DIAS_ANONIMIZAR = 7;
/** Tope de filas por respuesta de la API de Supabase (`max_rows`). */
const PAGINA = 1000;
/** Ids por escritura: van en la URL y no puede crecer sin límite. */
const LOTE = 100;
const MAX_LISTA = 100;

const IDS_NEGOCIOS = NEGOCIOS_DEMO.map((n) => n.id);
const IDS_TOURS = TOURS_DEMO.map((t) => t.id);

type Db = ReturnType<typeof createAdminClient>;
type Escritura = PromiseLike<{ error: { message: string } | null }>;
type Salida = {
  id: string;
  inicia_en: string;
  cupo: number;
  estado: string;
  reservas: { id: string }[];
};

export type Cambio = {
  tabla:
    | 'negocios'
    | 'tours'
    | 'salidas'
    | 'reservas'
    | 'uso_asistente'
    | 'uso_reservas';
  accion:
    | 'actualizar'
    | 'crear'
    | 'desactivar'
    | 'cancelar'
    | 'anonimizar'
    | 'borrar';
  detalle: string;
  [dato: string]: unknown;
};

/** Un cambio y cómo aplicarlo. La simulación solo usa el primero. */
type Paso = { cambio: Cambio; aplicar: () => Escritura };

export type Propuestas = {
  /** Con reservas: no se tocan aunque estén canceladas o con otro cupo. */
  salidas_con_reservas_modificadas: unknown[];
  /** Fuera de los horarios del seed y con reservas: no se cancelan. */
  salidas_extra_con_reservas: { total: number; lista: unknown[] };
};

export type ResultadoDemo = {
  simulacion: boolean;
  ping: 'ok';
  cambios: Cambio[];
  propuestas: Propuestas;
  errores: string[];
};

/** Datos de una lectura; si falló, lanza (nunca se decide un cambio con datos a medias). */
function leer<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error || r.data === null)
    throw new Error(r.error?.message ?? 'lectura sin datos');
  return r.data;
}

function contar(r: {
  count: number | null;
  error: { message: string } | null;
}) {
  if (r.error || r.count === null)
    throw new Error(r.error?.message || 'conteo sin datos');
  return r.count;
}

/** Lee todas las páginas de una consulta (que tiene que venir ordenada). */
async function leerTodo<T>(
  pagina: (
    desde: number,
    hasta: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const filas: T[] = [];
  for (;;) {
    const nuevas = leer(await pagina(filas.length, filas.length + PAGINA - 1));
    filas.push(...nuevas);
    if (nuevas.length < PAGINA) return filas;
  }
}

/** Escribe por lotes de ids y se detiene en el primer error. */
async function porLotes(
  ids: string[],
  escribir: (lote: string[]) => Escritura,
) {
  for (let i = 0; i < ids.length; i += LOTE) {
    const { error } = await escribir(ids.slice(i, i + LOTE));
    if (error) return { error };
  }
  return { error: null };
}

/** true si la salida no es a una de las horas del seed para ese tour. */
export function fueraDeHorario(slugTour: string, iniciaEn: string) {
  const enHorario = HORARIOS_DEMO[slugTour].some(
    (hora) =>
      aFechaCR(diaCR(iniciaEn), hora).getTime() === Date.parse(iniciaEn),
  );
  return !enHorario;
}

/** Campos de `deseado` que no coinciden con `actual`. */
function diferencias<T extends Record<string, unknown>>(
  deseado: T,
  actual: Record<string, unknown>,
) {
  const valores: Partial<T> = {};
  const campos: Record<string, { antes: unknown; despues: unknown }> = {};
  for (const clave of Object.keys(deseado) as (keyof T & string)[]) {
    if (actual[clave] === deseado[clave]) continue;
    valores[clave] = deseado[clave];
    campos[clave] = { antes: actual[clave], despues: deseado[clave] };
  }
  return { valores, campos, hay: Object.keys(campos).length > 0 };
}

/** Slug libre para una fila que ocupa el slug de otra. */
const slugProvisorio = (id: string) => `reemplazado-${id.slice(-12)}`;

/** Ids de los negocios de la demo que existen y son de su dueño. El resto no se toca. */
async function negociosPropios(db: Db, errores: string[]) {
  const actuales = leer(
    await db.from('negocios').select('id, owner_id').in('id', IDS_NEGOCIOS),
  );
  const propios: string[] = [];
  for (const { id, slug, owner_id } of NEGOCIOS_DEMO) {
    const actual = actuales.find((n) => n.id === id);
    // Si falta no se crea: puede ser señal de que esta base no es la de la demo.
    if (!actual) errores.push(`negocio ${slug}: no existe el id ${id}`);
    else if (actual.owner_id !== owner_id)
      errores.push(`negocio ${slug}: el id ${id} es de otro dueño, no se toca`);
    else propios.push(id);
  }
  return propios;
}

async function planNegocios(
  db: Db,
  pasos: Paso[],
  negocios: string[],
  errores: string[],
) {
  const actuales = leer(
    await db.from('negocios').select('*').in('id', negocios),
  );
  const conSlugDemo = leer(
    await db
      .from('negocios')
      .select('id, slug')
      .in(
        'slug',
        NEGOCIOS_DEMO.map((n) => n.slug),
      ),
  );

  // Los dos negocios de la demo pueden haberse cambiado los slugs: se libera primero.
  for (const n of actuales) {
    const { owner_id } = n;
    if (!NEGOCIOS_DEMO.some((d) => d.slug === n.slug && d.id !== n.id))
      continue;
    const slug = slugProvisorio(n.id);
    pasos.push({
      cambio: {
        tabla: 'negocios',
        accion: 'actualizar',
        detalle: `libera el slug ${n.slug}`,
        id: n.id,
        campos: { slug: { antes: n.slug, despues: slug } },
      },
      aplicar: () =>
        db.from('negocios').update({ slug }).match({ id: n.id, owner_id }),
    });
  }

  for (const { id, owner_id, slug, ...resto } of NEGOCIOS_DEMO) {
    const actual = actuales.find((n) => n.id === id);
    if (!actual) continue;
    // Si un negocio ajeno tomó el slug, se restaura el resto y se avisa: no se toca.
    const ajeno = conSlugDemo.some(
      (n) => n.slug === slug && !negocios.includes(n.id),
    );
    if (ajeno) errores.push(`negocio ${slug}: otro negocio usa ese slug`);
    const d = diferencias(ajeno ? resto : { slug, ...resto }, actual);
    if (!d.hay) continue;
    pasos.push({
      cambio: {
        tabla: 'negocios',
        accion: 'actualizar',
        detalle: `restaura ${slug}`,
        id,
        campos: d.campos,
      },
      aplicar: () =>
        db.from('negocios').update(d.valores).match({ id, owner_id }),
    });
  }
}

/** Devuelve los tours de la demo que se pueden tocar: existen en su negocio o faltan. */
async function planTours(
  db: Db,
  pasos: Paso[],
  negocios: string[],
  errores: string[],
) {
  // Se leen por id, sin filtrar el negocio, para detectar un id de la demo en otro negocio.
  const actuales = leer(await db.from('tours').select('*').in('id', IDS_TOURS));
  const deseados = TOURS_DEMO.filter((t) => {
    if (!negocios.includes(t.negocio_id)) return false;
    const actual = actuales.find((a) => a.id === t.id);
    if (!actual || actual.negocio_id === t.negocio_id) return true;
    errores.push(
      `tour ${t.slug}: el id ${t.id} es de otro negocio, no se toca`,
    );
    return false;
  });
  const conSlugDemo = leer(
    await db
      .from('tours')
      .select('id, negocio_id, slug')
      .in('negocio_id', negocios)
      .in(
        'slug',
        deseados.map((t) => t.slug),
      ),
  );
  for (const ocupante of conSlugDemo) {
    const { negocio_id } = ocupante;
    const legitimo = deseados.find(
      (t) => t.slug === ocupante.slug && t.negocio_id === negocio_id,
    );
    if (!legitimo || legitimo.id === ocupante.id) continue;
    const slug = slugProvisorio(ocupante.id);
    pasos.push({
      cambio: {
        tabla: 'tours',
        accion: 'actualizar',
        detalle: `libera el slug ${ocupante.slug}`,
        id: ocupante.id,
        campos: { slug: { antes: ocupante.slug, despues: slug } },
      },
      aplicar: () =>
        db
          .from('tours')
          .update({ slug })
          .match({ id: ocupante.id, negocio_id }),
    });
  }

  for (const deseado of deseados) {
    const { id, ...campos } = deseado;
    const actual = actuales.find((t) => t.id === id);
    if (!actual) {
      pasos.push({
        cambio: {
          tabla: 'tours',
          accion: 'crear',
          detalle: `vuelve a crear ${deseado.slug}`,
          id,
        },
        aplicar: () =>
          db
            .from('tours')
            .upsert(deseado, { onConflict: 'id', ignoreDuplicates: true }),
      });
      continue;
    }
    const d = diferencias(campos, actual);
    if (!d.hay) continue;
    pasos.push({
      cambio: {
        tabla: 'tours',
        accion: 'actualizar',
        detalle: `restaura ${deseado.slug}`,
        id,
        campos: d.campos,
      },
      aplicar: () =>
        db
          .from('tours')
          .update(d.valores)
          .match({ id, negocio_id: deseado.negocio_id }),
    });
  }

  // Tours agregados a los negocios de la demo: se desactivan, no se borran.
  const extra = leer(
    await db
      .from('tours')
      .select('id, negocio_id, slug, nombre_es')
      .in('negocio_id', negocios)
      .eq('activo', true)
      .not('id', 'in', `(${IDS_TOURS.join(',')})`),
  );
  for (const t of extra) {
    pasos.push({
      cambio: {
        tabla: 'tours',
        accion: 'desactivar',
        detalle: 'tour que no es de la demo',
        ...t,
      },
      aplicar: () =>
        db
          .from('tours')
          .update({ activo: false })
          .match({ id: t.id, negocio_id: t.negocio_id }),
    });
  }
  return deseados;
}

const resumen = (s: Salida) => ({
  id: s.id,
  inicia_en: s.inicia_en,
  estado: s.estado,
  cupo: s.cupo,
});

async function planSalidas(
  db: Db,
  pasos: Paso[],
  tours: typeof TOURS_DEMO,
  propuestas: Propuestas,
  errores: string[],
  ahora: Date,
) {
  const hoy = Date.parse(`${diaCR(ahora)}T00:00:00Z`);
  const dia = (n: number) =>
    new Date(hoy + n * DIA_MS).toISOString().slice(0, 10);

  for (const tour of tours) {
    const esperadas = HORARIOS_DEMO[tour.slug]
      .flatMap((hora) =>
        generarFechas({
          desde: dia(1),
          hasta: dia(DIAS_DEMO),
          dias: [0, 1, 2, 3, 4, 5, 6],
          hora,
        }),
      )
      .map((f) => f.toISOString())
      .sort();
    // Basta una reserva (en cualquier estado) para no tocar la salida.
    const enHorario = leer(
      await db
        .from('salidas')
        .select('id, negocio_id, inicia_en, cupo, estado, reservas(id)')
        .eq('tour_id', tour.id)
        .in('inicia_en', esperadas)
        .limit(1, { referencedTable: 'reservas' }),
    );

    // Una salida de este tour a nombre de otro negocio ocupa el horario, pero no se toca.
    const existentes = enHorario.filter(
      (s) => s.negocio_id === tour.negocio_id,
    );
    if (existentes.length < enHorario.length)
      errores.push(`salidas de ${tour.slug}: hay de otro negocio, no se tocan`);

    const yaEstan = new Set(enHorario.map((s) => Date.parse(s.inicia_en)));
    const faltan = esperadas.filter((f) => !yaEstan.has(Date.parse(f)));
    if (faltan.length > 0) {
      pasos.push({
        cambio: {
          tabla: 'salidas',
          accion: 'crear',
          detalle: `salidas que faltan de ${tour.slug}: ${faltan.length}`,
          tour_id: tour.id,
          cupo: tour.cupo_default,
          inicia_en: faltan,
        },
        aplicar: () =>
          db.from('salidas').upsert(
            faltan.map((inicia_en) => ({
              tour_id: tour.id,
              negocio_id: tour.negocio_id,
              inicia_en,
              cupo: tour.cupo_default,
            })),
            { onConflict: 'tour_id,inicia_en', ignoreDuplicates: true },
          ),
      });
    }

    const modificadas = existentes.filter(
      (s) => s.estado !== 'programada' || s.cupo !== tour.cupo_default,
    );
    for (const s of modificadas.filter((s) => s.reservas.length > 0)) {
      propuestas.salidas_con_reservas_modificadas.push({
        tour: tour.slug,
        ...resumen(s),
      });
    }
    const sinReservas = modificadas.filter((s) => s.reservas.length === 0);
    if (sinReservas.length > 0) {
      pasos.push({
        cambio: {
          tabla: 'salidas',
          accion: 'actualizar',
          detalle: `salidas de ${tour.slug} que vuelven a programada con cupo ${tour.cupo_default}: ${sinReservas.length}`,
          tour_id: tour.id,
          antes: sinReservas.map(resumen),
        },
        aplicar: () => reprogramar(db, tour, sinReservas),
      });
    }

    // Salidas futuras a otra hora. No se cruzan con las de arriba, que son todas a una hora
    // del seed: lo que se cancela acá nunca se vuelve a programar, y una vez cancelada deja
    // de aparecer en esta consulta.
    const futuras = await leerTodo((desde, hasta) =>
      db
        .from('salidas')
        .select('id, inicia_en, cupo, estado, reservas(id)')
        .match({
          tour_id: tour.id,
          negocio_id: tour.negocio_id,
          estado: 'programada',
        })
        .gt('inicia_en', ahora.toISOString())
        .order('inicia_en')
        .limit(1, { referencedTable: 'reservas' })
        .range(desde, hasta),
    );
    planFueraDeHorario(
      db,
      pasos,
      propuestas,
      tour,
      futuras.filter((s) => fueraDeHorario(tour.slug, s.inicia_en)),
    );
  }
}

/** Salidas futuras de los tours agregados a la demo: todas cuentan como fuera de horario. */
async function planSalidasDeToursExtra(
  db: Db,
  pasos: Paso[],
  negocios: string[],
  propuestas: Propuestas,
  ahora: Date,
) {
  const futuras = await leerTodo((desde, hasta) =>
    db
      .from('salidas')
      .select(
        'id, tour_id, negocio_id, inicia_en, cupo, estado, reservas(id), tours!inner(slug)',
      )
      .in('negocio_id', negocios)
      .not('tour_id', 'in', `(${IDS_TOURS.join(',')})`)
      .eq('estado', 'programada')
      .gt('inicia_en', ahora.toISOString())
      .order('inicia_en')
      .order('id')
      .limit(1, { referencedTable: 'reservas' })
      .range(desde, hasta),
  );
  const porTour = new Map<string, typeof futuras>();
  for (const s of futuras) {
    const salidas = porTour.get(s.tour_id);
    if (salidas) salidas.push(s);
    else porTour.set(s.tour_id, [s]);
  }
  for (const [id, salidas] of porTour) {
    const { negocio_id, tours } = salidas[0];
    const tour = { id, negocio_id, slug: tours.slug };
    planFueraDeHorario(db, pasos, propuestas, tour, salidas);
  }
}

/** Sin reservas se cancelan; con reservas solo se informan. */
function planFueraDeHorario(
  db: Db,
  pasos: Paso[],
  propuestas: Propuestas,
  tour: { id: string; negocio_id: string; slug: string },
  salidas: Salida[],
) {
  for (const s of salidas.filter((s) => s.reservas.length > 0)) {
    const informe = propuestas.salidas_extra_con_reservas;
    informe.total++;
    if (informe.lista.length < MAX_LISTA)
      informe.lista.push({ tour: tour.slug, ...resumen(s) });
  }
  const aCancelar = salidas.filter((s) => s.reservas.length === 0);
  if (aCancelar.length === 0) return;
  pasos.push({
    cambio: {
      tabla: 'salidas',
      accion: 'cancelar',
      detalle: `salidas de ${tour.slug} fuera de los horarios del seed: ${aCancelar.length}`,
      tour_id: tour.id,
      filas: aCancelar.length,
      antes: aCancelar.slice(0, MAX_LISTA).map(resumen),
    },
    aplicar: () =>
      porLotes(
        aCancelar.map((s) => s.id),
        (lote) => cancelarSinReservas(db, tour.negocio_id, lote),
      ),
  });
}

/**
 * Vuelve las salidas a programada con el cupo del seed. Si entre la lectura y la escritura
 * entraron reservas que no caben en ese cupo, le devuelve a esa salida el que tenía.
 */
async function reprogramar(
  db: Db,
  tour: (typeof TOURS_DEMO)[number],
  salidas: Salida[],
) {
  const { negocio_id, cupo_default } = tour;
  const ids = salidas.map((s) => s.id);
  const { error } = await db
    .from('salidas')
    .update({ estado: 'programada', cupo: cupo_default })
    .in('id', ids)
    .eq('negocio_id', negocio_id);
  if (error) return { error };
  const ocupacion = await db
    .from('salidas_ocupacion')
    .select('id, ocupados')
    .in('id', ids)
    .eq('negocio_id', negocio_id)
    .gt('ocupados', cupo_default);
  if (ocupacion.error) return { error: ocupacion.error };
  for (const { id } of ocupacion.data) {
    const { cupo } = salidas.find((s) => s.id === id)!;
    const vuelta = await db
      .from('salidas')
      .update({ cupo })
      .match({ id, negocio_id });
    if (vuelta.error) return { error: vuelta.error };
  }
  return { error: null };
}

/**
 * Cancela las salidas y revisa si alguna recibió una reserva desde que se leyó; en ese caso
 * la vuelve a programar. crear_reserva bloquea la salida y rechaza las canceladas, así que
 * después de cancelar ya no puede entrar otra.
 */
async function cancelarSinReservas(db: Db, negocioId: string, ids: string[]) {
  const { error } = await db
    .from('salidas')
    .update({ estado: 'cancelada' })
    .in('id', ids)
    .match({ negocio_id: negocioId, estado: 'programada' });
  if (error) return { error };
  const conReserva = await db
    .from('salidas')
    .select('id, reservas!inner(id)')
    .in('id', ids)
    .eq('negocio_id', negocioId)
    .limit(1, { referencedTable: 'reservas' });
  if (conReserva.error || conReserva.data.length === 0)
    return { error: conReserva.error };
  return db
    .from('salidas')
    .update({ estado: 'programada' })
    .in(
      'id',
      conReserva.data.map((s) => s.id),
    )
    .eq('negocio_id', negocioId);
}

/** Contadores de uso de más de 30 días, con el mismo corte que /api/salud. */
async function planLimpieza(db: Db, pasos: Paso[], ahora: Date) {
  const limite = new Date(ahora.getTime() - DIAS_USO * DIA_MS)
    .toISOString()
    .slice(0, 10);
  for (const tabla of ['uso_asistente', 'uso_reservas'] as const) {
    const filas = contar(
      await db
        .from(tabla)
        .select('*', { count: 'exact', head: true })
        .lt('dia', limite),
    );
    if (filas === 0) continue;
    pasos.push({
      cambio: {
        tabla,
        accion: 'borrar',
        detalle: `contadores anteriores a ${limite}`,
        filas,
      },
      aplicar: () => db.from(tabla).delete().lt('dia', limite),
    });
  }
}

/**
 * Datos personales de las reservas de la demo cuya salida pasó hace más de 7 días, en
 * cualquier estado. No borra filas ni toca montos, estado, token o datos de Stripe. El
 * cambio informa solo cantidades: nada que identifique a una persona o a su reserva.
 */
async function planAnonimizar(
  db: Db,
  pasos: Paso[],
  negocios: string[],
  ahora: Date,
) {
  const limite = new Date(ahora.getTime() - DIAS_ANONIMIZAR * DIA_MS);
  const reservas = await leerTodo((desde, hasta) =>
    db
      .from('reservas')
      .select('id, estado, salidas!inner(inicia_en)')
      .in('negocio_id', negocios)
      .lt('salidas.inicia_en', limite.toISOString())
      // Las ya anonimizadas no se repiten.
      .or(
        Object.entries(ANONIMO)
          .map(([campo, valor]) => `${campo}.neq."${valor}"`)
          .join(','),
      )
      .order('id')
      .range(desde, hasta),
  );
  if (reservas.length === 0) return;
  const por_estado: Record<string, number> = {};
  for (const { estado } of reservas)
    por_estado[estado] = (por_estado[estado] ?? 0) + 1;
  pasos.push({
    cambio: {
      tabla: 'reservas',
      accion: 'anonimizar',
      detalle: `nombre, email y teléfono de reservas con la salida pasada hace más de ${DIAS_ANONIMIZAR} días`,
      filas: reservas.length,
      por_estado,
    },
    aplicar: () =>
      porLotes(
        reservas.map((r) => r.id),
        (lote) =>
          db
            .from('reservas')
            .update(ANONIMO)
            .in('id', lote)
            .in('negocio_id', negocios),
      ),
  });
}

export async function restaurarDemo({
  simular,
  ahora = new Date(),
  db = createAdminClient(),
}: {
  simular: boolean;
  ahora?: Date;
  db?: Db;
}): Promise<ResultadoDemo> {
  const errores: string[] = [];
  const propuestas: Propuestas = {
    salidas_con_reservas_modificadas: [],
    salidas_extra_con_reservas: { total: 0, lista: [] },
  };

  /** Si una parte falla, se anota y las demás siguen. */
  async function parte(nombre: string, tarea: () => Promise<void>) {
    try {
      await tarea();
    } catch (e) {
      errores.push(`${nombre}: ${e instanceof Error ? e.message : 'error'}`);
    }
  }

  // Ping anti-pausa: una consulta mínima. Si la base no responde, no se sigue.
  const ping = await db.from('negocios').select('id').limit(1);
  if (ping.error) throw new Error(ping.error.message);

  /** Aplica los pasos en orden (la simulación no) y devuelve los cambios hechos. */
  async function ejecutar(pasos: Paso[]) {
    const cambios: Cambio[] = [];
    for (const { cambio, aplicar } of pasos) {
      if (!simular) {
        const { error } = await aplicar();
        if (error) {
          errores.push(`${cambio.tabla}, ${cambio.detalle}: ${error.message}`);
          continue;
        }
      }
      cambios.push(cambio);
    }
    return cambios;
  }

  let negocios: string[] = [];
  await parte('negocios', async () => {
    negocios = await negociosPropios(db, errores);
  });

  // Los datos personales van primero, aplicados antes de leer el resto: si a la función se
  // le acaba el tiempo con las salidas, esto ya quedó hecho.
  const personales: Paso[] = [];
  if (negocios.length > 0)
    await parte('datos personales', () =>
      planAnonimizar(db, personales, negocios, ahora),
    );
  const anonimizados = await ejecutar(personales);

  // En orden: primero se liberan slugs, y los tours existen antes que sus salidas.
  const pasos: Paso[] = [];
  if (negocios.length > 0)
    await parte('negocios y tours', async () => {
      await planNegocios(db, pasos, negocios, errores);
      const tours = await planTours(db, pasos, negocios, errores);
      await planSalidas(db, pasos, tours, propuestas, errores, ahora);
      await planSalidasDeToursExtra(db, pasos, negocios, propuestas, ahora);
    });
  await parte('limpieza', () => planLimpieza(db, pasos, ahora));
  const cambios = [...(await ejecutar(pasos)), ...anonimizados];

  return { simulacion: simular, ping: 'ok', cambios, propuestas, errores };
}
