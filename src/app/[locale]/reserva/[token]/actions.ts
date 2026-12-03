'use server';

import { revalidatePath } from 'next/cache';
import { cancelarReservaPorToken } from '@/lib/reservas';
import type { CodigoError } from '@/lib/validaciones';

export type EstadoCancelacion =
  { ok: true; reembolso: boolean } | { ok: false; error: CodigoError } | null;

export async function cancelarReserva(
  _prev: EstadoCancelacion,
  formData: FormData,
): Promise<EstadoCancelacion> {
  const resultado = await cancelarReservaPorToken(
    String(formData.get('token') ?? ''),
  );
  if (!resultado.ok) return resultado;

  revalidatePath('/[locale]/reserva/[token]', 'page');
  return { ok: true, reembolso: resultado.reembolso };
}
