# Persistance PostgreSQL

## Modèle relationnel

Le schéma `solvia_metadata` contient trois tables normalisées :

- `metadata_object` : clé primaire UUID, workspace, universalId optionnel, nom/label, origine, révision et dates.
- `metadata_field` : clé primaire UUID, workspace, objet parent, nom/label, type, contraintes JSONB validées et révision.
- `metadata_relation` : clé primaire UUID, workspace, objets source/cible, noms relationnels, cardinalité, politique de suppression et révision.

Les contraintes JSONB ne remplacent pas les colonnes fondamentales. Le workspace, les IDs, noms, origines et types sont des colonnes SQL typées.

## Intégrité et index

- Unicité de `(workspace_id, name)` pour les objets.
- Unicité de `(workspace_id, object_id, name)` pour les champs.
- Unicité des noms relationnels par objet et sens.
- Unicité de `universal_id` dans un workspace lorsqu’elle est fournie.
- FKs composites portant le workspace pour empêcher un champ ou une relation de pointer vers un autre workspace.
- Index de parcours des champs par objet, des relations par source/cible et de pagination par workspace.
- Suppression restreinte d’objet tant que des relations le référencent.

Les noms de contraintes restent définis par les migrations, qui sont la source de vérité du schéma SQL. `synchronize` reste désactivé.

## Transactions et concurrence

La création objet + champs initiaux est une transaction. Les mutations des enfants verrouillent la ligne de l’objet parent (`FOR UPDATE`), vérifient la révision attendue, puis mettent à jour l’enfant et incrémentent la révision parentale. Les changements d’objet vérifient et incrémentent leur propre version. Les contraintes uniques protègent les courses entre vérification applicative et insertions concurrentes.

Les transactions de métadonnées internes ne sont pas des migrations de données réelles. Le futur Migration Engine décidera comment modifier les tables ou données Record, avec son propre protocole de publication.

## Migrations internes

Les migrations TypeORM de Solvia créent et font évoluer les trois tables internes du moteur. Elles sont séparées des futures migrations de définitions (versions logiques) et des migrations physiques de données Record. Il n’y a aucune migration de données métier dans cette première version.

## Cache

PostgreSQL demeure la source de vérité. La première version n’ajoute ni cache local ni cache Redis. Les lectures d’un objet chargé avec ses champs et relations sont regroupées en requêtes par collection ; la liste d’objets est paginée et ses enfants sont chargés en lot. On ajoutera un cache versionné seulement après mesures de lecture qui le justifient.


## Limites d’intégrité et capacité

L’adaptateur verrouille l’objet avant de compter puis créer un champ ou une relation. Il limite chaque objet à 100 champs et 100 relations incidentes. Ces plafonds sont appliqués par l’adaptateur sous transaction, pas par un trigger SQL ; les écritures SQL directes sont hors contrat. Les tests PostgreSQL couvrent les limites, les FK composites inter-workspace, les mises à jour concurrentes, le verrouillage trié des relations et les suppressions.

La suppression de métadonnées d’un objet reste `RESTRICT` lorsqu’une relation entrante ou sortante existe, même si sa propriété `onDelete` annonce un comportement futur pour des Records. L’objet peut être supprimé après retrait explicite des relations ; ses champs sont alors supprimés en cascade. La migration `down()` n’est volontairement pas destructive.
