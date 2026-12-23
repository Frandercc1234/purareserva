import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  limiteReservasGlobal,
  limiteReservasVisitante,
} from '@/lib/limite-reservas';
import { crearReservaConPago } from '@/lib/reservas';

const rpc = vi.fn();
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));

const DATOS = {
  salida_id: 'cccccccc-0000-0000-0000-000000000001',
  nombre: 'Ana Mora',
  email: 'ana@example.com',
  telefono: '+506 8888 7777',
  personas: 2,
  idioma: 'es',
};
const funciones = () => rpc.mock.calls.map(([nombre]) => nombre);

beforeEach(() => {
  vi.stubEnv('ASISTENTE_SALT', 'sal');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  rpc.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('límites configurables', () => {
  it('10 por visitante y 200 en total si la variable falta o no es válida', () => {
    for (const valor of [undefined, '', '0', '-5', 'abc']) {
      vi.stubEnv('RESERVAS_LIMITE_VISITANTE', valor);
      vi.stubEnv('RESERVAS_LIMITE_GLOBAL', valor);
      expect(limiteReservasVisitante()).toBe(10);
      expect(limiteReservasGlobal()).toBe(200);
    }
    vi.stubEnv('RESERVAS_LIMITE_VISITANTE', '3');
    vi.stubEnv('RESERVAS_LIMITE_GLOBAL', '40');
    expect(limiteReservasVisitante()).toBe(3);
    expect(limiteReservasGlobal()).toBe(40);
  });
});

describe('crearReservaConPago y el límite', () => {
  it('con datos inválidos no cuenta el intento', async () => {
    const r = await crearReservaConPago(
      { ...DATOS, email: 'x' },
      '203.0.113.1',
    );
    expect(r).toMatchObject({ ok: false, error: 'VALIDACION' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('cuenta antes de crear, sin mandar la IP en claro', async () => {
    rpc.mockImplementation(async (nombre: string) =>
      nombre === 'registrar_intento_reserva'
        ? { data: true, error: null }
        : { data: null, error: { message: 'SIN_CUPO' } },
    );
    const r = await crearReservaConPago(DATOS, '203.0.113.1');
    expect(r).toEqual({ ok: false, error: 'SIN_CUPO' });
    expect(funciones()).toEqual(['registrar_intento_reserva', 'crear_reserva']);
    expect(rpc.mock.calls[0][1].p_clave).toMatch(/^[0-9a-f]{64}$/);
  });

  it('en el límite devuelve LIMITE y no llama a crear_reserva', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    const r = await crearReservaConPago(DATOS, '203.0.113.1');
    expect(r).toEqual({ ok: false, error: 'LIMITE' });
    expect(funciones()).toEqual(['registrar_intento_reserva']);
  });

  it('si el contador falla o falta la sal, no crea la reserva', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'no existe' } });
    expect(await crearReservaConPago(DATOS, '203.0.113.1')).toEqual({
      ok: false,
      error: 'DESCONOCIDO',
    });
    vi.stubEnv('ASISTENTE_SALT', '');
    expect(await crearReservaConPago(DATOS, '203.0.113.1')).toEqual({
      ok: false,
      error: 'DESCONOCIDO',
    });
    expect(funciones()).toEqual(['registrar_intento_reserva']);
  });
});
