import 'server-only';
import { z } from 'zod';
import { evaluarCancelacion } from '@/lib/cancelacion';
import { notificarCancelacion } from '@/lib/email';
import { formatearFechaHora } from '@/lib/fechas';
import { registrarIntentoReserva } from '@/lib/limite-reservas';
import { crearCheckoutDeposito, getStripe } from '@/lib/stripe';
import { createAdminClient } from '@/lib/supabase/admin';
import { generarToken, hashToken } from '@/lib/tokens';
import {
  camposDeZod,
  reservaSchema,
  type CodigoError,
} from '@/lib/validaciones';

// Lógica de reservas compartida por las Server Actions de la web y las rutas
// /api/movil de la app. Todo corre con service role: la base no tiene
// políticas para que anon cree, lea ni cancele reservas.

export type ReservaInput = z.infer<typeof reservaSchema>;

/** Token de reserva tal como lo genera `generarToken()`: 32 bytes en base64url. */
export const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const ERRORES_RPC: CodigoError[] = [
  'SIN_CUPO',
  'SALIDA_NO_DISPONIBLE',
  'SALIDA_NO_EXISTE',
];

/**
 * Crea la reserva (cupo retenido por `crear_reserva`) y la sesión de Checkout del
 * depósito. Si Stripe falla, la reserva queda expirada para liberar el cupo.
 *
 * Es el punto de validación de las reservas: recibe la entrada sin validar y la
 * revisa con `reservaSchema` antes de tocar la base, tanto para el FormData del
 * formulario web como para el JSON de /api/movil/reservas.
 *
 * `ip` es la del visitante (`ipDe`) y solo se usa para el límite diario: cada intento con
 * datos válidos cuenta, se cree o no la reserva.
 */
export async function crearReservaConPago(
  datos: unknown,
  ip: string,
): Promise<
  | { ok: true; token: string; urlPago: string; expiraEn: string }
  | { ok: false; error: CodigoError; campos?: Record<string, string> }
> {
  const parsed = reservaSchema.safeParse(datos);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'VALIDACION',
      campos: camposDeZod(parsed.error),
    };
  }
  const { salida_id, nombre, email, telefono, personas, idioma } = parsed.data;

  const token = generarToken();
  const admin = createAdminClient();

  // Si el contador falla, no se crea la reserva (igual que el asistente): el límite no se
  // puede saltar haciéndolo fallar, y crear_reserva usa la misma base.
  try {
    if (!(await registrarIntentoReserva(ip, admin))) {
      return { ok: false, error: 'LIMITE' };
    }
  } catch (e) {
    console.error(
      'reservas: falló el control de uso',
      e instanceof Error ? e.message : 'error',
    );
    return { ok: false, error: 'DESCONOCIDO' };
  }

  // El precio, el depósito y el negocio se calculan en la base, nunca aquí.
  const { data: reserva, error } = await admin.rpc('crear_reserva', {
    p_salida_id: salida_id,
    p_nombre: nombre,
    p_email: email,
    p_telefono: telefono,
    p_personas: personas,
    p_idioma: idioma,
    p_token_hash: hashToken(token),
  });
  if (error || !reserva) {
    const codigo = ERRORES_RPC.find((c) => error?.message.includes(c));
    return { ok: false, error: codigo ?? 'DESCONOCIDO' };
  }

  const { data: salida } = await admin
    .from('salidas')
    .select('inicia_en, tours(nombre_es, nombre_en)')
    .eq('id', salida_id)
    .single();
  const tour = salida?.tours;
  const nombreTour = idioma === 'en' ? tour?.nombre_en : tour?.nombre_es;
  const descripcion = `${idioma === 'en' ? 'Deposit' : 'Depósito'} – ${
    nombreTour ?? 'Tour'
  } – ${salida ? formatearFechaHora(salida.inicia_en, idioma) : ''}`;

  let urlPago: string | null = null;
  try {
    const sesion = await crearCheckoutDeposito({
      reservaId: reserva.id,
      negocioId: reserva.negocio_id,
      token,
      locale: idioma,
      email: reserva.email,
      descripcion,
      depositoCents: reserva.deposito_cents,
    });
    urlPago = sesion.url;
    await admin
      .from('reservas')
      .update({ stripe_session_id: sesion.id })
      .eq('id', reserva.id);
  } catch (e) {
    console.error('Stripe: no se pudo crear la sesión de pago', e);
  }

  if (!urlPago) {
    // Se libera el cupo: la reserva queda expirada.
    await admin
      .from('reservas')
      .update({ estado: 'expirada' })
      .eq('id', reserva.id);
    return { ok: false, error: 'STRIPE_ERROR' };
  }

  return { ok: true, token, urlPago, expiraEn: reserva.expira_en };
}

export type ReservaMovil = {
  token: string;
  estado: 'pendiente_pago' | 'confirmada' | 'cancelada' | 'reembolsada' | 'expirada';
  nombre: string;
  personas: number;
  idioma: 'es' | 'en';
  total_cents: number;
  deposito_cents: number;
  expira_en: string;
  inicia_en: string;
  tour: {
    slug: string;
    nombre_es: string;
    nombre_en: string;
    punto_encuentro: string;
    punto_encuentro_en: string;
    imagen_url: string | null;
  };
  negocio: {
    slug: string;
    nombre: string;
    whatsapp: string | null;
    email_contacto: string;
    horas_cancelacion: number;
  };
  puede_cancelar: boolean; // confirmada y la salida no empezó
  reembolso_si_cancela: boolean;
};

/**
 * Estado de las reservas de los tokens dados. Busca siempre por hash: un token
 * solo da acceso a su propia reserva. Los tokens que no existen se omiten sin
 * decir cuáles. Nunca devuelve email, teléfono, token_hash ni datos de Stripe.
 */
export async function consultarReservas(
  tokens: string[],
): Promise<ReservaMovil[]> {
  if (tokens.length === 0) return [];
  const porHash = new Map(tokens.map((t) => [hashToken(t), t]));

  const { data, error } = await createAdminClient()
    .from('reservas')
    .select(
      'token_hash, estado, nombre, personas, idioma, total_cents, deposito_cents, expira_en, salidas(inicia_en, tours(slug, nombre_es, nombre_en, punto_encuentro, punto_encuentro_en, imagen_url, negocios(slug, nombre, whatsapp, email_contacto, horas_cancelacion)))',
    )
    .in('token_hash', [...porHash.keys()]);
  if (error) throw error;

  const ahora = new Date();
  const reservas: ReservaMovil[] = [];
  for (const r of data ?? []) {
    const token = porHash.get(r.token_hash);
    const salida = r.salidas;
    const tour = salida?.tours;
    const negocio = tour?.negocios;
    if (!token || !salida || !tour || !negocio) continue;

    const iniciaEn = new Date(salida.inicia_en);
    reservas.push({
      token,
      estado: r.estado,
      nombre: r.nombre,
      personas: r.personas,
      idioma: r.idioma,
      total_cents: r.total_cents,
      deposito_cents: r.deposito_cents,
      expira_en: r.expira_en,
      inicia_en: salida.inicia_en,
      tour: {
        slug: tour.slug,
        nombre_es: tour.nombre_es,
        nombre_en: tour.nombre_en,
        punto_encuentro: tour.punto_encuentro,
        punto_encuentro_en: tour.punto_encuentro_en,
        imagen_url: tour.imagen_url,
      },
      negocio: {
        slug: negocio.slug,
        nombre: negocio.nombre,
        whatsapp: negocio.whatsapp,
        email_contacto: negocio.email_contacto,
        horas_cancelacion: negocio.horas_cancelacion,
      },
      puede_cancelar:
        r.estado === 'confirmada' && iniciaEn.getTime() > ahora.getTime(),
      reembolso_si_cancela: evaluarCancelacion(
        iniciaEn,
        negocio.horas_cancelacion,
        ahora,
      ).reembolso,
    });
  }
  return reservas;
}

/**
 * Cancela la reserva del token. Reembolsa el depósito si se cancela antes del
 * límite del negocio; si el reembolso falla, la reserva vuelve a confirmada.
 */
export async function cancelarReservaPorToken(
  token: string,
): Promise<
  | { ok: true; estado: 'cancelada' | 'reembolsada'; reembolso: boolean }
  | { ok: false; error: CodigoError }
> {
  if (!token) return { ok: false, error: 'RESERVA_NO_EXISTE' };
  const admin = createAdminClient();

  const { data: reserva } = await admin
    .from('reservas')
    .select(
      'id, estado, stripe_payment_intent, salidas(inicia_en, tours(negocios(horas_cancelacion)))',
    )
    .eq('token_hash', hashToken(token))
    .maybeSingle();
  if (!reserva?.salidas) return { ok: false, error: 'RESERVA_NO_EXISTE' };

  const iniciaEn = new Date(reserva.salidas.inicia_en);
  const horas = reserva.salidas.tours?.negocios?.horas_cancelacion;
  const ahora = new Date();
  if (
    reserva.estado !== 'confirmada' ||
    horas === undefined ||
    iniciaEn.getTime() <= ahora.getTime()
  ) {
    return { ok: false, error: 'NO_CANCELABLE' };
  }

  const { reembolso } = evaluarCancelacion(iniciaEn, horas, ahora);
  const nuevoEstado = reembolso ? 'reembolsada' : 'cancelada';

  // Se "reclama" la reserva con una actualización condicional: si dos clics
  // llegan juntos, solo uno pasa de 'confirmada' al nuevo estado.
  const { data: reclamada } = await admin
    .from('reservas')
    .update({ estado: nuevoEstado, cancelada_en: ahora.toISOString() })
    .eq('id', reserva.id)
    .eq('estado', 'confirmada')
    .select('id')
    .maybeSingle();
  if (!reclamada) return { ok: false, error: 'NO_CANCELABLE' };

  if (reembolso) {
    try {
      if (!reserva.stripe_payment_intent) {
        throw new Error('La reserva no tiene payment_intent para reembolsar');
      }
      await getStripe().refunds.create(
        { payment_intent: reserva.stripe_payment_intent },
        { idempotencyKey: `reembolso-${reserva.id}` },
      );
    } catch (e) {
      console.error('Stripe: no se pudo reembolsar', reserva.id, e);
      // Se devuelve la reserva a confirmada: el turista puede reintentar.
      await admin
        .from('reservas')
        .update({ estado: 'confirmada', cancelada_en: null })
        .eq('id', reserva.id);
      return { ok: false, error: 'STRIPE_ERROR' };
    }
  }

  try {
    await notificarCancelacion(admin, reserva.id, token, reembolso);
  } catch (e) {
    console.error('No se pudieron enviar los correos de cancelación', e);
  }

  return { ok: true, estado: nuevoEstado, reembolso };
}
