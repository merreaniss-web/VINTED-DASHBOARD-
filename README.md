# Vinted Business Dashboard

Tableau de bord de gestion pour une activité d'achat-revente de vêtements d'occasion.

## Modules
- Dashboard : CA, bénéfice estimé, stock disponible, commandes à traiter, activité récente.
- Stock : article, référence, marque, taille, coût d'achat, prix affiché, emplacement, statut, notes.
- Ventes : date, prix de vente, coût d'achat, marge estimée, référence Vinted et membre responsable.
- Commandes : acheteur facultatif, référence, responsable, notes et statuts de préparation/expédition.
- Bordereaux : import de PDF téléchargés depuis Vinted, ouverture et impression.
- Achats & dépenses : achats de vêtements, emballages, déplacements et autres frais.
- Statistiques : chiffre d'affaires, coûts, marge brute estimée, panier moyen, ventes par mois et par membre.
- Équipe : deux membres et attribution des opérations.
- Sauvegarde JSON : export/import entre appareils.
- Interface responsive et PWA installable.

## Déploiement GitHub Pages
1. Créez un dépôt GitHub nommé `vinted-business-dashboard`.
2. Ajoutez les fichiers du dossier à la racine du dépôt.
3. Ouvrez Settings → Pages.
4. Choisissez Deploy from a branch, branche `main`, dossier `/ (root)`, puis Save.
5. Ouvrez l'URL fournie par GitHub Pages. Sur iPhone : Safari → Partager → Sur l'écran d'accueil.

## Limite importante : données à deux
Cette version est un site statique. Les données sont stockées localement dans le navigateur de chaque appareil : pas de synchronisation en direct ni de comptes utilisateurs sécurisés. Pour transférer : Réglages → Exporter la sauvegarde, puis importer sur l'autre appareil. Faites des sauvegardes régulières. Une version multi-appareils nécessitera une base cloud, une authentification individuelle et des règles d'accès.

## Conformité Vinted
Aucun identifiant Vinted n'est demandé. Aucun scraping, robot, navigateur automatisé ou API non autorisée. Les annonces et commandes sont saisies manuellement ; les PDF sont téléchargés manuellement depuis Vinted puis importés ici. Vérifiez que le compte et l'activité respectent les conditions Vinted applicables et les obligations légales/fiscales en France.

## Notes
Les marges sont estimatives et n'intègrent pas automatiquement frais de plateforme, remboursements ou litiges. Les PDF sont stockés localement et peuvent consommer de l'espace. Les sauvegardes JSON peuvent contenir des bordereaux avec des données personnelles : gardez-les privées.
