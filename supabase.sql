create table if not exists public.joueurs (
  id text primary key,
  data jsonb not null
);
-- personne ne peut lire la table depuis l'exterieur : seul le serveur (cle service_role) y a acces
alter table public.joueurs enable row level security;
