// CORS para la versión web de la app móvil (rutas /api/movil y /api/asistente).
// CORS no es control de acceso: las apps nativas no mandan Origin y no dependen de
// esto. Solo deja que el navegador de los orígenes de MOVIL_ORIGENES lea las respuestas.

/** Un origen como lo manda el navegador: minúsculas y sin barra final. */
function normalizar(origen: string) {
  return origen.trim().toLowerCase().replace(/\/+$/, '');
}

/**
 * El origen si está en MOVIL_ORIGENES (lista separada por comas); si no, null. La
 * comparación es exacta (nada de prefijos ni comodines). La lista se normaliza para que
 * una mayúscula o una barra final al configurarla no deje la versión web sin CORS.
 * El origen "null" (archivos locales, iframes con sandbox) nunca se permite.
 */
export function origenPermitido(origin: string | null): string | null {
  if (!origin || origin === 'null') return null;
  const permitidos = (process.env.MOVIL_ORIGENES ?? '')
    .split(',')
    .map(normalizar)
    .filter((o) => o && o !== 'null');
  return permitidos.includes(origin) ? origin : null;
}

/** Agrega Access-Control-Allow-Origin si el Origin del pedido está permitido. */
export function conCors(res: Response, request: Request): Response {
  // La respuesta cambia según el Origin: ningún caché debe mezclarlas.
  res.headers.append('Vary', 'Origin');
  const origen = origenPermitido(request.headers.get('origin'));
  if (origen) res.headers.set('Access-Control-Allow-Origin', origen);
  return res;
}

/** Respuesta al preflight OPTIONS: 204 para un origen permitido, 403 sin cabeceras CORS si no. */
export function respuestaPreflight(request: Request): Response {
  const origen = origenPermitido(request.headers.get('origin'));
  if (!origen) {
    return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origen,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      // El navegador guarda el permiso 10 minutos: no repite el preflight en cada POST.
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  });
}
