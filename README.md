# ECHECS MONDE - serveur

Serveur du jeu ECHECS MONDE : parties en ligne, duo, comptes (pseudo + mot de passe hache).
Aucune dependance, Node.js 18+. Demarrage : node server.js

Variables (sur Render) :
- SUPABASE_URL : adresse du projet Supabase
- SUPABASE_SERVICE_KEY : cle service_role du projet (secrete, seulement sur Render)

Table a creer dans Supabase (SQL Editor) : voir supabase.sql.
Sans ces variables, les donnees vont dans data.json (pour tester chez soi).
