# Décision d’architecture : stockage des records Solvia

## Décision proposée

Pour le premier Record Engine de production, retenir des tables PostgreSQL typées générées par définition d’objet, avec des identifiants de tables/colonnes générés côté serveur à partir des IDs stables de métadonnées. Chaque table porte workspace_id et id, une unicité sur `(workspace_id, id)`, ainsi que les colonnes typées permises par la définition. Les FK portent aussi workspace_id afin que la base refuse une référence qui traverse un workspace. Les relations simples sont des colonnes de jointure et les associations N:N enrichies sont des objets associatifs avec leurs propres tables et attributs.

La première version ne doit pas imposer une table par workspace PostgreSQL. Le schéma partagé réduit la multiplication de schémas et permet un catalogue centralisé; cependant le nombre de tables reste lié au nombre total de définitions d’objets. Avant de fixer cette décision pour les gros déploiements, mesurer un prototype représentatif avec migrations, sauvegarde, restauration, statistiques du catalogue, index et pools. Un déploiement isolé peut garder la possibilité de schémas par workspace si des exigences d’exploitation ou de conformité le demandent.

Tous les accès gardent un filtre workspace explicite. On peut ajouter RLS comme défense supplémentaire après séparation des rôles runtime et migration et vérification du contexte transactionnel. Ne pas compter sur RLS si le rôle runtime peut contourner les politiques ou falsifier seul la variable de scope.

## Comparaison

| Stratégie | Lecture / écriture | Typage / intégrité / relations | Évolution / exploitation | Évaluation |
|---|---|---|---|---|
| Table par objet, colonnes typées | Très bonnes requêtes SQL classiques, index ciblés, bon accès direct aux champs. DDL à chaque ajout/changement et coût d’indexation. | Types, NOT NULL, UNIQUE, index et FK natifs; FK vers les tables dynamiques faisables. | Migrations et nombre de tables augmentent avec les objets. Les gros objets suivent les outils PostgreSQL standards. | Meilleur défaut pour les records métier qui sont filtrés, triés, reliés et soumis à intégrité. |
| Une table globale avec payload JSONB | Peu de DDL à l’évolution; requêtes simples par ID pratiques. Recherche par chemins JSON, tri, agrégats et joins plus difficiles; index GIN ou expressions doivent être anticipés. | Le typage et contraintes par champ sont surtout applicatifs; FK vers une cible qui dépend de object_id n’est pas une FK SQL ordinaire. Unicité et relations demandent des mécanismes auxiliaires. | Petit catalogue physique, mais une grande table mutualisée, index volumineux, partage de statistiques et contention potentielle. | Pratique pour documents semi-structurés, insuffisant comme stockage relationnel principal universel sans beaucoup de structures annexes. |
| EAV (une ligne par valeur de champ) | Un record nécessite plusieurs lignes et pivots; filtres/tri multi-champs complexes peuvent générer des jointures et scans coûteux. | Chaque valeur doit être correctement typée; FK et contraintes par fieldId difficiles. Relations très indirectes. | Schéma stable mais requêtes, index, analytics et maintenance plus complexes. | Ne pas choisir comme défaut; à considérer seulement pour une charge où flexibilité et sparsité dépassent les besoins relationnels et après benchmark. |
| Hybride : tables d’objet, colonnes système/communes + payload JSONB pour champs custom | Champs standards fréquemment filtrés rapides; champs JSON sans DDL immédiat. Les champs JSON fréquemment interrogés nécessitent expression indexes ou promotion en colonne. | FK/unique possibles surtout pour champs promus; validation de JSON reste au moteur. Relations gardées en colonnes typées/objets associatifs. | Moins de migrations pour champs peu utilisés, mais deux régimes de stockage et promotion/migration à gérer. Le payload peut être gros. | Option d’évolution si les mesures montrent que le DDL des champs custom est le goulot; pas besoin d’imposer dès le jour un. |
| Un schéma PostgreSQL par workspace + tables typées par objet (proche de Twenty) | Requêtes typed normales; visibilité par schéma. | FK locale simple et séparation de namespace claire. | Le nombre de schémas et objets augmente avec workspace×objets; tooling, migrations, catalogue et recherche opérationnelle deviennent plus coûteux. | Solution valable pour une isolation forte par namespace ou peu de tenants; pas nécessairement le défaut multi-tenant Solvia. |

## Pourquoi la proposition typée

Les domaines ciblés par Solvia — finance, inventaire, RH, opérations — exigent des filtres, références, contraintes d’unicité, historiques et agrégations fiables. Les types PostgreSQL et les FK portent une partie importante de ces invariants au point de concurrence. Une table de records JSONB ou EAV reporte beaucoup plus de garantie sur le code et rend les requêtes de traversée plus opaques.

La table par définition d’objet correspond à la séparation métier tout en conservant une table relationnelle standard. Les noms physiques ne doivent jamais venir des noms métier fournis au runtime; utiliser un nom interne stable généré depuis l’ID de définition, puis garder la correspondance dans un registre protégé. Une suppression d’objet ne supprime jamais les données automatiquement sans politique de rétention explicite.

## Détails physiques requis

- Toutes les tables record contiennent `id`, `workspace_id`, `version`, `created_at`, `updated_at`, `deleted_at` et identifiants d’acteur configurés.
- Index de base sur `(workspace_id, id)` et index de pagination/relations adaptés; éviter un index automatique de chaque champ sans mesure.
- Chaque FK vers une table objet cible référence `(workspace_id, id)` et l’index correspondant. Si la cible est objet différent par définition, le catalogue sélectionne une table connue côté serveur.
- Enregistrer l’état de migration et de révision par objectMetadataId; DDL idempotent, timeout, verrouillage, plan visible, backfill borné, validation après backfill et publication seulement après état cohérent.
- Faire les migrations incompatibles en expansion/backfill/validation/contract. Ne pas bloquer un gros objet avec un update complet dans une transaction unique.
- Les valeurs générées/requêtes dynamiques sont limitées et paramétrées; le nom d’identifiant SQL est échappé après résolution interne.

## Déclencheurs de réexamen

Réexaminer le payload JSONB hybride ou les partitions lorsque des mesures montrent DDL trop fréquent, trop de tables/index, charge disproportionnée d’objets à plusieurs dizaines de millions de records, ou besoin de rétention spécifique. Réexaminer l’isolation par schéma/base si un besoin d’exploitation ou règlementaire nécessite des frontières distinctes. Les seuils sont à mesurer; cette étude n’établit aucun nombre maximum fiable.

