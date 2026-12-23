import { NextResponse } from 'next/server';
import { bearerValido } from '@/lib/autorizacion';
import { restaurarDemo } from '@/lib/demo/restaurar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Tarea diaria de la demo (Vercel Cron Jobs, ver vercel.json): devuelve los 2 negocios, sus
 * tours y sus salidas a los valores del seed, limpia los contadores de uso y hace de ping
 * anti-pausa. Vercel manda `Authorization: Bearer ${CRON_SECRET}`; sin esa variable
 * configurada, responde 401 siempre.
 *
 * Con `?simular` (cualquier valor) lista los cambios y no escribe nada.
 */
export async function GET(request: Request) {
  if (!bearerValido(request, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'NO_AUTORIZADO' }, { status: 401 });
  }
  const simular = new URL(request.url).searchParams.has('simular');
  try {
    const resultado = await restaurarDemo({ simular });
    if (resultado.errores.length > 0) {
      console.error('demo: restauración con errores', resultado.errores);
    }
    // 500 con errores parciales: así la corrida se ve fallida en los registros de Vercel.
    return NextResponse.json(resultado, {
      status: resultado.errores.length > 0 ? 500 : 200,
    });
  } catch (e) {
    console.error(
      'demo: falló la restauración',
      e instanceof Error ? e.message : 'error',
    );
    return NextResponse.json({ error: 'DESCONOCIDO' }, { status: 500 });
  }
}
