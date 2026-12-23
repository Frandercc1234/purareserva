import { timingSafeEqual } from 'node:crypto';

/**
 * true si el pedido trae `Authorization: Bearer <esperado>`. Compara sin filtrar
 * información por el tiempo de respuesta. Sin secreto configurado, siempre es false.
 */
export function bearerValido(request: Request, esperado: string | undefined) {
  const autorizacion = request.headers.get('authorization') ?? '';
  if (!esperado || !autorizacion.startsWith('Bearer ')) return false;
  const a = Buffer.from(autorizacion.slice('Bearer '.length));
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}
