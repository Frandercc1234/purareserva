import { NextResponse } from 'next/server';
import { crearReservaConPago } from '@/lib/reservas';
import type { CodigoError } from '@/lib/validaciones';

export const runtime = 'nodejs';

const ESTADOS: Partial<Record<CodigoError, number>> = {
  VALIDACION: 400,
  SALIDA_NO_EXISTE: 404,
  SIN_CUPO: 409,
  SALIDA_NO_DISPONIBLE: 409,
  STRIPE_ERROR: 502,
};

/** Crea la reserva y la sesión de pago para la app móvil. Valida en crearReservaConPago. */
export async function POST(request: Request) {
  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ error: 'VALIDACION', campos: {} }, { status: 400 });
  }

  const r = await crearReservaConPago(cuerpo);
  if (r.ok) {
    return NextResponse.json({
      token: r.token,
      url_pago: r.urlPago,
      expira_en: r.expiraEn,
    });
  }
  const status = ESTADOS[r.error];
  if (!status) {
    return NextResponse.json({ error: 'DESCONOCIDO' }, { status: 500 });
  }
  return NextResponse.json(
    r.error === 'VALIDACION'
      ? { error: r.error, campos: r.campos ?? {} }
      : { error: r.error },
    { status },
  );
}
