import { NextResponse } from 'next/server';
import { z } from 'zod';
import { consultarReservas, tokenSchema } from '@/lib/reservas';
import { conCors, respuestaPreflight } from '@/lib/cors';

export const runtime = 'nodejs';

const entradaSchema = z.object({ tokens: z.array(tokenSchema).min(1).max(20) });

/**
 * Estado de las reservas guardadas en el teléfono. El token va en el cuerpo, nunca en
 * la URL. Los tokens que no existen se omiten sin decir cuáles.
 */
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

  try {
    const reservas = await consultarReservas(parsed.data.tokens);
    return NextResponse.json({ reservas });
  } catch (e) {
    console.error('movil: no se pudieron consultar las reservas', e);
    return NextResponse.json({ error: 'DESCONOCIDO' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return conCors(await responder(request), request);
}

export function OPTIONS(request: Request) {
  return respuestaPreflight(request);
}
