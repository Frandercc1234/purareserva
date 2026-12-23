import 'server-only';
import { claveVisitante, entero } from '@/lib/asistente/limites';
import { createAdminClient } from '@/lib/supabase/admin';

// Límite diario de intentos de reserva (tabla uso_reservas, migración 0007). Cada reserva
// pendiente retiene cupo 30 minutos: sin límite, alguien podría agotar las salidas.

export const limiteReservasVisitante = () =>
  entero(process.env.RESERVAS_LIMITE_VISITANTE, 10);
export const limiteReservasGlobal = () =>
  entero(process.env.RESERVAS_LIMITE_GLOBAL, 200);

/**
 * Suma un intento al visitante y al total del día. Devuelve false si alguno ya llegó a su
 * límite (y entonces no suma). Lanza si el contador no responde o falta ASISTENTE_SALT.
 */
export async function registrarIntentoReserva(
  ip: string,
  db = createAdminClient(),
): Promise<boolean> {
  const { data, error } = await db.rpc('registrar_intento_reserva', {
    p_clave: claveVisitante(ip),
    p_limite_visitante: limiteReservasVisitante(),
    p_limite_global: limiteReservasGlobal(),
  });
  if (error) throw new Error(`registrar_intento_reserva: ${error.message}`);
  return data === true;
}
