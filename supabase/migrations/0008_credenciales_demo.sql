-- Credenciales de la demo: dueno1 y dueno2 son cuentas públicas (la contraseña está en el
-- README y en el login). Sin esto, cualquiera que entre puede cambiarles la contraseña o el
-- correo y dejar a todos los demás afuera.
--
-- El trigger rechaza los cambios de credenciales SOLO en esas dos cuentas, por id. Las demás
-- columnas pasan: el login, la renovación y el cierre de sesión escriben en auth.users.
-- También frena a la service role y al panel de Supabase.
--
-- Para cambiar esas credenciales a propósito: correr supabase/revertir/0008_credenciales_demo.sql,
-- hacer el cambio y volver a aplicar este archivo. No hay un interruptor, a propósito.
-- Reversión: supabase/revertir/0008_credenciales_demo.sql

-- Security invoker (el valor por defecto): solo compara valores, no necesita más permisos.
create or replace function public.proteger_credenciales_demo()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- En las columnas de teléfono y email_change, Auth usa NULL y '' como "vacío": pasar de
  -- uno a otro no es un cambio de credenciales.
  if new.email is distinct from old.email
     or new.encrypted_password is distinct from old.encrypted_password
     or coalesce(new.email_change, '') is distinct from coalesce(old.email_change, '')
     or coalesce(new.phone, '') is distinct from coalesce(old.phone, '')
     or coalesce(new.phone_change, '') is distinct from coalesce(old.phone_change, '')
  then
    -- PT403: Auth (GoTrue) y PostgREST lo traducen a un HTTP 403 con este mensaje.
    raise exception 'Cuenta de demostración: no se puede cambiar el correo, la contraseña ni el teléfono.'
      using errcode = 'PT403';
  end if;
  return new;
end;
$$;

-- Un trigger no pide EXECUTE al dispararse: nadie necesita llamar a la función.
revoke execute on function public.proteger_credenciales_demo() from public, anon, authenticated, service_role;

-- Se filtra por el id anterior: cambiar el id en el mismo UPDATE no evita el control.
create or replace trigger proteger_credenciales_demo
  before update on auth.users
  for each row
  when (old.id in (
    '11111111-1111-1111-1111-111111111111',  -- dueno1@test.com
    '22222222-2222-2222-2222-222222222222'   -- dueno2@test.com
  ))
  execute function public.proteger_credenciales_demo();
