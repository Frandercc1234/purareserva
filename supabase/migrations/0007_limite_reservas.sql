-- Límite de uso al crear reservas: cuenta los intentos por visitante y el total del día.
-- Misma lógica que registrar_mensaje_asistente (0006), con su propia tabla: el contador
-- '__global__' de las reservas no se mezcla con el del asistente.
-- Reversión: supabase/revertir/0007_limite_reservas.sql

-- clave = hash del visitante (sha256 de la IP con sal), o '__global__' para el total
create table uso_reservas (
  clave     text not null,
  dia       date not null default (now() at time zone 'America/Costa_Rica')::date,
  intentos  integer not null default 0,
  primary key (clave, dia)
);

alter table uso_reservas enable row level security;
-- Sin políticas y sin permisos de tabla: solo la service role. Los permisos por defecto de
-- Supabase le darían la tabla a anon y authenticated, por eso se revocan a mano.
revoke all on table uso_reservas from public, anon, authenticated;
grant select, insert, update, delete on table uso_reservas to service_role;

-- Suma un intento al visitante y al global. Devuelve false si alguno llegó a su límite (y no suma)
create or replace function registrar_intento_reserva(p_clave text, p_limite_visitante int, p_limite_global int)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_dia date := (now() at time zone 'America/Costa_Rica')::date;
  v_visitante int;
  v_global int;
begin
  insert into uso_reservas (clave, dia) values (p_clave, v_dia), ('__global__', v_dia)
    on conflict do nothing;
  select intentos into v_global from uso_reservas where clave = '__global__' and dia = v_dia for update;
  select intentos into v_visitante from uso_reservas where clave = p_clave and dia = v_dia for update;
  if v_visitante >= p_limite_visitante or v_global >= p_limite_global then
    return false;
  end if;
  update uso_reservas set intentos = intentos + 1 where dia = v_dia and clave in (p_clave, '__global__');
  return true;
end;
$$;

revoke execute on function registrar_intento_reserva(text, int, int) from public, anon, authenticated;
grant execute on function registrar_intento_reserva(text, int, int) to service_role;
