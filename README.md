# Vinted Business — version 2.0

Application web de gestion pour une activité d'achat-revente de vêtements. Interface responsive, pensée pour ordinateur, tablette et iPhone.

## Nouveautés de cette version

- **Sauvegarde automatique locale** après les modifications, avec historique des 12 dernières copies dans le stockage IndexedDB du navigateur.
- **Pièces jointes séparées des données** : photos d'articles compressées automatiquement et PDF conservés dans IndexedDB, afin de limiter les problèmes de quota du stockage navigateur.
- **Stock illustré** : photo visible sur chaque fiche article, recherche, filtre et modification du statut.
- **Nouveaux statuts du stock** : À poster → Posté / en vente → Colis à faire → Colis expédié → Vendu → Argent reçu. Un statut Archivé reste disponible pour les articles retirés.
- **Commandes reliées aux articles** : enregistrer une vente depuis un article le fait passer à « Colis à faire » et crée la commande correspondante.
- **Synchronisation multi-appareils en temps réel**, via Supabase Auth, PostgreSQL, Realtime et Storage privé. Chaque membre se connecte avec son propre compte au même espace.
- **Import/export JSON** incluant également les photos et les bordereaux pour transférer les données manuellement.
- Interface retravaillée : style sobre, typographie et navigation plus discrètes, cartes produits et vues mobile/tablette/ordinateur.
- Service worker versionné pour éviter de conserver trop longtemps les anciens fichiers en cache.

## Démarrage local

1. Décompressez l'archive.
2. Ouvrez `index.html` dans un navigateur pour le mode local. Pour tester la PWA/service worker, utilisez un hébergement HTTPS ou un serveur local.
3. Les données sont sauvegardées dans le navigateur et les pièces jointes dans IndexedDB. Elles restent propres à cet appareil jusqu'à activation de la synchronisation cloud ou export/import manuel.

## Activer le partage entre deux téléphones (requis pour la synchronisation live)

La synchronisation simultanée nécessite un projet Supabase. GitHub Pages seul ne fournit pas de base de données ni de comptes partagés.

### 1. Créer le projet Supabase

1. Créez un projet sur [Supabase](https://supabase.com/).
2. Dans **Project Settings → API**, récupérez l'URL du projet et la clé publique `anon` / `publishable`.
3. N'utilisez jamais la clé `service_role` dans l'application ou dans GitHub.
4. Dans **SQL Editor**, exécutez le fichier `supabase_schema.sql` fourni dans cette archive.

### 2. Créer les deux comptes

Dans **Authentication → Users**, créez un compte avec une adresse e-mail et un mot de passe pour chaque membre. Utilisez deux comptes individuels, pas un mot de passe partagé.

### 3. Créer l'espace partagé et ajouter les membres

Dans **SQL Editor**, créez un espace :

```sql
insert into public.vbd_workspaces (name)
values ('Vinted Business')
returning id;
```

Copiez l'UUID retourné. Ajoutez ensuite les deux comptes en remplaçant l'UUID et les deux adresses e-mail :

```sql
insert into public.vbd_workspace_members (workspace_id, user_id, role)
select
  'REMPLACER-PAR-UUID-ESPACE'::uuid,
  id,
  case when lower(email) = lower('EMAIL-DU-PREMIER-MEMBRE') then 'owner' else 'member' end
from auth.users
where lower(email) in (
  lower('EMAIL-DU-PREMIER-MEMBRE'),
  lower('EMAIL-DU-DEUXIEME-MEMBRE')
);
```

Vérifiez que deux lignes ont été créées :

```sql
select w.id as workspace_id, u.email, m.role
from public.vbd_workspace_members m
join public.vbd_workspaces w on w.id = m.workspace_id
join auth.users u on u.id = m.user_id;
```

### 4. Connecter les téléphones

Sur chaque téléphone :

1. Ouvrez l'application hébergée en HTTPS.
2. Allez dans **Paramètres → Synchronisation entre téléphones**.
3. Saisissez l'URL Supabase, la clé publique et le même UUID d'espace.
4. Chaque membre saisit son propre e-mail et son mot de passe, puis appuie sur **Se connecter et synchroniser**.
5. Autorisez le stockage local et gardez l'application ouverte pour recevoir les changements en direct.

Les modifications faites sur un appareil sont synchronisées au niveau des fiches individuelles. Une connexion réseau est nécessaire pour les échanges en direct ; en cas de coupure, les données restent enregistrées localement. À la reconnexion, l'application retente la synchronisation.

## Déploiement GitHub Pages

1. Décompressez l'archive.
2. Placez le contenu du dossier `vinted-business-dashboard` à la racine du dépôt GitHub.
3. Ouvrez **Settings → Pages**.
4. Choisissez **Deploy from a branch**, branche `main`, dossier `/ (root)`, puis enregistrez.
5. Attendez la fin du déploiement. Sur iPhone, ouvrez le site dans Safari puis **Partager → Sur l'écran d'accueil**.

Après mise à jour, fermez puis rouvrez l'application installée si l'ancienne version reste affichée. Le cache du service worker est versionné.

## Stockage et confidentialité

- Les informations commerciales sont stockées localement et/ou dans Supabase selon la configuration.
- Les photos et PDF restent dans IndexedDB sur l'appareil. Une fois la synchronisation configurée, ils peuvent être téléversés dans le bucket privé `vbd-assets` et consultés par les membres de l'espace.
- Le bucket cloud est privé ; les règles d'accès du script SQL limitent les fichiers au workspace auquel appartient le membre.
- Les sauvegardes JSON exportées peuvent contenir des bordereaux et des données personnelles. Ne les partagez pas publiquement.
- Ne placez aucune clé secrète Supabase dans GitHub. La clé publique utilisée par l'application doit être protégée par les règles RLS du script SQL.

## Limites fonctionnelles à connaître

- Le multi-appareils n'est actif qu'après création et configuration du projet Supabase, des deux comptes et des membres de l'espace.
- Une modification concurrente du même champ d'une même fiche est résolue par la dernière date de mise à jour reçue. Les changements sur des fiches différentes sont synchronisés indépendamment.
- Une pièce jointe locale n'est pas présente sur l'autre appareil tant qu'elle n'a pas été téléversée avec succès vers Supabase.
- Les synchronisations en temps réel nécessitent que les applications soient ouvertes et que le navigateur maintienne la connexion réseau. Les navigateurs mobiles peuvent suspendre les onglets en arrière-plan.
- L'application n'est pas connectée à Vinted dans cette version : aucune publication, récupération d'annonce, commande ou bordereau n'est faite automatiquement depuis Vinted.

## Conformité Vinted

Aucun identifiant de connexion Vinted n'est demandé. Aucun scraping, robot, navigateur automatisé ou API non autorisée. Les annonces et commandes sont saisies manuellement ; les PDF sont importés après téléchargement depuis Vinted.
