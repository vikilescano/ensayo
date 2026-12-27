-- Ensayo · registro de separaciones (para el tope diario que cuida la plata de Replicate).
-- Correr una vez en Supabase > SQL Editor. Solo la función "separar" escribe acá.
create table if not exists sep_usos (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  quien text not null,
  prediccion text,
  modelo text
);
create index if not exists sep_usos_fecha on sep_usos (created_at);
-- nombre con el que la persona entró al grupo (si entró), para saber quién usó cada separación
alter table sep_usos add column if not exists nombre text;
alter table sep_usos enable row level security;
-- sin políticas: nadie desde el sitio puede leer ni escribir; la función usa la clave de servicio.
