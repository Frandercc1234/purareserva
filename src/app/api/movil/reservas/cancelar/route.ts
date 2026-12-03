import { NextResponse } from 'next/server';
import { z } from 'zod';
import { cancelarReservaPorToken, tokenSchema } from '@/lib/reservas';
import type { CodigoError } from '@/lib/validaciones';
import { conCors, respuestaPreflight } from '@/lib/cors';

export const runtime = 'nodejs';

const entradaSchema = z.object({ token: tokenSchema });

const ESTADOS: Partial<Record<CodigoError, number>> = {
  RESERVA_NO_EXISTE: 404,
  NO_CANCELABLE: 409,
  STRIPE_ERROR: 502,
};

/** Cancela la reserva del token (reembolsa si está dentro del plazo del negocio). */
async function responder(request: Request) {
  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ error: 'VALIDACION' }, { status: 400 });
  }
  const parsed = entradaSchema.safeParse(cuerpo);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDACION' }, { status: 400 });
  }

  const r = await cancelarReservaPorToken(parsed.data.token);
  if (r.ok) {
    return NextResponse.json({ estado: r.estado, reembolso: r.reembolso });
  }
  const status = ESTADOS[r.error];
  return status
    ? NextResponse.json({ error: r.error }, { status })
    : NextResponse.json({ error: 'DESCONOCIDO' }, { status: 500 });
}

export async function POST(request: Request) {
  return conCors(await responder(request), request);
}

export function OPTIONS(request: Request) {
  return respuestaPreflight(request);
}
