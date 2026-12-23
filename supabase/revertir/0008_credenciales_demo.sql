-- Revierte 0008_credenciales_demo.sql. Se corre a mano: la CLI no aplica esta carpeta.
-- Desde ese momento, cualquiera que entre como dueno1 o dueno2 puede cambiar sus credenciales.
-- No modifica ninguna cuenta.
-- Después, para que la CLI la considere pendiente otra vez:
--   supabase migration repair --status reverted 0008
begin;
drop trigger if exists proteger_credenciales_demo on auth.users;
drop function if exists public.proteger_credenciales_demo();
commit;
