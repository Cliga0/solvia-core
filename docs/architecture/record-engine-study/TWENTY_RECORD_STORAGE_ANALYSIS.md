# Stockage physique des enregistrements dans Twenty

## Forme générale

Twenty utilise des tables PostgreSQL générées dynamiquement, une par objet métier dans un schéma par workspace. Le nom du schéma provient de `getWorkspaceSchemaName(workspaceId)` et vaut `workspace_` suivi de l’UUID converti en base 36. La table est déterminée par `computeObjectTargetTable`, à partir du nom singulier et de l’application universelle; les valeurs client ne servent pas directement à choisir une table. Ce n’est ni une table universelle JSONB ni une table par record.

`buildWorkspaceTableShape` transforme les métadonnées aplaties en colonnes, formes de relations et table qualifiée par workspace. Les requêtes utilisent les noms physiques résolus côté serveur. Les structures dites composite sont aplaties en plusieurs colonnes.

## Champs et colonnes

`generateColumnDefinitions` et `fieldMetadataTypeToColumnType` mappent les types courants vers des types PostgreSQL natifs : UUID, numeric, float, boolean, timestamptz, date, text, enum, jsonb et tsvector. Les champs de sélection sont des types enum nommés en fonction de la table/colonne. Certains composites sont plusieurs colonnes; TS_VECTOR est une colonne stockée générée; FILES et RAW_JSON sont jsonb. La majorité des champs ordinaires utilisent `isNullable ?? true`; une contrainte required n’est donc physique que si la métadonnée de nullabilité la traduit en DDL.

Le modèle s’appuie ainsi sur typage SQL pour les types de base, et sur validation applicative pour des contraintes riches/options métier. Des index sont créés à partir des métadonnées d’index et certains index sont différés. Il n’est pas correct de supposer que chaque propriété de métadonnée devient automatiquement une contrainte SQL équivalente.

La recherche globale ajoute une colonne TS_VECTOR générée stockée à certains objets personnalisés et un index GIN, provisionnés par les effets de bord de métadonnées, notamment `packages/twenty-server/src/engine/metadata-modules/metadata-side-effect/handlers/object-metadata/services/object-search-vector-on-create-side-effect-handler.service.ts`. Les champs inclus sont enregistrés dans des métadonnées de search field. `SearchService` classe les termes avec les fonctions de ranking Postgres et garde un fallback ILIKE spécifique aux caractères CJK. Cette indexation est une fonction explicite de recherche, non un index automatique de tous les champs.

## Relations physiques

Une relation MANY_TO_ONE est le côté propriétaire : elle ajoute une colonne UUID de jointure à la table source et une FK vers `id` de la table cible du même schéma workspace. `buildManyToOneForeignKeyDefinition` décrit la contrainte; `computeForeignKeyOnDelete` convertit la politique des métadonnées en action SQL et fournit un défaut lorsqu’elle manque. ONE_TO_MANY est le côté inverse, sans colonne physique de son côté; sa lecture rejoint la FK sur l’objet cible.

Le type relation classique vérifié est l’enum de deux valeurs ONE_TO_MANY et MANY_TO_ONE. Un MANY_TO_MANY peut être construit par un objet de jonction possédant deux relations MANY_TO_ONE, mais il ne s’agit pas d’une primitive SQL N:N attachée à une définition de relation unique. Les champs MORPH_RELATION suivent un chemin distinct; leur présence ne signifie pas que toute relation polymorphe dispose de la même FK typée qu’une relation simple.

## Évolution de schéma

Les services de `workspace-migration-builder` comparent l’état métadonnées et construisent une suite d’actions. `WorkspaceMigrationRunnerService` exécute les actions à l’aide d’un TypeORM QueryRunner dans une transaction, définit un `lock_timeout` local de huit secondes, persiste les opérations différées, puis commit. En cas d’erreur, l’action est rollbackée et des caches/version de métadonnées sont gérés autour de cette exécution. Les opérations en attente qui affectent le schéma sont aussi prises en compte avant une nouvelle migration.

La création d’objet crée une table et ses champs; la création de champ ajoute colonne/type/index/FK selon le type et la relation. La validation FK et la construction de certains index/reconstructions de table peuvent être déléguées aux opérations différées après commit. Cela réduit le travail bloquant pour certaines étapes, mais une transaction DDL et certains changements peuvent toujours verrouiller des tables ou échouer au lock timeout. Rien dans ces fichiers ne justifie de promettre une migration universellement sans interruption.

La conservation dépend de l’action : ajouter une colonne ne détruit pas en soi les autres colonnes; retirer un champ retire sa représentation; un changement de type/enum passe par des actions spécifiques qui doivent convertir ou valider les valeurs. L’analyse ne prouve pas une conversion sans perte pour toutes les paires de types. Solvia doit donc prévoir une prévisualisation, validation des données, stratégie de conversion et restauration avant de changer des types après introduction des records.

## Implications opérationnelles

- **Avantages :** types SQL natifs, index B-tree/GiST/etc. disponibles, FK explicites, plans PostgreSQL classiques, données de chaque workspace isolées dans des schémas.
- **Coûts :** catalogues PostgreSQL et migrations augmentent avec le nombre d’espaces et d’objets; modification de champ implique DDL; enums et index demandent un cycle de migration; les requêtes dynamiques utilisent des métadonnées en cache et doivent invalider ces caches correctement.
- **Grosses tables :** un objet est une vraie table, donc index et pagination SQL sont utilisables. Les indexes, requêtes, verrouillages et maintenance restent à mesurer selon la distribution réelle. Le schéma par workspace ne partitionne pas automatiquement les lignes ni les charge sur plusieurs serveurs.
- **Isolation :** schéma séparé donne une frontière de nommage et rend les requêtes bien scoppées plus faciles; les pools et rôles de base restent communs. Ce n’est ni une base dédiée ni une barrière contre une requête applicative mal scopée ou un credential compromis.
- **Intégrité :** FK garantit l’existence et l’action delete du côté physique. Les permissions, relations polymorphes, règles inter-workspace et autres invariants ne découlent pas automatiquement de la FK simple.

## Références de code

- `packages/twenty-server/src/engine/twenty-orm/table-shape/utils/build-workspace-table-shape.util.ts` — traduction des métadonnées en shape runtime.
- `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/utils/generate-column-definitions.util.ts` et `field-metadata-type-to-column-type.util.ts` — types/colonnes.
- `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/action-handlers/object/services/create-object-action-handler.service.ts` et `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/action-handlers/field/services/create-field-action-handler.service.ts` — DDL de création.
- `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/services/workspace-migration-runner.service.ts` — transaction et dispatch différé.
- `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/deferred-operation-handlers/services/validate-foreign-key-deferred-operation-handler.service.ts` — validation FK reportée.
- `packages/twenty-server/src/engine/workspace-datasource/utils/get-workspace-schema-name.util.ts` et `packages/twenty-server/src/engine/utils/compute-object-target-table.util.ts` — noms de schéma/table.

