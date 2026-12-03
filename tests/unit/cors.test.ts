import { afterEach, describe, expect, it, vi } from 'vitest';
import { origenPermitido } from '@/lib/cors';

afterEach(() => vi.unstubAllEnvs());

describe('origenPermitido', () => {
  it('permite cada origen de una lista con espacios, mayúsculas y barra final', () => {
    vi.stubEnv(
      'MOVIL_ORIGENES',
      ' https://Purareserva-Movil.vercel.app/ , http://localhost:8081,,',
    );
    expect(origenPermitido('https://purareserva-movil.vercel.app')).toBe(
      'https://purareserva-movil.vercel.app',
    );
    expect(origenPermitido('http://localhost:8081')).toBe('http://localhost:8081');
  });

  it('no permite orígenes parecidos: compara exacto', () => {
    vi.stubEnv('MOVIL_ORIGENES', 'http://localhost:8081');
    for (const o of [
      'http://localhost:8081.evil.com',
      'http://localhost:80810',
      'https://localhost:8081',
      'http://localhost',
      'localhost:8081',
    ]) {
      expect(origenPermitido(o), o).toBeNull();
    }
  });

  it('nunca permite el origen "null", ni aunque esté en la lista', () => {
    vi.stubEnv('MOVIL_ORIGENES', 'null,http://localhost:8081');
    expect(origenPermitido('null')).toBeNull();
  });

  it('sin Origin o sin MOVIL_ORIGENES no permite nada', () => {
    vi.stubEnv('MOVIL_ORIGENES', 'http://localhost:8081');
    expect(origenPermitido(null)).toBeNull();
    expect(origenPermitido('')).toBeNull();
    vi.stubEnv('MOVIL_ORIGENES', '');
    expect(origenPermitido('http://localhost:8081')).toBeNull();
  });
});
