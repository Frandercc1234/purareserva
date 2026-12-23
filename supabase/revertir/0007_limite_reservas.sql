-- Revierte 0007_limite_reservas.sql. Se corre a mano: la CLI no aplica esta carpeta.
--
-- ORDEN: primero volver a desplegar una versión de la web que no use el límite. Con el
-- código nuevo y sin esta función, crear reservas falla siempre (el contador falla cerrado).
--
-- Se pierden los contadores del día. No toca reservas ni uso_asistente.
-- Después, para que la CLI la considere pendiente otra vez:
--   supabase migration repair --status reverted 0007
begin;
drop function if exists public.registrar_intento_reserva(text, int, int);
drop table if exists public.uso_reservas;
commit;
