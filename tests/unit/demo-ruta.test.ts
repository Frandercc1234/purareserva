import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/demo/restaurar/route';
import { restaurarDemo } from '@/lib/demo/restaurar';

vi.mock('@/lib/demo/restaurar', () => ({ restaurarDemo: vi.fn() }));
const restaurar = vi.mocked(restaurarDemo);

const SECRETO = 'secreto-de-prueba';
const pedir = (ruta: string, autorizacion?: string) =>
  GET(
    new Request(`http://localhost/api/demo/restaurar${ruta}`, {
      headers: autorizacion ? { authorization: autorizacion } : {},
    }),
  );
const resultado = (errores: string[] = []) =>
  ({ simulacion: false, ping: 'ok', cambios: [], errores }) as never;

describe('GET /api/demo/restaurar', () => {
  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', SECRETO);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    restaurar.mockReset().mockResolvedValue(resultado());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ['sin cabecera', undefined],
    ['secreto malo del mismo largo', `Bearer ${SECRETO.replace('s', 'x')}`],
    ['secreto de otro largo', 'Bearer x'],
    ['sin Bearer', SECRETO],
  ])('%s: 401 y no hace nada', async (_, autorizacion) => {
    expect((await pedir('', autorizacion)).status).toBe(401);
    expect(restaurar).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])(
    'con CRON_SECRET %j responde 401 a todo',
    async (valor) => {
      vi.stubEnv('CRON_SECRET', valor);
      for (const a of [undefined, 'Bearer ', 'Bearer undefined']) {
        expect((await pedir('', a)).status).toBe(401);
      }
      expect(restaurar).not.toHaveBeenCalled();
    },
  );

  it('solo escribe sin el parámetro simular; con cualquier valor, simula', async () => {
    await pedir('', `Bearer ${SECRETO}`);
    expect(restaurar).toHaveBeenLastCalledWith({ simular: false });
    for (const q of ['?simular=1', '?simular', '?simular=true', '?simular=0']) {
      await pedir(q, `Bearer ${SECRETO}`);
      expect(restaurar).toHaveBeenLastCalledWith({ simular: true });
    }
  });

  it('responde 500 con errores parciales y si la base no responde', async () => {
    restaurar.mockResolvedValueOnce(resultado(['algo falló']));
    expect((await pedir('', `Bearer ${SECRETO}`)).status).toBe(500);
    restaurar.mockRejectedValueOnce(new Error('sin base'));
    const res = await pedir('', `Bearer ${SECRETO}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'DESCONOCIDO' });
  });
});
