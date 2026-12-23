'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ipDe } from '@/lib/asistente/limites';
import { crearReservaConPago } from '@/lib/reservas';
import type { CodigoError } from '@/lib/validaciones';

export type EstadoReserva = {
  ok: false;
  error: CodigoError;
  campos?: Record<string, string>;
} | null;

export async function crearReserva(
  _prev: EstadoReserva,
  formData: FormData,
): Promise<EstadoReserva> {
  const resultado = await crearReservaConPago(
    Object.fromEntries(formData),
    ipDe({ headers: await headers() }),
  );
  if (!resultado.ok) return resultado;
  redirect(resultado.urlPago);
}
